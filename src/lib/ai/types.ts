/**
 * Runtime AI — shared types. The model only ever produces PROVISIONAL
 * interpretations (mappings, readings, classifications, rule drafts,
 * questions, narrative). Every monetary calculation, validation, gate,
 * approval and ledger update stays in the deterministic engine.
 */

export const AI_OPERATIONS = ["interpret_tabular", "interpret_text", "identify_account", "interpret_rule", "classify", "questions", "insights", "identify_statement_schema", "classify_transactions"] as const;
export type AiOperation = (typeof AI_OPERATIONS)[number];

export type AiErrorCode =
  | "ai_disabled" // no provider configured (manual mode)
  | "access_code_required" // a provider is configured, but this request lacks the owner's access code
  | "missing_credentials" // no API key configured on the server
  | "invalid_credentials" // the provider says the key is not valid (Gemini: 400 API_KEY_INVALID, or 401)
  | "permission_denied" // valid key, but not allowed (403: restricted/leaked key, API not enabled, project not eligible)
  | "model_unavailable" // the configured model does not exist or is not available to this key (404 NOT_FOUND)
  | "billing_required" // a prerequisite such as billing/region is not met (400 FAILED_PRECONDITION, 402)
  | "quota_exhausted" // provider rate limit or quota (429 RESOURCE_EXHAUSTED)
  | "rate_limited" // our own server-side limit
  | "timeout"
  | "network_error" // the provider could not be reached (DNS, TLS, connection refused/reset)
  | "provider_error" // the provider answered with a server error (5xx)
  | "api_error" // MoneyBhai's own AI service failed or could not be reached
  | "blocked" // provider safety block
  | "invalid_response" // not valid JSON or failed schema / engine validation
  | "policy_denied" // privacy policy refused the request
  | "bad_request"
  | "workflow_gate" // the workflow step does not allow this operation (message names the missing prerequisite)
  | "context_unsupported" // insights: this financial view cannot be reproduced from the approved synthetic dataset
  | "context_mismatch" // insights: the server's reconstructed context differs from the browser's approved figures
  | "private_ai_disabled" // personal-data AI is not activated (provider attestation, accounts or prices missing)
  | "unauthenticated" // personal-data AI: no valid sign-in
  | "consent_required" // personal-data AI: no current consent for this operation
  | "budget_exhausted"; // personal-data AI: the profile's annual AI budget is used up

export interface LlmRequest {
  /** Fixed, reusable instructions (from the reconciliation skill). Never contains user data. */
  system: string;
  /** Task text with the minimal, redacted data the operation needs, delimited as untrusted data. */
  user: string;
  /** JSON Schema of the expected reply (also enforced afterwards with zod). */
  jsonSchema: unknown;
  maxOutputTokens: number;
  /** Ignored for model families whose provider guidance is to keep the default (e.g. Gemini 3). */
  temperature?: number;
  /** Ask the provider to enforce `jsonSchema` natively (structured output), not only through the prompt. */
  enforceSchema?: boolean;
  /** Per-request override of the provider's timeout (e.g. a long structured reply within the route's time budget). */
  timeoutMs?: number;
  /** Per-request override of transport retries (0 = a single attempt). */
  maxRetries?: number;
}

export interface LlmUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  /** Reasoning ("thinking") tokens, billed as output by some providers; null when not reported. */
  thinkingTokens?: number | null;
}

export type LlmResult =
  | {
      ok: true;
      json: unknown;
      model: string;
      usage: LlmUsage;
      /** Evidence of a real provider reply: the provider's own model version and response id, when supplied. */
      servedModel?: string | null;
      responseId?: string | null;
      latencyMs?: number | null;
    }
  | { ok: false; code: AiErrorCode; message: string; retryable: boolean; httpStatus?: number | null; latencyMs?: number | null };

export interface LlmProvider {
  /** "gemini", "manual", or a test double's name. */
  readonly name: string;
  readonly model: string | null;
  /** True only for a provider that calls a real model. */
  readonly live: boolean;
  generateJson(request: LlmRequest): Promise<LlmResult>;
}

/**
 * The envelope every runtime operation returns. `liveAi` is true ONLY when a
 * real model produced the data in this call; deterministic fallbacks and cache
 * hits say so explicitly.
 */
export interface AiOutcome<T> {
  operation: AiOperation;
  status: "live" | "cached" | "fallback" | "error";
  liveAi: boolean;
  provider: string;
  model: string | null;
  data: T | null;
  /** Deterministic result used when the model is unavailable or its reply was rejected. Never labelled as AI. */
  fallback: { label: string; data: unknown } | null;
  error: { code: AiErrorCode; message: string } | null;
  /** Everything the model returned is provisional: the user still decides. */
  provisional: true;
  notes: string[];
}
