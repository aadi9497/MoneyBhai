/**
 * Server only — Package B gate for personal-data AI requests. NOT WIRED into /api/ai yet: personal-data AI
 * stays disabled until the owner completes the setup and approves activation.
 *
 * Every check fails closed, in this order, before any provider call:
 *   1. provider eligibility (private mode, owner allowance, attested data-handling terms);
 *   2. a valid Supabase access token (signature, issuer, audience, expiry);
 *   3. membership of the profile with at least the "member" role (viewers cannot spend);
 *   4. a current, unrevoked consent covering the operation, provider and data categories;
 *   5. the payload is already sanitised — the server re-runs the detectors on every free-text field and
 *      refuses if anything personal remains (it never "fixes" a payload silently);
 *   6. an atomic budget reservation of the request's worst-case cost.
 * After the call: settle with the actual usage, or release when nothing billable happened.
 */
import { actualMicroUsd, budgetYear, worstCaseMicroUsd, type BudgetLedger, type Prices } from "@/lib/budget";
import { checkConsent, type ConsentRecord } from "@/lib/consent";
import type { VerifyResult } from "@/lib/auth/jwt";
import { residualFindings } from "@/lib/privacy";
import { providerEligibility } from "../eligibility";

export interface PrivateGateDeps {
  env: Record<string, string | undefined>;
  verifyToken(token: string | null): Promise<VerifyResult>;
  membership(profileId: string, userId: string): Promise<"owner" | "member" | "viewer" | null>;
  consents(profileId: string): Promise<readonly ConsentRecord[]>;
  ledger: BudgetLedger;
  prices: Prices;
  newRequestId(): string;
  now?: () => Date;
}

export interface PrivateAiRequest {
  token: string | null;
  profileId: string;
  operation: string;
  /** The browser-sanitised payload (its free-text fields are re-checked here). */
  payload: unknown;
  /** Size of the model-bound prompt and its output limit (for the worst-case reservation). */
  promptChars: number;
  maxOutputTokens: number;
}

export type GateDecision =
  | { allowed: true; requestId: string; userId: string; reservedMicroUsd: number; provider: string }
  | { allowed: false; code: "provider_not_eligible" | "unauthenticated" | "not_a_member" | "viewer_only" | "no_consent" | "unsanitised_payload" | "budget_exhausted" | "budget_unavailable"; message: string };

/** Free-text fields that may carry personal data; ids, enums, dates and amounts are not scanned. */
const TEXT_KEYS = new Set(["description", "definition", "name", "label", "question", "text", "rules", "header", "cells"]);
function textFields(v: unknown, key = "", out: { path: string; text: string }[] = [], path = "$"): { path: string; text: string }[] {
  if (typeof v === "string") { if (TEXT_KEYS.has(key)) out.push({ path, text: v }); return out; }
  if (Array.isArray(v)) { v.forEach((x, i) => textFields(x, key, out, `${path}[${i}]`)); return out; }
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) textFields(x, k, out, `${path}.${k}`);
  return out;
}

export async function authorizePrivateAiRequest(deps: PrivateGateDeps, req: PrivateAiRequest): Promise<GateDecision> {
  const eligibility = providerEligibility(deps.env);
  if (!eligibility.eligible) return { allowed: false, code: "provider_not_eligible", message: eligibility.reason };

  const auth = await deps.verifyToken(req.token);
  if (!auth.ok) return { allowed: false, code: "unauthenticated", message: `Sign in again (${auth.reason.replace(/_/g, " ")}).` };
  const userId = auth.user.userId;

  const role = await deps.membership(req.profileId, userId);
  if (!role) return { allowed: false, code: "not_a_member", message: "You are not a member of this profile." };
  if (role === "viewer") return { allowed: false, code: "viewer_only", message: "Viewers cannot use AI on this profile." };

  const consent = checkConsent(await deps.consents(req.profileId), { profileId: req.profileId, provider: eligibility.provider, operation: req.operation });
  if (!consent.allowed) return { allowed: false, code: "no_consent", message: `This profile has no valid consent for this AI request (${consent.reason.replace(/_/g, " ")}).` };

  const residual = textFields(req.payload).flatMap((f) => residualFindings(f.text).map((x) => `${f.path}: ${x.kind}`));
  if (residual.length) return { allowed: false, code: "unsanitised_payload", message: `The request still contains personal data (${residual.slice(0, 5).join("; ")}). Nothing was sent.` };

  const requestId = deps.newRequestId();
  const amount = worstCaseMicroUsd({ promptChars: req.promptChars, maxOutputTokens: req.maxOutputTokens }, deps.prices);
  const r = await deps.ledger.reserve({ profileId: req.profileId, userId, requestId, operation: req.operation, amountMicroUsd: amount, year: budgetYear(deps.now?.() ?? new Date()) });
  if (!r.ok) {
    return r.reason === "budget_exhausted"
      ? { allowed: false, code: "budget_exhausted", message: `This profile's AI budget for the year is used up (USD ${((r.usedMicroUsd ?? 0) / 1e6).toFixed(2)} of ${((r.limitMicroUsd ?? 0) / 1e6).toFixed(2)}).` }
      : { allowed: false, code: r.reason === "not_a_member" ? "not_a_member" : "budget_unavailable", message: "The AI budget could not be reserved; nothing was sent." };
  }
  return { allowed: true, requestId, userId, reservedMicroUsd: amount, provider: eligibility.provider };
}

/** After the provider call: settle with actual usage, or release when nothing billable happened. */
export async function finishPrivateAiRequest(deps: Pick<PrivateGateDeps, "ledger" | "prices">, requestId: string, usage: { inputTokens?: number | null; outputTokens?: number | null; thinkingTokens?: number | null } | null) {
  if (!usage || ((usage.inputTokens ?? 0) === 0 && (usage.outputTokens ?? 0) === 0)) return { settled: false, ...(await deps.ledger.release(requestId)) };
  return { settled: true, actualMicroUsd: actualMicroUsd(usage, deps.prices), ...(await deps.ledger.settle(requestId, actualMicroUsd(usage, deps.prices))) };
}
