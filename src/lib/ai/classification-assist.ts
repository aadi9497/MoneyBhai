/**
 * Browser side of AI transaction classification (Phase 1B.2).
 *
 * Which transactions are sent: only those MoneyBhai's deterministic layers left unresolved (or
 * decided only by a generic keyword pattern, or by an earlier AI proposal) — never ones decided by
 * the user's corrections, confirmed rules, profile policies or approved history — and only when
 * they come from an approved synthetic statement, in a profile created from an approved synthetic
 * profile context, in the synthetic demo. Everything else stays local.
 *
 * Results are applied only to the exact request they answer (context hash) and only to
 * transactions that are still unchanged and open. They are stored as proposals: the user accepts
 * them (in bulk where no confirmation is needed) through the existing classify decision.
 */
import { buildTxnViews, type TxnView } from "@/lib/finance/reconcile";
import type { ClassificationSuggestion } from "@/lib/finance/types";
import { applySuggestions, createWorkspace, onboardingInput, type DecisionInput, type Workspace } from "@/lib/reconciliation";
import { APPROVED_CLASSIFICATION_FIXTURES, APPROVED_PROFILE_CONTEXTS, type ApprovedClassificationFixture, type ApprovedProfileContext } from "./approved-classification.generated";
import { aiAvailability } from "./assist";
import type { AiRunner } from "./runtime";
import { classificationContextHash, classificationProfileSnapshot, MATERIAL_TYPES, type ClassificationProposals, type ClassifyTransactionsInput, type ProfileSnapshot } from "./transaction-classification";
import type { AiOutcome } from "./types";

export const CLASSIFICATION_BATCH_SIZE = 25;
const CONTEXT_DATE = new Date("2026-11-01T00:00:00Z");
const snapshots = new Map<string, ProfileSnapshot>();

/** The profile snapshot of a profile freshly created from an approved synthetic context (shared with the server). */
export function contextProfileSnapshot(contextId: string): ProfileSnapshot | null {
  if (!snapshots.has(contextId)) {
    const ctx = APPROVED_PROFILE_CONTEXTS.find((c) => c.id === contextId);
    if (!ctx) return null;
    snapshots.set(contextId, classificationProfileSnapshot(createWorkspace(onboardingInput.parse(ctx.onboarding), "2026-11", CONTEXT_DATE)));
  }
  return snapshots.get(contextId)!;
}

/** The approved synthetic context this profile was created from — only if its configuration is still identical. */
export function matchProfileContext(ws: Workspace): ApprovedProfileContext | null {
  const mine = JSON.stringify(classificationProfileSnapshot(ws));
  return APPROVED_PROFILE_CONTEXTS.find((c) => JSON.stringify(contextProfileSnapshot(c.id)) === mine) ?? null;
}

const fixtureOf = (sha: string | null) => (sha ? (APPROVED_CLASSIFICATION_FIXTURES.find((f) => f.sha256 === sha) ?? null) : null);

/** What AI may classify: unresolved, keyword-only or earlier-AI transactions. Decisions by the user, rules, policies or history are never re-sent. */
const eligibleSource = (v: TxnView) =>
  v.classification.source === "pending" || v.classification.source === "ai_suggestion" || (v.classification.source === "merchant_rule" && /^Known merchant pattern/.test(v.classification.reason));

export interface ClassificationPlan {
  /** Why AI classification is not available, or null. */
  unavailable: string | null;
  context: ApprovedProfileContext | null;
  requests: ClassifyTransactionsInput[];
  /** Decided locally (user, confirmed rules, policies, approved history): never sent. */
  local: number;
  /** Open transactions from files that are not approved synthetic fixtures: stay on the device. */
  localOnly: number;
}

