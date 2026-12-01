/**
 * Browser-side runner: the local workspace stays on the device; only the
 * operation's minimal, redacted input is POSTed to /api/ai, where the server
 * enforces the privacy policy, limits and validation. Demo datasets are run
 * by id only.
 */
import type { AiRunner, RunRequest } from "./runtime";
import type { ConnectionTestResult } from "./diagnostics";
import type { AiOutcome } from "./types";

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

export class RemoteAiRunner implements AiRunner {
  readonly provider = { name: "remote", model: null };
  constructor(private readonly options: { endpoint?: string; fetch?: FetchLike; accessCode?: string } = {}) {}

  async run<T>(request: RunRequest<unknown>): Promise<AiOutcome<T>> {
    const doFetch: FetchLike = this.options.fetch ?? ((url, init) => fetch(url, init));
    const body =
      request.origin.kind === "approved_synthetic"
        ? { operation: request.operation, datasetId: request.origin.datasetId, ...(request.demoContext !== undefined ? { demoContext: request.demoContext } : {}) }
        : request.origin.kind === "approved_fixture"
          ? // The structural context of the ACTUAL uploaded file, plus its fingerprint; the server verifies both.
            { operation: request.operation, fixture: { sha256: request.origin.sha256 }, profileId: request.profileId, input: request.input }
          : null;
      // Personal data never goes through this runner: it uses the signed-in private client (src/lib/cloud/private-ai.ts).
      if (!body) throw new Error("Personal data is sent only through the private AI client.");
    try {
      const res = await doFetch(this.options.endpoint ?? "/api/ai", { method: "POST", headers: { "content-type": "application/json", ...(this.options.accessCode ? { "x-moneybhai-ai-code": this.options.accessCode } : {}) }, body: JSON.stringify(body) });
      const payload = (await res.json()) as AiOutcome<T> | { error: { code: string; message: string } };
      if ("operation" in payload) return { ...payload, fallback: payload.data ? payload.fallback : (request.fallback ?? payload.fallback) };
      return { operation: request.operation, status: request.fallback ? "fallback" : "error", liveAi: false, provider: "remote", model: null, data: null, fallback: request.fallback ?? null, provisional: true, error: payload.error as AiOutcome<T>["error"], notes: [] };
    } catch {
      return { operation: request.operation, status: request.fallback ? "fallback" : "error", liveAi: false, provider: "remote", model: null, data: null, fallback: request.fallback ?? null, provisional: true, error: { code: "api_error", message: "Could not reach the MoneyBhai AI service. Continue manually." }, notes: [] };
    }
  }
}

/**
 * Browser side of "Test AI connection": asks the server to run its fixed
 * synthetic connection test. Sends no data at all (empty body) — only the
 * owner's access code header. Returns the server's result or its refusal.
 */
export async function requestConnectionTest(options: { accessCode: string; endpoint?: string; fetch?: FetchLike }): Promise<{ result: ConnectionTestResult } | { error: { code: string; message: string } }> {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  try {
    const res = await doFetch(options.endpoint ?? "/api/ai/diagnostics", { method: "POST", headers: { "content-type": "application/json", "x-moneybhai-ai-code": options.accessCode }, body: "{}" });
    const payload = (await res.json()) as { result?: ConnectionTestResult; error?: { code: string; message: string } };
    if (payload.result && typeof payload.result.kind === "string") return { result: payload.result };
    return { error: payload.error ?? { code: "api_error", message: `The server answered ${res.status}.` } };
  } catch {
    return { error: { code: "api_error", message: "The MoneyBhai AI service could not be reached." } };
  }
}
