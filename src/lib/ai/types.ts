/**
 * Runtime AI — shared types. The model only ever produces PROVISIONAL
 * interpretations (mappings, readings, classifications, rule drafts,
 * questions, narrative). Every monetary calculation, validation, gate,
 * approval and ledger update stays in the deterministic engine.
 */

export const AI_OPERATIONS = ["interpret_tabular", "interpret_text", "identify_account", "interpret_rule", "classify", "questions", "insights"] as const;
export type AiOperation = (typeof AI_OPERATIONS)[number];

export type AiErrorCode =
  | "ai_disabled" // no provider configured (manual mode)
  | "access_code_required" // a provider is configured, but this request lacks the owner's access code
  | "missing_credentials"
  | "auth_error"
  | "quota_exhausted"
  | "rate_limited" // our own server-side limit
  | "timeout"
  | "api_error"
  | "blocked" // provider safety block
  | "invalid_response" // not valid JSON or failed schema / engine validation
  | "policy_denied" // privacy policy refused the request
  | "bad_request"
  | "workflow_gate" // the workflow step does not allow this operation (message names the missing prerequisite)
  | "context_unsupported" // insights: this financial view cannot be reproduced from the approved synthetic dataset
  | "context_mismatch"; // insights: the server's reconstructed context differs from the browser's approved figures

export interface LlmRequest {
  /** Fixed, reusable instructions (from the reconciliation skill). Never contains user data. */
  system: string;
  /** Task text with the minimal, redacted data the operation needs, delimited as untrusted data. */
  user: string;
  /** JSON Schema of the expected reply (also enforced afterwards with zod). */
  jsonSchema: unknown;
  maxOutputTokens: number;
  temperature: number;
}

export type LlmResult =
  | { ok: true; json: unknown; model: string; usage: { inputTokens: number | null; outputTokens: number | null } }
  | { ok: false; code: AiErrorCode; message: string; retryable: boolean };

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