export function classificationPlan(ws: Workspace, month: string, demo: boolean): ClassificationPlan {
  const views = buildTxnViews(ws.engine).filter((v) => v.month === month && !v.locked && !v.excludedAsDuplicate);
  const none = (unavailable: string): ClassificationPlan => ({ unavailable, context: null, requests: [], local: 0, localOnly: 0 });
  if (!demo) return none("AI transaction classification is not available for personal profiles in this phase. Your transactions stay on this device.");
  const context = matchProfileContext(ws);
  if (!context) return none("AI transaction classification is limited to profiles created from MoneyBhai's approved synthetic profile contexts (Settings → Synthetic AI classification profiles), with their categories and rules unchanged.");
  const gate = aiAvailability(ws, month, "classify_transactions");
  if (!gate.allowed) return { ...none(gate.reason ?? "Not available at this step."), context };
  const eligible = views.filter(eligibleSource);
  const local = views.length - eligible.length;
  const groups = new Map<string, { fixture: ApprovedClassificationFixture; txns: TxnView[] }>();
  let localOnly = 0;
  for (const v of eligible) {
    const fixture = fixtureOf(v.txn.fileFingerprint);
    const account = ws.engine.accounts.find((a) => a.id === v.txn.accountId);
    if (!fixture || !account || account.kind !== fixture.account.kind || account.currency !== fixture.account.currency) {
      localOnly++;
      continue;
    }
    const g = groups.get(fixture.sha256) ?? { fixture, txns: [] };
    g.txns.push(v);
    groups.set(fixture.sha256, g);
  }
  const requests: ClassifyTransactionsInput[] = [];
  for (const { fixture, txns } of groups.values()) {
    for (let i = 0; i < txns.length; i += CLASSIFICATION_BATCH_SIZE) {
      requests.push({
        fixtureSha256: fixture.sha256,
        profileContextId: context.id,
        profile: classificationProfileSnapshot(ws),
        history: context.history as ClassifyTransactionsInput["history"],
        account: { kind: fixture.account.kind, currency: fixture.account.currency } as ClassifyTransactionsInput["account"],
        transactions: txns.slice(i, i + CLASSIFICATION_BATCH_SIZE).map((v) => ({ txnId: v.txn.id, date: v.txn.txnDate, description: v.txn.description, amountMinor: v.txn.amountMinor, currency: v.txn.currency })),
      });
    }
  }
  return { unavailable: requests.length ? null : "Nothing to classify: every transaction is decided by you, your rules, policies or approved history, or comes from a file that stays on this device.", context, requests, local, localOnly };
}

/** Runs the planned batches (one request per batch of up to 25 transactions). */
export async function aiClassifyTransactions(rt: AiRunner, ws: Workspace, plan: ClassificationPlan): Promise<{ request: ClassifyTransactionsInput; outcome: AiOutcome<ClassificationProposals> }[]> {
  const out: { request: ClassifyTransactionsInput; outcome: AiOutcome<ClassificationProposals> }[] = [];
  for (const request of plan.requests) {
    const outcome = await rt.run<ClassificationProposals>({
      operation: "classify_transactions",
      profileId: ws.engine.profile.id,
      origin: { kind: "approved_fixture", sha256: request.fixtureSha256 },
      input: request,
      fallback: { label: "No AI: these transactions stay open as questions for you", data: null },
    });
    out.push({ request, outcome });
  }
  return out;
}

const CONFIDENCE = { low: "high", medium: "medium", high: "low" } as const;

/**
 * Stores a live or cached result as proposals — only if it answers exactly this request, and only for
 * transactions that are still unchanged and open. Nothing else changes.
 */
