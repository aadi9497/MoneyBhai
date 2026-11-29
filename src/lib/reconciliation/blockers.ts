/**
 * Why a month cannot be approved yet, item by item, with where to resolve each
 * one — and, for each month-end answer, whether what it says has actually been
 * applied to the records ("answered" is not "applied").
 *
 * Nothing here changes a figure or relaxes a check: it reads the same gates,
 * generated questions and validation as the preview.
 */
import { buildTxnViews, type TxnView } from "@/lib/finance/reconcile";
import type { MonthKey } from "@/lib/finance/types";
import { money, toDecimalString } from "@/lib/money";
import { HOUSING_QUESTION_ID, housingModel } from "./housing";
import { buildPreview, gateStatus, type Preview } from "./review";
import type { ClarificationItem, Workspace } from "./types";
import { SkillError, recordDecision, session } from "./workspace";

export type BlockerStep = "sources" | "questions" | "classify" | "preview";

export interface Blocker {
  id: string;
  kind: "source" | "question" | "answer_not_applied" | "transaction" | "housing" | "check" | "not_counted";
  title: string;
  detail: string | null;
  /** For a failed check: what was expected and what the records give (formatted, with currency). */
  expected: string | null;
  actual: string | null;
  txnIds: string[];
  /** Where it is resolved. */
  action: { step: BlockerStep; label: string; txnId?: string; accountId?: string; questionId?: string };
}

// ---------------------------------------------------------------------------
// Answer treatment: answered ≠ applied
// ---------------------------------------------------------------------------

export interface AnswerTreatment {
  id: string;
  question: string;
  answer: string | null;
  status: "not_answered" | "nothing_to_apply" | "applied" | "needs_confirmation" | "needs_action";
  /** What MoneyBhai found in the records that reflects the answer (for the user to check). */
  records: string[];
  detail: string;
}

const NO = /^\s*(no|none|nothing|nope|n\/a)\b/i;

/** Whether each mandatory answer of an open month has been applied to the records. */
export function answerTreatments(ws: Workspace, month: MonthKey, views: readonly TxnView[] = buildTxnViews(ws.engine)): AnswerTreatment[] {
  const s = ws.months[month];
  if (!s) return [];
  const engine = ws.engine;
  const cur = engine.profile.baseCurrency;
  const m = (x: number) => `${toDecimalString(money(x, cur))} ${cur}`;
  const mv = views.filter((v) => v.month === month);
  const describe = (v: TxnView) => `${v.txn.description} (${v.txn.txnDate})`;
  const recordsFor = (id: string): string[] => {
    switch (id) {
      case "mandatory:shared":
        return [
          ...engine.sharedExpenses.filter((x) => x.date.startsWith(month)).map((x) => `Shared split: ${x.description} — your share ${m(x.userShareMinor)} of ${m(x.totalMinor)}`),
          ...mv.filter((v) => v.personalShare).map((v) => `Personal amount: ${describe(v)} — ${m(v.personalShare!.shareMinor)} counted`),
        ];
      case "mandatory:reimbursements":
        return [
          ...mv.filter((v) => ["reimbursement", "money_received", "money_sent"].includes(v.effectiveType) && (v.classification.source === "correction" || v.classification.source === "monthly_adjustment")).map((v) => `${describe(v)} — ${v.effectiveType.replace(/_/g, " ")} (your decision)`),
          ...engine.settlements.filter((x) => x.date.startsWith(month)).map((x) => `Settlement: ${x.participant} ${x.kind} ${m(x.amountMinor)}`),
        ];
      case "mandatory:manual_items":
      case "mandatory:additional_sources":
        return [
          ...mv.filter((v) => v.txn.origin === "manual").map((v) => `Manual entry: ${describe(v)} ${m(Math.abs(v.baseAmountMinor ?? v.txn.amountMinor))}`),
          ...(id === "mandatory:additional_sources" ? ws.documents.filter((d) => d.month === month).map((d) => `Document: ${d.fileName}${d.sheet ? ` › ${d.sheet}` : ""}`) : []),
        ];
      case "mandatory:other":
        return mv.filter((v) => v.classification.source === "correction" || v.classification.source === "monthly_adjustment").map((v) => `Your correction: ${describe(v)} — ${v.effectiveType.replace(/_/g, " ")}`);
      default:
        return [];
    }
  };
  return s.clarifications
    .filter((c) => c.kind === "mandatory")
    .map((c): AnswerTreatment => {
      const base = { id: c.id, question: c.question, answer: c.answer };
      if (!c.answer) return { ...base, status: "not_answered", records: [], detail: "Not answered yet." };
      if (c.id === HOUSING_QUESTION_ID) {
        const h = housingModel(ws, month, views);
        const records = [...h.items.flatMap((i) => i.links.map((l) => `${i.name}: ${l.description} (${l.date}) — ${m(l.countedMinor)} counted`)), ...h.unmatched.map((u) => `Not linked: ${u.description} (${u.date}) — ${m(u.countedMinor)} counted`)];
        if (h.ok) return { ...base, status: "applied", records, detail: `Applied: housing counted ${m(h.countedTotalMinor)} = your confirmed ${m(h.confirmedTotalMinor ?? 0)}.` };
        const open = h.items.find((i) => i.status !== "applied");
        return { ...base, status: "needs_action", records, detail: open ? `${open.name}: ${open.message}` : `Housing counted ${m(h.countedTotalMinor)}, but you confirmed ${m(h.confirmedTotalMinor ?? 0)}.` };
      }
      if (NO.test(c.answer)) return { ...base, status: "nothing_to_apply", records: [], detail: "Nothing to apply." };
      const records = recordsFor(c.id);
      if (c.treatment) return { ...base, status: "applied", records, detail: c.treatment.status === "applied" ? "You confirmed your answer is applied in the records below." : "You confirmed there is nothing to record for this answer." };
      return {
        ...base,
        status: "needs_confirmation",
        records,
        detail: records.length
          ? "Check that the records below reflect your whole answer, then confirm it is applied. MoneyBhai does not interpret free text on its own."
          : "No record reflects this answer yet. Record it (a manual entry, a split, a personal amount or a classification), or confirm there is nothing to record.",
      };
    });
}

