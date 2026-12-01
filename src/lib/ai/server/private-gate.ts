/**
 * Server only — Package B gateway for personal-data AI requests: the ONLY path by which personal data can reach
 * a model. Wired into POST /api/ai (body `{ private: … }` with the user's Supabase access token). Personal-data
 * AI stays disabled until the activation gates pass: without an eligible provider attestation and a configured
 * Supabase project, every request is refused before anything else happens.
 *
 * Order (fails closed; nothing reserved or sent on any refusal):
 *   1. operation registered as "implemented" for private data, input valid under its private schema, item limits;
 *   2. provider eligibility (attested terms, tier, prices);
 *   3. a valid Supabase access token;
 *   4. membership of the profile with at least the "member" role;
 *   5. a current, unrevoked consent covering the operation, provider and data categories;
 *   6. the payload is already sanitised: every free-text field is re-scanned; any finding refuses the request;
 *   7. an atomic reservation of the WORST CASE: every possible provider call (1 + the single repair) at its full
 *      output limit and a conservative input estimate.
 * Then a single-use grant is issued and the runtime runs (no cache, no transport retries). Settlement:
 *   - a provider call that returned usage is charged its actual cost (input + output + thinking tokens);
 *   - a provider call that may have been billed but returned no usage (timeout, network error, provider error,
 *     missing usage) is charged its full worst case — never released;
 *   - the reservation is released ONLY when no provider call was made at all.
 * A failed settlement leaves the reservation counting at its reserved amount (the database sweeper settles it
 * at that amount). Nothing about the content is logged: only counts, tokens, cost and an outcome code.
 */
import { actualMicroUsd, budgetYear, worstCaseMicroUsd, type BudgetLedger, type Prices } from "@/lib/budget";
import { checkConsent, type ConsentRecord } from "@/lib/consent";
import type { VerifyResult } from "@/lib/auth/jwt";
import { residualFindings } from "@/lib/privacy";
import { providerEligibility } from "../eligibility";
import { OPERATIONS, type OperationSpec } from "../operations";
import { privateOperation } from "../private-operations";
import type { AiRunner } from "../runtime";
import type { AiErrorCode, AiOutcome, LlmRequest, LlmResult } from "../types";
import { issueGrant } from "./grant";

export interface PrivateBackend {
  verifyToken(token: string | null): Promise<VerifyResult>;
  membership(profileId: string, userId: string, token: string): Promise<"owner" | "member" | "viewer" | null>;
  consents(profileId: string, token: string): Promise<readonly ConsentRecord[]>;
  ledger: BudgetLedger;
  /** Privacy-safe log: counts, tokens, cost, outcome. Never content. */
  log(entry: { requestId: string; profileId: string; operation: string; provider: string; model: string | null; outcome: string; inputTokens: number; outputTokens: number; costMicroUsd: number; items: number }): Promise<void>;
}

export interface PrivateGateDeps {
  env: Record<string, string | undefined>;
  backend: PrivateBackend | null;
  prices: Prices;
  newRequestId(): string;
  now?: () => Date;
}

export interface PrivateAiRequest {
  token: string | null;
  profileId: string;
  operation: string;
  input: unknown;
}

export type GateRefusal = "operation_not_enabled" | "bad_request" | "provider_not_eligible" | "private_ai_not_configured" | "unauthenticated" | "not_a_member" | "viewer_only" | "no_consent" | "unsanitised_payload" | "budget_exhausted" | "budget_unavailable";
export type GateDecision =
  | { allowed: true; requestId: string; userId: string; reservedMicroUsd: number; perCallWorstMicroUsd: number; provider: string; modelInput: unknown; items: number }
  | { allowed: false; code: GateRefusal; message: string };