export function applyClassificationOutcome(ws: Workspace, request: ClassifyTransactionsInput, outcome: AiOutcome<ClassificationProposals>, now: Date = new Date()): { ws: Workspace; applied: number; skipped: string[] } {
  if (!outcome.data || (outcome.status !== "live" && outcome.status !== "cached")) return { ws, applied: 0, skipped: [] };
  if (outcome.data.contextHash !== classificationContextHash(request)) return { ws, applied: 0, skipped: ["The AI result does not belong to this request; nothing was applied."] };
  const sent = new Map(request.transactions.map((t) => [t.txnId, t]));
  const views = new Map(buildTxnViews(ws.engine).map((v) => [v.txn.id, v]));
  const skipped: string[] = [];
  const by = `runtime-ai:${outcome.status}:${outcome.provider}:${outcome.model ?? "unknown"}`;
  const suggestions = outcome.data.proposals.flatMap((p) => {
    const t = sent.get(p.txnId);
    const v = views.get(p.txnId);
    if (!t || !v || v.locked || v.txn.txnDate !== t.date || v.txn.description !== t.description || v.txn.amountMinor !== t.amountMinor || v.txn.currency !== t.currency || !eligibleSource(v)) {
      skipped.push(p.txnId);
      return [];
    }
    const reason = `${p.rationale}${p.evidence.text ? ` (evidence: ${p.evidence.kind.replace("_", " ")} “${p.evidence.text}”)` : ""}`;
    return [{
      txnId: p.txnId,
      type: p.type ?? ("pending" as const),
      categoryId: p.categoryId,
      incomeSourceId: p.incomeSourceId,
      reason: reason || "AI proposal",
      confidence: CONFIDENCE[p.uncertainty],
      merchantType: p.merchantType,
      review: p.status,
      question: p.question,
      options: p.options.filter((o) => o.type !== "reimbursement" && o.type !== "shared_expense"),
      evidence: p.evidence,
      reviewReasons: p.reviewReasons,
    }];
  });
  if (!suggestions.length) return { ws, applied: 0, skipped };
  return { ws: applySuggestions(ws, { by, suggestions }, now).ws, applied: suggestions.length, skipped };
}

/**
 * The user's acceptance of AI proposals, as ordinary one-time classify decisions (never permanent rules).
 * "bulk": only plain proposals — never one that needs confirmation, never a material type, never an
 * unresolved item (defence in depth: re-checked here, whatever the stored review status says).
 * "individual": the user confirmed this specific item in its own review card.
 */
export function acceptAiProposals(ws: Workspace, txnIds: readonly string[], mode: "bulk" | "individual"): DecisionInput[] {
  const suggestions = ws.engine.suggestions ?? {};
  return txnIds.flatMap((id) => {
    const s = suggestions[id] as ClassificationSuggestion | undefined;
    const txn = ws.engine.transactions.find((t) => t.id === id);
    if (!s || !txn || s.type === "pending") return [];
    if (mode === "bulk" && !bulkAcceptable(s)) return [];
    return [{
      kind: "classify" as const,
      txnId: id,
      classification: { type: s.type, categoryId: s.categoryId, incomeSourceId: s.incomeSourceId },
      scope: "this" as const,
      confirmPermanent: false,
      note: null,
      userStatement: `Accepted the AI proposal for “${txn.description}” on ${txn.txnDate} after review (${mode === "individual" ? (s.review === "needs_confirmation" ? "confirmed by me individually" : "accepted individually") : "accepted in bulk"}): ${s.reason}`.slice(0, 500),
    }];
  });
}

/** Whether a stored proposal may be accepted together with others (no material assumption, nothing asked). */
export const bulkAcceptable = (s: ClassificationSuggestion) => s.type !== "pending" && s.review === "proposed" && !MATERIAL_TYPES.has(s.type) && !(s.reviewReasons ?? []).length;

/** One-click answer to an AI question/option for an unresolved transaction. */
export function answerWithOption(ws: Workspace, txnId: string, option: { label: string; type: string; categoryId: string | null }): DecisionInput[] {
  const txn = ws.engine.transactions.find((t) => t.id === txnId);
  if (!txn) return [];
  return [{ kind: "classify", txnId, classification: { type: option.type as never, categoryId: option.categoryId, incomeSourceId: null }, scope: "this", confirmPermanent: false, note: null, userStatement: `My answer for “${txn.description}” on ${txn.txnDate}: ${option.label}` }];
}

/** How a stored AI proposal was produced: a live model call in this session, or a cached result of an identical earlier request. */
export function aiProvenance(by: string | undefined): "live" | "cached" | null {
  const m = /^runtime-ai:(live|cached):/.exec(by ?? "");
  return m ? (m[1] as "live" | "cached") : null;
}
