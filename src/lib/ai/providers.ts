/**
 * LLM providers behind one interface. Gemini is the first adapter; the
 * manual provider is the clearly labelled no-AI fallback.
 *
 * Error handling separates every failure a person can act on (missing key,
 * invalid key, permission, unavailable model, billing/region, quota, timeout,
 * network, provider outage, invalid reply). Messages are MoneyBhai's own fixed
 * text: raw provider messages are never passed on, because they can echo
 * request content or key fragments.
 */
import type { AiConfig } from "./config";
import type { AiErrorCode, LlmProvider, LlmRequest, LlmResult, LlmUsage } from "./types";

/** No model: every operation returns ai_disabled and the caller uses its deterministic fallback. */
export class ManualProvider implements LlmProvider {
  readonly name = "manual";
  readonly model = null;
  readonly live = false;
  async generateJson(): Promise<LlmResult> {
    return { ok: false, code: "ai_disabled", message: "AI is not configured (manual mode). MoneyBhai works without it; no model was called.", retryable: false };
  }
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

/**
 * Gemini 3 and later: Google's guidance is to keep the default temperature
 * (lower values can degrade reasoning or cause looping), so none is sent.
 */
export const keepsDefaultTemperature = (model: string) => /^gemini-(?:[3-9]|\d{2,})/.test(model);

/**
 * Google Gemini (Generative Language API, `models/{model}:generateContent`).
 * The key travels in the `x-goog-api-key` header, never in the URL, and is
 * read only on the server. JSON output is requested (and the schema enforced
 * natively when the request asks for it) and then validated by the caller.
 * Bounded retries for transient failures only (429 rate limits, 5xx,
 * timeouts, network errors), never for client errors.
 */
export class GeminiProvider implements LlmProvider {
  readonly name = "gemini";
  readonly live = true;
  constructor(
    private readonly options: {
      apiKey: string | null;
      /**
       * The key is added by an outbound network proxy (e.g. a Claude Code cloud
       * environment's network secret), so no key header is sent from here. The
       * proxy injects the header only when the request has none.
       */
      keyFromProxy?: boolean;
      model: string;
      timeoutMs: number;
      maxRetries: number;
      fetch?: FetchLike;
      backoffMs?: number;
      now?: () => number;
    },
  ) {}
  get model() {
    return this.options.model;
  }

  async generateJson(request: LlmRequest): Promise<LlmResult> {
    if (!this.options.apiKey && !this.options.keyFromProxy) return { ok: false, code: "missing_credentials", message: "GEMINI_API_KEY is not set on the server.", retryable: false };
    const headers: Record<string, string> = { "content-type": "application/json", ...(this.options.keyFromProxy ? {} : { "x-goog-api-key": this.options.apiKey as string }) };
    const doFetch: FetchLike = this.options.fetch ?? ((url, init) => fetch(url, init));
    const now = this.options.now ?? Date.now;
    const model = this.options.model;
    const url = `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`;
    const generationConfig: Record<string, unknown> = { responseMimeType: "application/json", maxOutputTokens: request.maxOutputTokens };
    if (request.temperature !== undefined && !keepsDefaultTemperature(model)) generationConfig.temperature = request.temperature;
    if (request.enforceSchema) generationConfig.responseJsonSchema = request.jsonSchema;
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [{ role: "user", parts: [{ text: `${request.user}\n\nReply with JSON only, matching this JSON Schema:\n${JSON.stringify(request.jsonSchema)}` }] }],
      generationConfig,
    });
    let last: LlmResult = { ok: false, code: "provider_error", message: "No attempt made.", retryable: true };
    const timeoutMs = Math.min(request.timeoutMs ?? this.options.timeoutMs, 55_000);
    const maxRetries = Math.min(request.maxRetries ?? this.options.maxRetries, this.options.maxRetries);
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) await sleep((this.options.backoffMs ?? 800) * 2 ** (attempt - 1));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const started = now();
      try {
        const res = await doFetch(url, { method: "POST", headers, body, signal: controller.signal });
        const text = await res.text();
        last = { ...parseGemini(res.status, text, model), latencyMs: now() - started };
      } catch (error) {
        const aborted = (error as { name?: string })?.name === "AbortError";
        last = aborted
          ? { ok: false, code: "timeout", message: `The AI provider did not reply within ${timeoutMs} ms.`, retryable: true, httpStatus: null, latencyMs: now() - started }
          : { ok: false, code: "network_error", message: "The AI provider could not be reached (network error).", retryable: true, httpStatus: null, latencyMs: now() - started };
      } finally {
        clearTimeout(timer);
      }
      if (last.ok || !last.retryable) return last;
    }
    return last;
  }
}