/** Free-text fields that may carry personal data; ids, enums, dates and amounts are not scanned. */
const TEXT_KEYS = new Set(["description", "definition", "name", "label", "question", "text", "rules", "header", "cells", "note", "message"]);
export function textFields(v: unknown, key = "", out: { path: string; text: string }[] = [], path = "$"): { path: string; text: string }[] {
  if (typeof v === "string") { if (TEXT_KEYS.has(key)) out.push({ path, text: v }); return out; }
  if (Array.isArray(v)) { v.forEach((x, i) => textFields(x, key, out, `${path}[${i}]`)); return out; }
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) textFields(x, k, out, `${path}.${k}`);
  return out;
}

const itemCount = (input: unknown) => {
  const o = input as { transactions?: unknown[]; rows?: unknown[] };
  return o.transactions?.length ?? o.rows?.length ?? 0;
};

export async function authorizePrivateAiRequest(deps: PrivateGateDeps, req: PrivateAiRequest): Promise<GateDecision> {
  const policy = privateOperation(req.operation);
  if (!policy || policy.status !== "implemented") return { allowed: false, code: "operation_not_enabled", message: `“${req.operation}” is not available for personal data.` };
  const spec = OPERATIONS[req.operation as keyof typeof OPERATIONS] as unknown as OperationSpec<unknown, unknown, unknown> | undefined;
  const parsed = spec?.privateInput?.safeParse(req.input);
  if (!spec || !parsed?.success) return { allowed: false, code: "bad_request", message: "The request does not match the operation's private input." };
  const items = itemCount(parsed.data);
  if (items > policy.maxItems) return { allowed: false, code: "bad_request", message: `At most ${policy.maxItems} items per request.` };

  const eligibility = providerEligibility(deps.env, deps.now?.());
  if (!eligibility.eligible) return { allowed: false, code: "provider_not_eligible", message: eligibility.reason };
  if (!deps.backend) return { allowed: false, code: "private_ai_not_configured", message: "Accounts are not configured on this server, so personal-data AI is unavailable." };

  const auth = await deps.backend.verifyToken(req.token);
  if (!auth.ok) return { allowed: false, code: "unauthenticated", message: `Sign in again (${auth.reason.replace(/_/g, " ")}).` };
  const userId = auth.user.userId;
  const token = req.token as string;

  const role = await deps.backend.membership(req.profileId, userId, token);
  if (!role) return { allowed: false, code: "not_a_member", message: "You are not a member of this profile." };
  if (role === "viewer") return { allowed: false, code: "viewer_only", message: "Viewers cannot use AI on this profile." };

  const consent = checkConsent(await deps.backend.consents(req.profileId, token), { profileId: req.profileId, provider: eligibility.provider, operation: req.operation });
  if (!consent.allowed) return { allowed: false, code: "no_consent", message: `This profile has no valid consent for this AI request (${consent.reason.replace(/_/g, " ")}).` };

  const residual = textFields(parsed.data).flatMap((f) => residualFindings(f.text).map((x) => `${f.path}: ${x.kind}`));
  if (residual.length) return { allowed: false, code: "unsanitised_payload", message: `The request still contains personal data (${residual.slice(0, 5).join("; ")}). Nothing was sent.` };

  const llm: LlmRequest = spec.build(parsed.data);
  const perCall = worstCaseMicroUsd({ promptChars: llm.system.length + llm.user.length + JSON.stringify(llm.jsonSchema).length + 400 * (policy.maxProviderCalls - 1), maxOutputTokens: Math.max(llm.maxOutputTokens, policy.maxOutputTokens) }, deps.prices);
  const amount = perCall * policy.maxProviderCalls;
  const requestId = deps.newRequestId();
  const r = await deps.backend.ledger.reserve({ profileId: req.profileId, userId, requestId, operation: req.operation, amountMicroUsd: amount, year: budgetYear(deps.now?.() ?? new Date()) });
  if (!r.ok) {
    return r.reason === "budget_exhausted"
      ? { allowed: false, code: "budget_exhausted", message: `This profile's AI budget for the year is used up (USD ${((r.usedMicroUsd ?? 0) / 1e6).toFixed(2)} of ${((r.limitMicroUsd ?? 0) / 1e6).toFixed(2)}, including open reservations).` }
      : { allowed: false, code: r.reason === "not_a_member" ? "not_a_member" : "budget_unavailable", message: "The AI budget could not be reserved; nothing was sent." };
  }
  return { allowed: true, requestId, userId, reservedMicroUsd: amount, perCallWorstMicroUsd: perCall, provider: eligibility.provider, modelInput: req.input, items };
}