/** The user's explicit confirmation that an answer is applied, or that it needs nothing recorded. */
export function confirmAnswerTreatment(ws: Workspace, month: MonthKey, questionId: string, status: "applied" | "nothing_to_record", userStatement: string, now: Date = new Date()): Workspace {
  const s = session(ws, month);
  const item = s.clarifications.find((c) => c.id === questionId);
  if (!item?.answer) throw new SkillError("Answer the question first.");
  if (questionId === HOUSING_QUESTION_ID) throw new SkillError("Housing amounts are applied by linking each amount to its payment.");
  if (!userStatement.trim()) throw new SkillError("Quote the user's confirmation.");
  const treatment: NonNullable<ClarificationItem["treatment"]> = { status, at: now.toISOString(), userStatement };
  const next = { ...ws, months: { ...ws.months, [month]: { ...s, clarifications: s.clarifications.map((c) => (c.id === questionId ? { ...c, treatment } : c)) } } };
  return recordDecision(next, { month, kind: "answer_treatment", userStatement, input: { questionId, status }, result: `${questionId}: ${status.replace(/_/g, " ")}` }, now);
}

/** Withdraw a treatment confirmation (the answer is then shown as not yet applied). */
export function clearAnswerTreatment(ws: Workspace, month: MonthKey, questionId: string, userStatement: string, now: Date = new Date()): Workspace {
  const s = session(ws, month);
  const next = { ...ws, months: { ...ws.months, [month]: { ...s, clarifications: s.clarifications.map((c) => (c.id === questionId ? { ...c, treatment: null } : c)) } } };
  return recordDecision(next, { month, kind: "answer_treatment_cleared", userStatement, input: { questionId }, result: `${questionId}: treatment confirmation withdrawn` }, now);
}

// ---------------------------------------------------------------------------
// Approval blockers
// ---------------------------------------------------------------------------

const GENERATED_STEP: Record<string, BlockerStep> = { coverage: "sources", housing_item: "questions" };

/**
 * Every reason the month cannot be approved, each with the exact failure (expected and actual amounts for a
 * failed check) and the step where it is resolved. Empty means the preview can be approved.
 */
