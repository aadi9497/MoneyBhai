/**
 * Server-only (never imported by browser code): the synthetic-only boundary for
 * `classify_transactions` (Phase 1B.2).
 *
 * A request is allowed only if EVERY model-bound field is identical to the server's own
 * canonical content:
 *  - the statement is an approved synthetic classification fixture (fingerprint), uploaded to
 *    an account of the fixture's kind and currency;
 *  - the profile context is an approved synthetic context, and the browser's profile snapshot
 *    (categories, definitions, parents, income sources, rules) equals the snapshot of a profile
 *    freshly created from that context — an edited or personal profile is refused;
 *  - the history examples are exactly the context's approved examples;
 *  - every transaction equals a canonical transaction of that fixture (date, description,
 *    signed amount, currency), each at most once.
 * The canonical input is returned and the model request is built from it. Transaction ids are
 * MoneyBhai's own and never reach the model (the prompt uses t1…tn).
 */
import { isDeepStrictEqual } from "node:util";
import { createWorkspace, onboardingInput } from "@/lib/reconciliation";
import { APPROVED_PROFILE_CONTEXTS } from "../approved-classification.generated";
import type { PolicyDecision } from "../privacy";
import { classificationProfileSnapshot, type ClassifyTransactionsInput } from "../transaction-classification";
import { APPROVED_CLASSIFICATION_CONTENT } from "./approved-classification-content.generated";

const CONTEXT_DATE = new Date("2026-11-01T00:00:00Z");
const snapshots = new Map<string, ReturnType<typeof classificationProfileSnapshot>>();

/** The snapshot of a profile freshly created from an approved synthetic context. */
export function canonicalProfileSnapshot(contextId: string) {
  if (!snapshots.has(contextId)) {
    const ctx = APPROVED_PROFILE_CONTEXTS.find((c) => c.id === contextId);
    if (!ctx) return null;
    snapshots.set(contextId, classificationProfileSnapshot(createWorkspace(onboardingInput.parse(ctx.onboarding), "2026-11", CONTEXT_DATE)));
  }
  return snapshots.get(contextId)!;
}

export function verifyClassificationInput(sha256: string, input: unknown): PolicyDecision {
  const deny = (reason: string): PolicyDecision => ({ allowed: false, reason: `${reason} In this phase only MoneyBhai's approved synthetic transactions and synthetic profile contexts may be classified by AI; other data stays on the device.` });
  const i = input as ClassifyTransactionsInput;
  if (i.fixtureSha256 !== sha256) return deny("The request names two different files.");
  const fixture = APPROVED_CLASSIFICATION_CONTENT[sha256];
  if (!fixture) return deny("These transactions do not come from an approved synthetic fixture.");
  if (!isDeepStrictEqual(i.account, fixture.account)) return deny("The account kind or currency differs from the approved fixture's account.");
  const ctx = APPROVED_PROFILE_CONTEXTS.find((c) => c.id === i.profileContextId);
  const profile = canonicalProfileSnapshot(i.profileContextId);
  if (!ctx || !profile) return deny("This is not an approved synthetic profile context.");
  if (!isDeepStrictEqual(i.profile, profile)) return deny("The profile's categories, definitions, income sources or rules differ from the approved synthetic context.");
  if (!isDeepStrictEqual(i.history, ctx.history)) return deny("The history examples differ from the approved synthetic context.");
  const used = new Set<number>();
  for (const t of i.transactions) {
    const n = fixture.transactions.findIndex((c, k) => !used.has(k) && c.date === t.date && c.description === t.description && c.amountMinor === t.amountMinor && c.currency === t.currency);
    if (n < 0) return deny("A transaction does not match the approved fixture (altered, invented or repeated).");
    used.add(n);
  }
  if (new Set(i.transactions.map((t) => t.txnId)).size !== i.transactions.length) return deny("A transaction id is repeated.");
  const canonical: ClassifyTransactionsInput = {
    fixtureSha256: sha256,
    profileContextId: ctx.id,
    profile,
    history: ctx.history as ClassifyTransactionsInput["history"],
    account: { ...fixture.account } as ClassifyTransactionsInput["account"],
    transactions: i.transactions.map((t) => {
      const c = fixture.transactions.find((x) => x.date === t.date && x.description === t.description && x.amountMinor === t.amountMinor && x.currency === t.currency)!;
      return { txnId: t.txnId, date: c.date, description: c.description, amountMinor: c.amountMinor, currency: c.currency };
    }),
  };
  return { allowed: true, reason: `Approved synthetic fixture “${fixture.id}” with synthetic profile context “${ctx.id}” (every model-bound field verified).`, canonicalInput: canonical };
}