/** Google error bodies: legacy RPC style (`code` number + `status`) or the newer style (`code` string such as "quota_exceeded"). */
type GoogleError = { code?: number | string; status?: string; message?: string; details?: { reason?: string; "@type"?: string }[] };

const fail = (code: AiErrorCode, message: string, retryable: boolean, httpStatus: number): LlmResult => ({ ok: false, code, message, retryable, httpStatus });

/**
 * Classifies a Gemini HTTP reply. Google reports an invalid API key as
 * 400 INVALID_ARGUMENT with reason API_KEY_INVALID (older docs) or 401 (newer
 * docs), so both map to `invalid_credentials`. The provider's own message is
 * inspected but never returned.
 */
export function parseGemini(status: number, text: string, model: string): LlmResult {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* non-JSON error page */
  }
  const err = (payload.error ?? {}) as GoogleError;
  const reasons = (err.details ?? []).map((d) => d.reason ?? "").filter(Boolean);
  const named = typeof err.code === "string" ? err.code : "";
  const said = `${err.status ?? ""} ${named} ${reasons.join(" ")} ${err.message ?? ""}`;

  if (status !== 200) {
    if (status === 401 || reasons.includes("API_KEY_INVALID") || /API[ _]KEY[ _](?:INVALID|NOT[ _]VALID|EXPIRED)/i.test(said)) {
      return fail("invalid_credentials", "The AI provider rejected the API key as invalid or expired.", false, status);
    }
    if (status === 404 || named === "model_not_found" || (status === 400 && /model[^.]*(not found|not supported|no longer available|is not available)/i.test(said))) {
      return fail("model_unavailable", `The model “${model}” is not available to this API key.`, false, status);
    }
    if (status === 402 || err.status === "FAILED_PRECONDITION" || named === "failed_precondition" || named === "payment_required") {
      return fail("billing_required", "The AI provider requires billing or is not available in this region for this project.", false, status);
    }
    if (status === 403) return fail("permission_denied", "The AI provider denied permission for this API key or project.", false, status);
    if (status === 429) {
      const daily = named === "quota_exceeded" || /per[ _]?day|daily|RPD/i.test(said);
      return fail("quota_exhausted", daily ? "The AI provider's daily quota is used up." : "The AI provider is rate-limiting requests or the quota is used up.", !daily, status);
    }
    if (status === 408) return fail("timeout", "The AI provider timed out.", true, status);
    if (status >= 500) return fail("provider_error", `The AI provider returned a server error (${status}).`, true, status);
    return fail("bad_request", `The AI provider did not accept the request (${status}${err.status ? ` ${err.status}` : ""}).`, false, status);
  }

  const candidate = (payload.candidates as { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[] | undefined)?.[0];
  const block = (payload.promptFeedback as { blockReason?: string } | undefined)?.blockReason;
  if (block || candidate?.finishReason === "SAFETY") return fail("blocked", "The AI provider blocked the request.", false, status);
  const out = candidate?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "";
  const meta = payload.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } | undefined;
  const usage: LlmUsage = { inputTokens: meta?.promptTokenCount ?? null, outputTokens: meta?.candidatesTokenCount ?? null, thinkingTokens: meta?.thoughtsTokenCount ?? null };
  try {
    return { ok: true, json: JSON.parse(out), model, usage, servedModel: typeof payload.modelVersion === "string" ? payload.modelVersion : null, responseId: typeof payload.responseId === "string" ? payload.responseId : null };
  } catch {
    const truncated = candidate?.finishReason === "MAX_TOKENS";
    return fail("invalid_response", truncated ? "The model's reply was cut off before it was complete." : "The model's reply was not valid JSON.", false, status);
  }
}

export function providerFromConfig(config: AiConfig): LlmProvider {
  return config.provider === "gemini" ? new GeminiProvider({ apiKey: config.geminiApiKey, model: config.geminiModel, timeoutMs: config.timeoutMs, maxRetries: config.maxRetries }) : new ManualProvider();
}
