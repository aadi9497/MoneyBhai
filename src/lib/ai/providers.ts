/**
 * LLM providers behind one interface. Gemini is the first adapter; the
 * manual provider is the clearly labelled no-AI fallback.
 */
import type { AiConfig } from "./config";
import type { LlmProvider, LlmRequest, LlmResult } from "./types";

/** No model: every operation returns ai_disabled and the caller uses its deterministic fallback. */
export class ManualProvider implements LlmProvider {
  readonly name = "manual";
  readonly model = null;
  readonly live = false;
  async generateJson(): Promise<LlmResult> {
    return { ok: false, code: "ai_disabled", message: "AI is not configured (manual mode). MoneyBhai works without it; no model was called.", retryable: false };
  }
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Google Gemini (Generative Language API). The key travels in the
 * `x-goog-api-key` header, never in the URL. JSON output is requested and then
 * validated by the caller. Bounded retries (429/5xx/timeouts) with backoff.
 */
export class GeminiProvider implements LlmProvider {
  readonly name = "gemini";
  readonly live = true;
  constructor(
    private readonly options: { apiKey: string | null; model: string; timeoutMs: number; maxRetries: number; fetch?: FetchLike; backoffMs?: number },
  ) {}
  get model() {
    return this.options.model;
  }

  async generateJson(request: LlmRequest): Promise<LlmResult> {
    if (!this.options.apiKey) return { ok: false, code: "missing_credentials", message: "GEMINI_API_KEY is not set on the server.", retryable: false };
    const doFetch: FetchLike = this.options.fetch ?? ((url, init) => fetch(url, init));
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.options.model)}:generateContent`;
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [{ role: "user", parts: [{ text: `${request.user}\n\nReply with JSON only, matching this JSON Schema:\n${JSON.stringify(request.jsonSchema)}` }] }],
      generationConfig: { responseMimeType: "application/json", temperature: request.temperature, maxOutputTokens: request.maxOutputTokens },
    });
    let last: LlmResult = { ok: false, code: "api_error", message: "No attempt made.", retryable: true };
    for (let attempt = 0; attempt <= this.options.maxRetries; attempt++) {
      if (attempt > 0) await sleep((this.options.backoffMs ?? 800) * 2 ** (attempt - 1));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
      try {
        const res = await doFetch(url, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": this.options.apiKey }, body, signal: controller.signal });
        const text = await res.text();
        last = parseGemini(res.status, text, this.options.model);
      } catch (error) {
        const aborted = (error as { name?: string })?.name === "AbortError";
        last = { ok: false, code: aborted ? "timeout" : "api_error", message: aborted ? `No reply within ${this.options.timeoutMs} ms.` : "Network error contacting the AI provider.", retryable: true };
      } finally {
        clearTimeout(timer);
      }
      if (last.ok || !last.retryable) return last;
    }
    return last;
  }
}

function parseGemini(status: number, text: string, model: string): LlmResult {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* non-JSON error page */
  }
  const err = payload.error as { status?: string; message?: string } | undefined;
  if (status === 401 || status === 403) return { ok: false, code: "auth_error", message: "The AI provider rejected the credentials.", retryable: false };
  if (status === 429) {
    const exhausted = /RESOURCE_EXHAUSTED|quota/i.test(`${err?.status ?? ""} ${err?.message ?? ""}`);
    return { ok: false, code: "quota_exhausted", message: exhausted ? "The AI provider's quota is exhausted." : "The AI provider is rate-limiting requests.", retryable: !/per day|daily/i.test(err?.message ?? "") };
  }
  if (status >= 500) return { ok: false, code: "api_error", message: `The AI provider returned ${status}.`, retryable: true };
  if (status !== 200) return { ok: false, code: "api_error", message: `The AI provider returned ${status}${err?.status ? ` (${err.status})` : ""}.`, retryable: false };
  const candidate = (payload.candidates as { content?: { parts?: { text?: string }[] }; finishReason?: string }[] | undefined)?.[0];
  const block = (payload.promptFeedback as { blockReason?: string } | undefined)?.blockReason;
  if (block || candidate?.finishReason === "SAFETY") return { ok: false, code: "blocked", message: "The AI provider blocked the request.", retryable: false };
  const out = candidate?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  try {
    const usage = payload.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
    return { ok: true, json: JSON.parse(out), model, usage: { inputTokens: usage?.promptTokenCount ?? null, outputTokens: usage?.candidatesTokenCount ?? null } };
  } catch {
    return { ok: false, code: "invalid_response", message: "The model's reply was not valid JSON.", retryable: false };
  }
}

export function providerFromConfig(config: AiConfig): LlmProvider {
  return config.provider === "gemini" ? new GeminiProvider({ apiKey: config.geminiApiKey, model: config.geminiModel, timeoutMs: config.timeoutMs, maxRetries: config.maxRetries }) : new ManualProvider();
}