/** Settlement amount for the provider calls actually made (conservative: unknown usage = worst case). */
export function settlementFor(calls: readonly { result: LlmResult }[], perCallWorstMicroUsd: number, prices: Prices): { actualMicroUsd: number; release: boolean; inputTokens: number; outputTokens: number } {
  if (!calls.length) return { actualMicroUsd: 0, release: true, inputTokens: 0, outputTokens: 0 };
  let total = 0, inputTokens = 0, outputTokens = 0;
  for (const { result } of calls) {
    const u = result.ok ? result.usage : null;
    if (u && typeof u.inputTokens === "number" && typeof u.outputTokens === "number") {
      total += actualMicroUsd(u, prices);
      inputTokens += u.inputTokens;
      outputTokens += u.outputTokens + (u.thinkingTokens ?? 0);
    } else total += perCallWorstMicroUsd;
  }
  return { actualMicroUsd: total, release: false, inputTokens, outputTokens };
}

const REFUSAL_ERROR: Record<GateRefusal, AiErrorCode> = {
  operation_not_enabled: "policy_denied", bad_request: "bad_request", provider_not_eligible: "private_ai_disabled", private_ai_not_configured: "private_ai_disabled",
  unauthenticated: "unauthenticated", not_a_member: "policy_denied", viewer_only: "policy_denied", no_consent: "consent_required", unsanitised_payload: "policy_denied", budget_exhausted: "budget_exhausted", budget_unavailable: "api_error",
};

/** The full private path: gate → grant → runtime (fresh, budgeted) → settlement → privacy-safe log. */
export async function runPrivateAiRequest(deps: PrivateGateDeps & { runtime: AiRunner }, req: PrivateAiRequest): Promise<AiOutcome<unknown> & { gate?: GateRefusal }> {
  const decision = await authorizePrivateAiRequest(deps, req);
  const base = { operation: req.operation as AiOutcome<unknown>["operation"], provider: deps.runtime.provider.name, model: deps.runtime.provider.model, provisional: true as const, fallback: null, notes: [] as string[] };
  if (!decision.allowed) return { ...base, status: "error", liveAi: false, data: null, error: { code: REFUSAL_ERROR[decision.code], message: decision.message }, gate: decision.code };
  const calls: { request: LlmRequest; result: LlmResult }[] = [];
  let outcome: AiOutcome<unknown>;
  try {
    outcome = await deps.runtime.run({ operation: req.operation as AiOutcome<unknown>["operation"], profileId: req.profileId, origin: { kind: "private", grant: issueGrant(req.operation, req.profileId) }, input: decision.modelInput, onProviderCall: (c) => calls.push(c) });
  } catch {
    outcome = { ...base, status: "error", liveAi: false, data: null, error: { code: "api_error", message: "The AI operation failed." } };
  }
  const s = settlementFor(calls, decision.perCallWorstMicroUsd, deps.prices);
  const backend = deps.backend!;
  try {
    if (s.release) await backend.ledger.release(decision.requestId);
    else await backend.ledger.settle(decision.requestId, s.actualMicroUsd);
  } catch {
    // Left reserved: it keeps counting at the reserved amount and is settled at that amount by the sweeper.
  }
  try {
    await backend.log({ requestId: decision.requestId, profileId: req.profileId, operation: req.operation, provider: base.provider, model: base.model, outcome: outcome.status === "live" ? "live" : (outcome.error?.code ?? "error"), inputTokens: s.inputTokens, outputTokens: s.outputTokens, costMicroUsd: s.actualMicroUsd, items: decision.items });
  } catch {
    /* logging must never break the request */
  }
  return outcome;
}
