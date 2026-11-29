/**
 * Browser-side runner: the local workspace stays on the device; only the
 * operation's minimal, redacted input is POSTed to /api/ai, where the server
 * enforces the privacy policy, limits and validation. Demo datasets are run
 * by id only.
 */
import type { AiRunner, RunRequest } from "./runtime";
import type { AiOutcome } from "./types";

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

export class RemoteAiRunner implements AiRunner {
  readonly provider = { name: "remote", model: null };
  constructor(private readonly options: { endpoint?: string; fetch?: FetchLike; accessCode?: string } = {}) {}

  async run<T>(request: RunRequest<unknown>): Promise<AiOutcome<T>> {
    const doFetch: FetchLike = this.options.fetch ?? ((url, init) => fetch(url, init));
    const body = request.origin.kind === "approved_synthetic"
      ? { operation: request.operation, datasetId: request.origin.datasetId, ...(request.demoContext !== undefined ? { demoContext: request.demoContext } : {}) }
      : { operation: request.operation, profileId: request.profileId, consent: request.origin.consent, input: request.input };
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
