/**
 * The AI runtime: one entry point for every operation, enforcing the privacy
 * policy, request limits, a small cache, schema + engine validation with one
 * bounded repair attempt, and an honest outcome envelope. A deterministic
 * fallback is always labelled as such and never reported as live AI.
 */
import { fnv1a64 } from "@/lib/finance/ids";
import type { AiConfig } from "./config";
import { OPERATIONS, type OperationSpec } from "./operations";
import { checkDataPolicy, type DataOrigin, type FixtureVerifier, type GrantVerifier } from "./privacy";
import type { AiErrorCode, AiOperation, AiOutcome, LlmProvider, LlmRequest, LlmResult } from "./types";

export interface RuntimeOptions {
  config: AiConfig;
  provider: LlmProvider;
  approvedDatasets: ReadonlySet<string>;
  now?: () => number;
  cacheSize?: number;
  /** Server only: verifies that approved-fixture inputs really come from an approved synthetic fixture. */
  fixtureVerifier?: FixtureVerifier;
  /** Server only: verifies private-gateway grants (personal data). */
  grantVerifier?: GrantVerifier;
}

export interface RunRequest<I> {
  operation: AiOperation;
  /** Who the request is for: limits and cache entries are per profile (never shared across profiles). */
  profileId: string;
  origin: DataOrigin;
  input: I;
  /** Deterministic result to return when AI is unavailable or its reply is rejected. */
  fallback?: { label: string; data: unknown } | null;
  /**
   * Synthetic demo only: which of the dataset's own transactions the approved demo ledger contains and how
   * each was classified (ids, types and category ids — never amounts or text), so the server can rebuild the
   * same approved context from its own synthetic data. Ignored by the server runtime itself.
   */
  demoContext?: unknown;
  /** Server only: every provider call made for this request (budget settlement; never logged). */
  onProviderCall?: (call: { request: LlmRequest; result: LlmResult }) => void;
}

/** What the workflow assist functions need: the server runtime, or the browser's RemoteAiRunner. */
export interface AiRunner {
  readonly provider: { readonly name: string; readonly model: string | null };
  run<T>(request: RunRequest<unknown>): Promise<AiOutcome<T>>;
}

export class AiRuntime implements AiRunner {
  private readonly calls = new Map<string, number[]>();
  private readonly cache = new Map<string, unknown>();
  constructor(private readonly options: RuntimeOptions) {}

  get provider() {
    return this.options.provider;
  }

  private now() {
    return (this.options.now ?? Date.now)();
  }

  /** Sliding one-minute window per profile. */
  private allow(profileId: string): boolean {
    const t = this.now();
    const recent = (this.calls.get(profileId) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= this.options.config.requestsPerMinute) return (this.calls.set(profileId, recent), false);
    this.calls.set(profileId, [...recent, t]);
    return true;
  }

  async run<T>(request: RunRequest<unknown>): Promise<AiOutcome<T>> {
    const spec = OPERATIONS[request.operation] as unknown as OperationSpec<unknown, unknown, T>;
    const p = this.options.provider;
    const base = { operation: request.operation, provider: p.name, model: p.model, provisional: true as const, fallback: request.fallback ?? null };
    const fail = (code: AiErrorCode, message: string, notes: string[] = []): AiOutcome<T> => ({ ...base, status: request.fallback ? "fallback" : "error", liveAi: false, data: null, error: { code, message }, notes });

    if (!spec) return fail("bad_request", `Unknown operation “${request.operation}”.`);
    const isPrivate = request.origin.kind === "private";
    const schema = isPrivate ? spec.privateInput : spec.input;
    if (!schema) return fail("policy_denied", "This operation does not accept personal data.");
    const input = schema.safeParse(request.input);
    if (!input.success) return fail("bad_request", `Invalid input: ${input.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);

    const policy = checkDataPolicy(this.options.config, request.origin, this.options.approvedDatasets, { verifier: this.options.fixtureVerifier, operation: request.operation, input: input.data, grantVerifier: this.options.grantVerifier, profileId: request.profileId });
    if (!policy.allowed) return fail("policy_denied", policy.reason);
    // Approved fixtures: everything the model sees comes from the server's canonical copy (verified identical).
    const modelInput = policy.canonicalInput !== undefined ? spec.input.parse(policy.canonicalInput) : input.data;
    if (!p.live) return fail("ai_disabled", "AI is not configured (manual mode). No model was called.");

    const key = `${request.profileId}|${request.operation}|${p.name}|${p.model}|${fnv1a64(JSON.stringify(modelInput))}`;
    // Personal data is never cached: every private request is a fresh, budgeted, consented call.
    if (!isPrivate && this.cache.has(key)) {
      return { ...base, status: "cached", liveAi: false, data: this.cache.get(key) as T, error: null, notes: ["Reused an earlier live AI reply for identical input (no new model call)."] };
    }
    if (!this.allow(request.profileId)) return fail("rate_limited", `More than ${this.options.config.requestsPerMinute} AI requests in a minute for this profile. Try again shortly.`);

    let llm = spec.build(modelInput);
    let lastErrors: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await p.generateJson(llm);
      request.onProviderCall?.({ request: llm, result });
      if (!result.ok) return fail(result.code, result.message);
      const reply = spec.reply.safeParse(result.json);
      const checked = reply.success ? spec.validate(reply.data, modelInput) : ({ ok: false, errors: reply.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "reply"}: ${i.message}`) } as const);
      if (checked.ok) {
        if (!isPrivate) this.remember(key, checked.data);
        return { ...base, status: "live", liveAi: true, model: result.model, data: checked.data, error: null, notes: checked.notes };
      }
      lastErrors = checked.errors;
      // One bounded repair attempt with the validation errors.
      llm = { ...llm, user: `${llm.user}\n\nYour previous reply was rejected:\n- ${lastErrors.join("\n- ")}\nReply again with corrected JSON only.` };
    }
    return fail("invalid_response", `The model's reply failed validation twice: ${lastErrors.slice(0, 5).join("; ")}`);
  }

  private remember(key: string, value: unknown) {
    this.cache.set(key, value);
    const limit = this.options.cacheSize ?? 200;
    while (this.cache.size > limit) this.cache.delete(this.cache.keys().next().value as string);
  }
}