export function approvalBlockers(ws: Workspace, month: MonthKey, preview: Preview = buildPreview(ws, month), views: readonly TxnView[] = buildTxnViews(ws.engine)): Blocker[] {
  const s = ws.months[month];
  if (!s || ws.engine.closures[month]?.state === "approved") return [];
  const cur = ws.engine.profile.baseCurrency;
  const m = (x: string) => (/^-?\d+$/.test(x) ? `${toDecimalString(money(Number(x), cur))} ${cur}` : x);
  const out: Blocker[] = [];
  const blank = { detail: null, expected: null, actual: null, txnIds: [] as string[] };
  const historical = s.kind === "historical_workbook";

  for (const a of ws.engine.accounts.filter((x) => !x.archived)) {
    const item = s.inventory[a.id];
    if (item && ["complete", "no_activity", "not_required"].includes(item.status)) continue;
    const status = item?.status ?? "expected";
    const title = historical && status === "expected" ? `${a.alias} was added after this month was imported` : `${a.alias}: ${status === "missing" ? "statement missing" : status === "expected" ? "no statement yet" : "coverage not confirmed"}`;
    out.push({ id: `source:${a.id}`, kind: "source", title, ...blank, detail: item?.note ?? (historical ? "Confirm your historical workbook already covers it, or that it had no activity." : null), action: { step: "sources", label: "Resolve in Sources", accountId: a.id } });
  }
  if (!s.sourceGate) out.push({ id: "source:gate", kind: "source", title: "You have not confirmed that every source is in", ...blank, action: { step: "sources", label: "Confirm sources" } });

  const g = preview.gates ?? gateStatus(ws, month, views);
  for (const q of g.clarifications.unanswered) out.push({ id: `question:${q.id}`, kind: "question", title: q.question, ...blank, detail: "Not answered yet.", action: { step: "questions", label: "Answer", questionId: q.id } });
  for (const q of g.clarifications.generated) {
    if (q.kind === "coverage" && out.some((b) => b.kind === "source")) continue; // the account blocker above says the same
    const housing = q.kind === "housing_item" || q.kind === "housing_confirm" || q.kind === "housing_share" || q.kind === "housing_unmatched";
    out.push({ id: `generated:${q.id}`, kind: housing ? "housing" : "transaction", title: q.question, ...blank, txnIds: q.txnIds, action: { step: GENERATED_STEP[q.kind] ?? "classify", label: q.kind === "housing_item" ? "Edit housing amounts" : "Resolve", txnId: q.txnIds[0], questionId: q.kind === "housing_item" ? HOUSING_QUESTION_ID : undefined } });
  }
  for (const v of preview.validation.filter((x) => !x.ok)) {
    const housing = v.check.startsWith("Housing counted");
    out.push({ id: `check:${v.check}`, kind: "check", title: `Check failed: ${v.check}`, detail: housing ? "Link each confirmed housing amount to its payment (or add it as a manual entry), and set the personal amount of any other housing payment." : null, expected: v.unit === "money" ? m(v.expected) : v.expected, actual: v.unit === "money" ? m(v.actual) : v.actual, txnIds: [], action: housing ? { step: "questions", label: "Edit housing amounts", questionId: HOUSING_QUESTION_ID } : { step: "preview", label: "Review the rows" } });
  }
  const asked = new Set(g.clarifications.generated.flatMap((q) => q.txnIds));
  for (const r of preview.unresolved) {
    if (asked.has(r.txnId)) continue;
    out.push({ id: `not_counted:${r.txnId}`, kind: "not_counted", title: `“${r.description}” (${r.date}) is not counted anywhere yet`, detail: r.reason, expected: null, actual: null, txnIds: [r.txnId], action: { step: "classify", label: "Edit transaction", txnId: r.txnId } });
  }
  for (const t of answerTreatments(ws, month, views)) {
    if (t.status !== "needs_confirmation") continue; // housing is covered by its own items and check above
    out.push({ id: `treatment:${t.id}`, kind: "answer_not_applied", title: `Answered, not yet applied: ${t.question}`, detail: t.detail, expected: null, actual: null, txnIds: [], action: { step: "questions", label: "Review answer", questionId: t.id } });
  }
  return out;
}
