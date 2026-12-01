/**
 * Gates, questions and the complete itemised preview.
 *
 *  - Source collection gate: every account is complete / no_activity /
 *    not_required, and the user confirmed nothing else is outstanding.
 *  - Clarification gate: the six mandatory questions are answered, every
 *    interpreter question is answered, and every generated
 *    (transaction-specific) question is resolved by a user decision.
 *  - Preview: every figure comes from the engine (src/lib/finance); this
 *    module only arranges and validates it. Its hash binds an approval to
 *    exactly what the user saw.
 */
import { answerMonthQuestion } from "@/lib/finance/actions";
import { totalsFromEntries } from "@/lib/finance/analytics";
import { ruleOverlapFor } from "@/lib/finance/classify";
import { fnv1a64 } from "@/lib/finance/ids";
import { buildMonthView, buildTxnViews, ledgerEntry, movementReportApplies, personalShareApplies, type ReviewIssue, type TxnView } from "@/lib/finance/reconcile";
import type { MonthKey, MonthQuestionId, TransactionType } from "@/lib/finance/types";
import { TYPE_LABELS } from "@/lib/format";
import { toDecimalString, money } from "@/lib/money";
import { HOUSING_QUESTION_ID, housingModel } from "./housing";
import type { ClarificationsInput } from "./schemas";
import type { ClarificationItem, InventoryItem, Workspace } from "./types";
import { SkillError, amountToMinor, recordDecision, reportingCategory, session } from "./workspace";

const dec = (minor: number, currency: string) => toDecimalString(money(minor, currency));

// ---------------------------------------------------------------------------
// Clarifications
// ---------------------------------------------------------------------------

const ENGINE_QUESTION: Partial<Record<string, MonthQuestionId>> = {
  "mandatory:shared": "shared",
  "mandatory:reimbursements": "clarify",
  "mandatory:other": "other",
};

export function recordClarifications(ws0: Workspace, month: MonthKey, input: ClarificationsInput, now: Date = new Date()): Workspace {
  let ws = ws0;
  const s = session(ws, month);
  let items: ClarificationItem[] = [...s.clarifications];
  for (const q of input.add) {
    const id = `interpreter:${q.id}`;
    if (items.some((i) => i.id === id)) throw new SkillError(`Question ${id} already exists.`);
    items.push({ id, kind: "interpreter", question: q.question, txnIds: q.txnIds, answer: null, answeredAt: null });
  }
  for (const a of input.answers) {
    const item = items.find((i) => i.id === a.id);
    if (!item) throw new SkillError(`Unknown question "${a.id}". Open questions: ${items.filter((i) => !i.answer).map((i) => i.id).join(", ")}`);
    if (item.kind === "mandatory" && !s.sourceGate) throw new SkillError("The mandatory questions are asked after source collection: first collect every document and record the user's confirmation (sources-confirmed), then ask them.");
    let finalPersonalHousingMinor: number | null | undefined = item.finalPersonalHousingMinor;
    if (a.id === "mandatory:housing") {
      if (a.finalPersonalHousing === null) throw new SkillError('The housing answer needs finalPersonalHousing: the confirmed personal housing total for the month ("0.00" if none).');
      finalPersonalHousingMinor = amountToMinor(a.finalPersonalHousing, ws.engine.profile.baseCurrency);
    }
    // A changed answer needs its treatment confirmed again; a housing answer given here (a total only) replaces any per-expense amounts.
    items = items.map((i) => (i.id === a.id ? { ...i, answer: a.answer, answeredAt: now.toISOString(), ...(finalPersonalHousingMinor !== undefined ? { finalPersonalHousingMinor } : {}), ...(a.id === "mandatory:housing" ? { housingItems: null } : {}), treatment: i.answer === a.answer ? (i.treatment ?? null) : null } : i));
    ws = recordDecision(ws, { month, kind: "clarification", userStatement: a.answer, input: a, result: `Answered ${a.id}` }, now);
  }
  ws = { ...ws, months: { ...ws.months, [month]: { ...session(ws, month), clarifications: items } } };

  // Mirror the mandatory answers into the engine's month-end checks.
  const answered = (id: string) => items.find((i) => i.id === id)?.answer ?? null;
  const label = (text: string) => (/^\s*(no|none|nothing|nope|n\/a)\b/i.test(text) ? ("no" as const) : ("yes_handled" as const));
  let engine = ws.engine;
  for (const [id, q] of Object.entries(ENGINE_QUESTION)) {
    const text = answered(id);
    // An edited answer replaces the earlier one in the engine's month-end checks too.
    const current = engine.resolutions.questions[month]?.[q!];
    if (text && (current?.note !== text || current.answer !== label(text))) engine = answerMonthQuestion(engine, month, q!, { answer: label(text), note: text });
  }
  const sources = answered("mandatory:additional_sources");
  const manual = answered("mandatory:manual_items");
  const missing = sources && manual ? { answer: label(sources) === "no" && label(manual) === "no" ? ("no" as const) : ("yes_handled" as const), note: `${sources} / ${manual}` } : null;
  const currentMissing = engine.resolutions.questions[month]?.missing;
  if (missing && (currentMissing?.note !== missing.note || currentMissing.answer !== missing.answer)) engine = answerMonthQuestion(engine, month, "missing", missing);
  return { ...ws, engine };
}

// ---------------------------------------------------------------------------
// Generated (transaction-specific) questions
// ---------------------------------------------------------------------------

export interface GeneratedQuestion {
  id: string;
  kind: ReviewIssue["kind"] | "interpretation_conflict" | "low_confidence" | "ai_proposal" | "ai_confirm" | "rule_conflict" | "cross_document_duplicate" | "housing_confirm" | "fee_link" | "housing_item" | "housing_unmatched";
  txnIds: string[];
  question: string;
  /** Decision kind(s) that resolve it. */
  resolveWith: string;
}

const USER_SOURCES = new Set(["correction", "monthly_adjustment", "user_rule", "workbook"]);

function describe(v: TxnView, currency: string) {
  const amt = v.txn.amountMinor;
  return `“${v.txn.description}” on ${v.txn.txnDate} (${amt < 0 ? "−" : "+"}${dec(Math.abs(amt), v.txn.currency)} ${v.txn.currency}${v.txn.currency !== currency ? ", foreign currency" : ""})`;
}

export function generatedQuestions(ws: Workspace, month: MonthKey, views: readonly TxnView[] = buildTxnViews(ws.engine)): GeneratedQuestion[] {
  const engine = ws.engine;
  const currency = engine.profile.baseCurrency;
  const mv = buildMonthView(engine, month, views);
  const byId = new Map(mv.transactions.map((v) => [v.txn.id, v]));
  const catName = (id: string | null) => (id ? (engine.categories.find((c) => c.id === id)?.name ?? id) : "no category");
  const out: GeneratedQuestion[] = [];
  for (const issue of mv.issues) {
    if (issue.kind === "question") continue; // the mandatory questions cover these
    const v = issue.txnId ? byId.get(issue.txnId) : undefined;
    const what = v ? describe(v, currency) : "";
    const text: Record<string, [string, string]> = {
      classify: [`What is ${what}? ${issue.reason}`, "classify / exclude / shared_expense / reimbursement"],
      category: [`Which category does ${what} belong to?`, "classify"],
      shared_details: [`${what} is marked shared: who shared it, and what is your exact personal share or the agreed split?`, "shared_expense"],
      shared_suggestion: [`Was ${what} shared with anyone? If yes, with whom and what is your share?`, "shared_expense / not_shared"],
      housing_share: [`${what} is a housing bill and you share your home: what is your final personal share of it this month?`, "housing_share"],
      fx_rate: [`${what} is in ${v?.txn.currency}. What amount in ${currency} was actually charged? (No exchange rate is ever assumed.)`, "fx_amount"],
      duplicate: [`${what} matches another transaction (same account, merchant and amount within 3 days). Are they the same payment or two separate ones?`, "duplicate"],
      date: [`${what} only has a posting date. Is ${v?.txn.txnDate} the right transaction date for monthly reporting?`, "confirm_date"],
      coverage: [`${issue.title}: ${issue.reason}`, "source --action no_activity (or extract the statement)"],
    };
    const [question, resolveWith] = text[issue.kind] ?? [issue.title, "classify"];
    out.push({ id: issue.id, kind: issue.kind, txnIds: issue.txnId ? [issue.txnId] : [], question, resolveWith });
  }

  // Every housing bill needs this month's confirmed personal amount — shared home or not, Rent or a Rent subcategory.
  const issueIds = new Set(out.map((q) => q.id));
  for (const v of mv.transactions) {
    const cat = v.classification.categoryId;
    if (v.effectiveType !== "personal_expense" || v.txn.amountMinor >= 0 || !cat || v.excludedAsDuplicate) continue;
    if (reportingCategory(ws, cat) !== "rent" || v.housingShareMinor !== null || issueIds.has(`housing_share:${v.txn.id}`)) continue;
    out.push({ id: `housing:${v.txn.id}`, kind: "housing_confirm", txnIds: [v.txn.id], question: `${describe(v, currency)} is a housing cost. What is your final personal amount for it this month? (The full amount only if you alone pay it — nothing is assumed from earlier months.)`, resolveWith: "housing_share (personalShare may equal the full amount)" });
  }

  // Per-expense housing amounts the user confirmed: each must be applied to its payment(s), and a housing payment
  // left unmatched must not be counted on top of them.
  const housingQ = ws.months[month]?.clarifications.find((c) => c.id === HOUSING_QUESTION_ID);
  if (housingQ?.housingItems && housingQ.answer) {
    const hm = housingModel(ws, month, views);
    hm.items.forEach((item, i) => {
      if (item.status !== "applied") out.push({ id: `housing_item:${i}:${item.name}`, kind: "housing_item", txnIds: item.links.map((l) => l.txnId), question: `${item.name}: ${item.message}`, resolveWith: "housing answer (link / manual entry)" });
    });
    for (const u of hm.unmatched) {
      if (u.countedMinor === 0 || u.housingShareMinor === null) continue; // not counted, or asked by housing_confirm above
      out.push({ id: `housing_unmatched:${u.txnId}`, kind: "housing_unmatched", txnIds: [u.txnId], question: `“${u.description}” (${u.date}) is counted as housing (${dec(u.countedMinor, currency)} ${currency}) but is not linked to any of your confirmed housing amounts, so it would be counted on top of them. Link it to one of your housing expenses, or set its personal amount to 0.00.`, resolveWith: "housing answer / housing_share" });
    }
  }

  // Currency/foreign fees the engine could not tie to a purchase: ask which purchase they belong to.
  const day = 86_400_000;
  for (const v of mv.transactions) {
    const c = v.classification;
    if (c.source !== "profile_policy" || !/^Bank or card fee/.test(c.reason) || !/FOREIGN|\bFX\b|FOREX|CROSS.?BORDER|MARKUP|MARK-UP|CONVERSION|INT'?L|INTERNATIONAL/.test(v.txn.description.toUpperCase())) continue;
    const candidates = mv.transactions.filter((p) => p.txn.id !== v.txn.id && p.txn.accountId === v.txn.accountId && p.txn.amountMinor < 0 && !/^Bank or card fee/.test(p.classification.reason) && (Date.parse(v.txn.txnDate) - Date.parse(p.txn.txnDate)) / day >= 0 && (Date.parse(v.txn.txnDate) - Date.parse(p.txn.txnDate)) / day <= 3);
    if (!candidates.length) continue;
    out.push({ id: `fee:${v.txn.id}`, kind: "fee_link", txnIds: [v.txn.id, ...candidates.map((p) => p.txn.id)], question: `${describe(v, currency)} looks like a fee on a purchase. Which one — ${candidates.map((p) => `“${p.txn.description}” (${p.txn.txnDate})`).join(", ")}? The fee will follow its category. If it belongs to none, it stays Miscellaneous.`, resolveWith: "link_fee (or classify to keep it as Miscellaneous)" });
  }

  // Confirmed rules of equal standing that classify a transaction differently: only recency decided — ask.
  for (const v of mv.transactions) {
    if (v.classification.source !== "user_rule") continue;
    const o = ruleOverlapFor(v.txn, engine.rules);
    if (!o || o.resolution !== "tie") continue;
    const other = o.others[0];
    const outcome = (r: typeof other) => `${TYPE_LABELS[r.action.type]}${r.action.categoryId ? ` / ${catName(r.action.categoryId)}` : ""}`;
    out.push({ id: `rule_conflict:${v.txn.id}`, kind: "rule_conflict", txnIds: [v.txn.id], question: `${describe(v, currency)} matches your rules “${o.winner.name}” (${outcome(o.winner)}) and “${other.name}” (${outcome(other)}) with the same priority (${o.winner.priority}). MoneyBhai applied the newer rule, but your preferences do not settle it. Which is right? Decide this transaction, or give one rule a higher priority in the Rulebook.`, resolveWith: "classify (or change a rule's priority)" });
  }

  const suggestions = engine.suggestions ?? {};
  for (const v of mv.transactions) {
    const s = suggestions[v.txn.id];
    if (!s || USER_SOURCES.has(v.classification.source) || v.effectiveType === "pending") continue;
    if (v.classification.source !== "ai_suggestion" && (s.type !== v.classification.type || (s.categoryId ?? null) !== (v.classification.categoryId ?? null))) {
      out.push({
        id: `conflict:${v.txn.id}`,
        kind: "interpretation_conflict",
        txnIds: [v.txn.id],
        question: `${describe(v, currency)}: the deterministic rule says ${TYPE_LABELS[v.classification.type]} / ${catName(v.classification.categoryId)} (${v.classification.reason.replace(/\.$/, "")}), but my reading says ${TYPE_LABELS[s.type]} / ${catName(s.categoryId)} (${s.reason.replace(/\.$/, "")}). Which is right?`,
        resolveWith: "classify",
      });
    } else if (v.classification.source === "ai_suggestion" && s.review === "needs_confirmation") {
      out.push({ id: `ai-confirm:${v.txn.id}`, kind: "ai_confirm", txnIds: [v.txn.id], question: `AI proposes ${TYPE_LABELS[s.type]}${s.categoryId ? ` / ${catName(s.categoryId)}` : ""} for ${describe(v, currency)}: ${s.reason.replace(/\.$/, "")}. ${s.question ?? "Please confirm."}`, resolveWith: "classify (confirm or change)" });
    } else if (v.classification.source === "ai_suggestion" && s.confidence === "low" && !s.review) {
      out.push({ id: `low:${v.txn.id}`, kind: "low_confidence", txnIds: [v.txn.id], question: `I am not confident about ${describe(v, currency)}: I read it as ${TYPE_LABELS[s.type]} / ${catName(s.categoryId)} because ${s.reason.replace(/\.$/, "")}. Is that right?`, resolveWith: "classify" });
    } else if (v.classification.source === "ai_suggestion" && (s.review || s.by.startsWith("runtime-ai"))) {
      // An in-app runtime-AI proposal never becomes official by itself: the user accepts it (in bulk where appropriate)
      // or changes it. (The Claude Code reconciliation skill's interpreter suggestions keep their preview-approval review.)
      out.push({ id: `ai:${v.txn.id}`, kind: "ai_proposal", txnIds: [v.txn.id], question: `AI proposes ${TYPE_LABELS[s.type]}${s.categoryId ? ` / ${catName(s.categoryId)}` : ""} for ${describe(v, currency)}: ${s.reason.replace(/\.$/, "")}. Accept or change it.`, resolveWith: "classify (accept or change)" });
    }
  }

  // The same payment can appear in two overlapping documents with different wording (e.g. a CSV and a PDF).
  const imported = mv.transactions.filter((v) => v.txn.batchId && !v.excludedAsDuplicate);
  for (let i = 0; i < imported.length; i++) {
    for (let j = i + 1; j < imported.length; j++) {
      const a = imported[i].txn;
      const b = imported[j].txn;
      if (a.accountId !== b.accountId || a.batchId === b.batchId || a.amountMinor !== b.amountMinor || a.currency !== b.currency) continue;
      if (a.merchant === b.merchant) continue; // the engine's own duplicate check covers same-merchant pairs
      if (Math.abs(Date.parse(a.txnDate) - Date.parse(b.txnDate)) > 3 * day) continue;
      if (a.reference && b.reference && a.reference !== b.reference) continue;
      const later = a.importedAt <= b.importedAt ? b : a;
      if (engine.resolutions.duplicates[later.id]) continue;
      out.push({ id: `xdup:${later.id}`, kind: "cross_document_duplicate", txnIds: [a.id, b.id], question: `“${a.description}” (${a.fileName}) and “${b.description}” (${b.fileName}) have the same account, amount and date range. Are they the same payment (exclude one) or separate payments (keep both)?`, resolveWith: "duplicate (on the later one)" });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

export interface GateStatus {
  sources: { ok: boolean; problems: string[] };
  clarifications: { ok: boolean; unanswered: ClarificationItem[]; generated: GeneratedQuestion[] };
  ready: boolean;
}

const OK_STATUSES: ReadonlySet<InventoryItem["status"]> = new Set(["complete", "no_activity", "not_required"]);

/**
 * Whether the monthly housing question applies: the user configured housing
 * expenses, shares their home, or this month's records contain a housing
 * (Rent or Rent-subcategory) expense. A user with no housing costs is never
 * required to supply housing amounts.
 */
export function housingQuestionApplies(ws: Workspace, month: MonthKey, views: readonly TxnView[] = buildTxnViews(ws.engine)): boolean {
  if ((ws.housingExpenses?.length ?? 0) > 0 || ws.engine.profile.sharedHousing) return true;
  return views.some((v) => v.month === month && v.txn.amountMinor < 0 && !!v.classification.categoryId && (v.effectiveType === "personal_expense" || v.effectiveType === "shared_expense") && reportingCategory(ws, v.classification.categoryId) === "rent");
}

export function gateStatus(ws: Workspace, month: MonthKey, views?: readonly TxnView[]): GateStatus {
  const s = session(ws, month);
  const housingApplies = housingQuestionApplies(ws, month, views);
  const problems: string[] = [];
  const alias = (id: string) => ws.engine.accounts.find((a) => a.id === id)?.alias ?? id;
  for (const account of ws.engine.accounts.filter((a) => !a.archived)) {
    const item = s.inventory[account.id];
    if (!item) problems.push(`${account.alias}: not in the inventory.`);
    else if (!OK_STATUSES.has(item.status)) problems.push(`${alias(item.accountId)}: ${item.status}${item.note ? ` — ${item.note}` : ""}`);
  }
  if (!s.sourceGate) problems.push("The user has not yet confirmed that every financial source (including new accounts and supplementary transactions) has been supplied.");
  // Mandatory answers count only when given after the latest source confirmation.
  const stale = (c: ClarificationItem) => c.kind === "mandatory" && Boolean(c.answer) && (!s.sourceGate || (c.answeredAt ?? "") < s.sourceGate.confirmedAt);
  const unanswered = s.clarifications.filter((c) => (c.id !== "mandatory:housing" || housingApplies) && (!c.answer || stale(c))).map((c) => (stale(c) ? { ...c, question: `${c.question} (answered before the latest source confirmation — ask again)` } : c));
  const generated = generatedQuestions(ws, month, views);
  const clarOk = unanswered.length === 0 && generated.length === 0;
  return { sources: { ok: problems.length === 0, problems }, clarifications: { ok: clarOk, unanswered, generated }, ready: problems.length === 0 && clarOk };
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

export type DecisionLayer = "user_decision" | "user_historical_workbook" | "deterministic_rule" | "llm_interpretation_provisional" | "unresolved";

/** Decision layer of a ledger line. A shared-expense split is always the user's decision. */
export const layerOfEntry = (e: { decisionSource: string; sharedExpenseId: string | null }): DecisionLayer => (e.sharedExpenseId ? "user_decision" : layerOf(e.decisionSource));

export const layerOf = (source: string): DecisionLayer =>
  source === "correction" || source === "monthly_adjustment" || source === "user_rule"
    ? "user_decision"
    : source === "workbook"
      ? "user_historical_workbook"
      : source === "ai_suggestion"
        ? "llm_interpretation_provisional"
        : source === "pending"
          ? "unresolved"
          : "deterministic_rule";

export interface PreviewRow {
  txnId: string;
  date: string;
  account: string;
  description: string;
  type: TransactionType;
  typeLabel: string;
  categoryId: string | null;
  category: string | null;
  originalAmount: string;
  originalCurrency: string;
  baseAmountMinor: number | null;
  expenseMinor: number;
  incomeMinor: number;
  investmentMinor: number;
  otherReceivedMinor: number;
  otherSentMinor: number;
  rewardsMinor: number;
  /** Informational Other Entries amounts (the disposition is elsewhere, e.g. an expense paid to a person). */
  reportedSentMinor: number;
  reportedReceivedMinor: number;
  /** The user's exact personal amount when it replaced the original (housing or personal share). */
  personalShareMinor: number | null;
  adjustmentReason: string | null;
  /** How the date was established: document transaction date, confirmed posting date, or an assigned accounting date. */
  dateSource: "transaction" | "posting" | "assigned";
  decisionSource: string;
  layer: DecisionLayer;
  reason: string;
  provenance: string;
  note: string | null;
}

export interface PreviewCheck {
  check: string;
  expected: string;
  actual: string;
  ok: boolean;
  unit: "money" | "count" | "percent";
}

export interface Preview {
  month: MonthKey;
  profile: string;
  currency: string;
  generatedAt: string;
  hash: string;
  status: string;
  gates: GateStatus;
  coverage: { account: string; accountId: string; status: string; documents: string[]; period: string | null; note: string | null; userStatement: string | null }[];
  income: PreviewRow[];
  expensesByCategory: { categoryId: string; name: string; reportsUnder: string; totalMinor: number; rows: PreviewRow[] }[];
  categoryTotals: { categoryId: string; name: string; totalMinor: number; subcategories: { categoryId: string; name: string; totalMinor: number }[] }[];
  refunds: PreviewRow[];
  shared: { sharedExpenseId: string; description: string; date: string; paidBy: string; totalMinor: number; userShareMinor: number; participants: { name: string; shareMinor: number }[]; method: string }[];
  /** Expenses counted at the user's exact personal amount instead of the original (housing shares and personal shares). No receivable or payable is implied. */
  personalShares: { txnId: string; date: string; description: string; category: string | null; kind: "housing" | "personal"; originalMinor: number; personalMinor: number; reason: string }[];
  /** Entry counts by section (a transaction reported in Other Entries is also counted under its disposition). */
  counts: { expenseEntries: number; refundEntries: number; incomeEntries: number; otherEntriesReceived: number; otherEntriesSent: number; transfers: number; investments: number; rewards: number; exclusions: number; adjustments: number; transactions: number };
  otherReceived: PreviewRow[];
  otherSent: PreviewRow[];
  investments: { contributions: PreviewRow[]; withdrawals: PreviewRow[]; netMinor: number };
  rewards: PreviewRow[];
  neutral: PreviewRow[];
  exclusions: PreviewRow[];
  unresolved: PreviewRow[];
  /** Every amount or classification the user adjusted, and every derived adjustment, with its original value. */
  adjustments: { txnId: string; date: string; description: string; kind: string; detail: string }[];
  outsideMonth: { document: string; sourceRef: string; date: string; description: string; amount: string }[];
  totals: {
    incomeMinor: number;
    expensesMinor: number;
    netSavingsMinor: number;
    savingsRatePercent: number | null;
    investmentsMinor: number;
    otherReceivedMinor: number;
    otherSentMinor: number;
    rewardsMinor: number;
    transactionCount: number;
    /** Other Entries totals: money sent/received dispositions plus informational reports of transactions counted elsewhere. */
    otherEntriesSentMinor: number;
    otherEntriesReceivedMinor: number;
    reportedSentMinor: number;
    reportedReceivedMinor: number;
  };
  layers: Record<DecisionLayer, number>;
  validation: PreviewCheck[];
  readyForApproval: boolean;
  /** Draft revision of an approved month: the official version it would replace. */
  revision: { fromVersion: number; startedAt: string; reason: string; official: Preview["totals"] } | null;
}

const NEUTRAL: ReadonlySet<TransactionType> = new Set(["credit_card_repayment", "internal_transfer", "international_self_transfer", "cash_withdrawal"]);

/** Savings rate in basis points with exact integer rounding (half away from zero). */
export function savingsRateBasisPoints(netMinor: number, incomeMinor: number): number | null {
  if (incomeMinor <= 0) return null;
  const n = BigInt(netMinor) * 10000n;
  const d = BigInt(incomeMinor);
  const q = n / d;
  const r = n % d;
  const twice = (r < 0n ? -r : r) * 2n;
  return Number(twice >= d ? q + (n < 0n ? -1n : 1n) : q);
}

export function buildPreview(ws: Workspace, month: MonthKey, now: Date = new Date()): Preview {
  const engine = ws.engine;
  const cur = engine.profile.baseCurrency;
  const views = buildTxnViews(engine);
  const mv = buildMonthView(engine, month, views);
  const s = session(ws, month);
  const gates = gateStatus(ws, month, views);
  const accounts = new Map(engine.accounts.map((a) => [a.id, a.alias]));
  const catName = (id: string | null) => (id ? (engine.categories.find((c) => c.id === id)?.name ?? id) : null);

  const rowOf = (v: TxnView): PreviewRow => {
    const e = ledgerEntry(v);
    const t = v.txn;
    return {
      txnId: t.id,
      date: t.txnDate,
      account: accounts.get(t.accountId) ?? t.accountId,
      description: t.description,
      type: e.type,
      typeLabel: TYPE_LABELS[e.type],
      categoryId: e.categoryId,
      category: catName(e.categoryId),
      originalAmount: toDecimalString(money(t.amountMinor, t.currency)),
      originalCurrency: t.currency,
      baseAmountMinor: v.baseAmountMinor,
      expenseMinor: e.expenseMinor,
      incomeMinor: e.incomeMinor,
      investmentMinor: e.investmentMinor,
      otherReceivedMinor: e.otherReceivedMinor,
      otherSentMinor: e.otherSentMinor,
      rewardsMinor: e.rewardsMinor,
      reportedSentMinor: e.reportedSentMinor ?? 0,
      reportedReceivedMinor: e.reportedReceivedMinor ?? 0,
      personalShareMinor: e.personalShareMinor ?? null,
      adjustmentReason: e.adjustmentReason ?? null,
      dateSource: e.dateSource ?? "transaction",
      decisionSource: e.sharedExpenseId ? "shared_expense" : e.decisionSource,
      layer: layerOfEntry(e),
      reason: [
        e.sharedExpenseId ? `Shared expense you described: only your share counts.` : e.reason,
        v.housingShareMinor !== null ? "Personal housing share confirmed by you." : null,
        personalShareApplies(v) ? `${v.personalShare!.reason}: your personal amount ${dec(v.personalShare!.shareMinor, cur)} ${cur} counts (original ${dec(-(v.baseAmountMinor ?? 0), cur)} ${cur}).` : null,
        movementReportApplies(v) ? `Also listed in Other Entries as money ${v.movementReport} (counted once, under ${TYPE_LABELS[e.type]}).` : null,
        e.dateSource === "assigned" ? "Assigned accounting date (no verified transaction date)." : null,
        t.currency !== cur && v.baseAmountMinor !== null ? `${cur} amount confirmed by you.` : null,
      ]
        .filter(Boolean)
        .join(" "),
      provenance: t.origin === "manual" ? `Manual entry — ${t.sourceRef ?? "user"}` : `${t.fileName ?? "file"}, ${t.sourceRef ?? `row ${t.rowRef}`} (${t.extractionMethod ?? t.origin}, sha256 ${t.fileFingerprint?.slice(0, 12) ?? "?"})`,
      note: t.note,
    };
  };
  const rows = mv.transactions.map(rowOf);
  const byType = (pred: (r: PreviewRow) => boolean) => rows.filter(pred);

  const expenseRows = rows.filter((r) => r.expenseMinor !== 0 && r.type !== "merchant_refund");
  const refunds = rows.filter((r) => r.type === "merchant_refund");
  const catIds = [...new Set(rows.filter((r) => r.expenseMinor !== 0 && r.categoryId).map((r) => r.categoryId!))];
  const expensesByCategory = catIds
    .map((id) => {
      const list = rows.filter((r) => r.categoryId === id && r.expenseMinor !== 0);
      return { categoryId: id, name: catName(id)!, reportsUnder: catName(reportingCategory(ws, id))!, totalMinor: list.reduce((a, r) => a + r.expenseMinor, 0), rows: list };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  // Every active top-level category is listed (0.00 when unused), plus any category used this month.
  const activeTop = engine.categories.filter((c) => !c.archived && !ws.categoryMeta[c.id]?.parentId && !ws.categoryMeta[c.id]?.mergedInto).map((c) => c.id);
  const topIds = [...new Set([...activeTop, ...catIds.map((id) => reportingCategory(ws, id))])];
  const categoryTotals = topIds
    .map((top) => {
      const parts = expensesByCategory.filter((c) => reportingCategory(ws, c.categoryId) === top);
      return {
        categoryId: top,
        name: catName(top)!,
        totalMinor: parts.reduce((a, c) => a + c.totalMinor, 0),
        subcategories: parts.filter((c) => c.categoryId !== top).map((c) => ({ categoryId: c.categoryId, name: c.name, totalMinor: c.totalMinor })),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  void expenseRows;

  const monthShared = engine.sharedExpenses.filter((x) => x.date.startsWith(month));

  // Sections, and the guarantee that every transaction appears in at least one of them.
  const sections = {
    income: byType((r) => r.incomeMinor !== 0),
    expenses: rows.filter((r) => r.expenseMinor !== 0),
    // Counted at a personal amount of zero that the user confirmed (housing, personal or shared share): decided, not unresolved.
    zeroPersonal: rows.filter((r) => r.expenseMinor === 0 && r.categoryId !== null && (r.personalShareMinor === 0 || (r.type === "shared_expense" && r.decisionSource === "shared_expense"))),
    otherReceived: byType((r) => r.otherReceivedMinor !== 0 || r.reportedReceivedMinor !== 0),
    otherSent: byType((r) => r.otherSentMinor !== 0 || r.reportedSentMinor !== 0),
    investments: byType((r) => r.investmentMinor !== 0),
    rewards: byType((r) => r.rewardsMinor !== 0),
    neutral: byType((r) => NEUTRAL.has(r.type) && r.expenseMinor === 0),
    exclusions: byType((r) => r.type === "excluded" || r.type === "informational"),
  };
  const shown = new Set(Object.values(sections).flatMap((list) => list.map((r) => r.txnId)));
  const unresolved = rows.filter((r) => r.type === "pending" || !shown.has(r.txnId)).map((r) => (r.type === "pending" ? r : { ...r, reason: `Not counted yet (no confirmed amount or category). ${r.reason}` }));

  const adjustments: Preview["adjustments"] = [];
  for (const v of mv.transactions) {
    const t = v.txn;
    const add = (kind: string, detail: string) => adjustments.push({ txnId: t.id, date: t.txnDate, description: t.description, kind, detail });
    const orig = `${dec(Math.abs(t.amountMinor), t.currency)} ${t.currency}`;
    const corr = engine.corrections[t.id];
    if (v.housingShareMinor !== null) add("Housing personal amount", `${orig} → ${dec(v.housingShareMinor, cur)} ${cur} counted (confirmed by you this month)`);
    if (personalShareApplies(v)) add("Personal amount", `${orig} → ${dec(v.personalShare!.shareMinor, cur)} ${cur} counted — ${v.personalShare!.reason}. The original transaction is kept; no receivable or payable is created.`);
    if (movementReportApplies(v)) add("Also in Other Entries", `Listed as money ${v.movementReport} (${orig}); counted once in totals, under ${TYPE_LABELS[v.effectiveType]}${v.classification.categoryId ? ` / ${catName(v.classification.categoryId)}` : ""}`);
    if (t.dateSource === "assigned") add("Assigned accounting date", `${t.txnDate} assigned on your instruction because the actual payment date is unknown — not a verified transaction date`);
    if (t.currency !== cur && v.baseAmountMinor !== null) add("Base-currency amount", `${orig} → ${dec(Math.abs(v.baseAmountMinor), cur)} ${cur} (amount you confirmed; no rate assumed)`);
    if (v.sharedExpense) add("Shared split", `${dec(v.sharedExpense.totalMinor, cur)} total → your share ${dec(v.sharedExpense.userShareMinor, cur)} ${cur} (${v.sharedExpense.splitMethod})`);
    const dupe = engine.resolutions.duplicates[t.id];
    if (dupe) add("Possible duplicate", dupe === "keep" ? "kept as a separate payment (your decision)" : "excluded as a duplicate (your decision)");
    if (engine.resolutions.confirmedDates[t.id]) add("Posting date", `used as the transaction date ${t.txnDate} (your decision)`);
    if (t.extractionMethod === "user_authorised_consolidation") add("Consolidation", `${dec(Math.abs(t.amountMinor), cur)} ${cur} — ${t.sourceRef ?? ""}`);
    if (corr?.note?.startsWith("Consolidated into")) add("Consolidated", corr.note);
    if (corr?.note?.startsWith("Fee on") || v.classification.reason.startsWith("Fee on")) add("Fee follows purchase", corr?.note ?? v.classification.reason);
    else if (corr && corr.type !== "excluded" && !corr.note?.startsWith("Consolidated")) add("Your correction", `${TYPE_LABELS[corr.type]}${corr.categoryId ? ` / ${catName(corr.categoryId)}` : ""}${corr.note ? ` — ${corr.note}` : ""}`);
    else if (corr?.type === "excluded" && !corr.note?.startsWith("Consolidated")) add("Excluded by you", corr.note ?? "");
    if (v.classification.source === "monthly_adjustment" || v.classification.source === "user_rule") add(v.classification.source === "user_rule" ? "Your rule" : "Your monthly adjustment", v.classification.reason);
    if (t.origin === "manual" && t.extractionMethod !== "user_authorised_consolidation" && !v.sharedExpense) add("Manual entry", t.sourceRef ?? t.note ?? "");
  }
  const t = mv.draftTotals;
  const entries = mv.transactions.map(ledgerEntry);
  const independent = totalsFromEntries(entries, cur);
  const bp = savingsRateBasisPoints(t.netSavingsMinor, t.incomeMinor);
  const check = (name: string, expected: string | number, actual: string | number, unit: PreviewCheck["unit"] = "money"): PreviewCheck => ({ check: name, expected: String(expected), actual: String(actual), ok: String(expected) === String(actual), unit });
  const validation: PreviewCheck[] = [
    check("Category totals sum to total personal expenditure", t.expensesMinor, categoryTotals.reduce((a, c) => a + c.totalMinor, 0)),
    check("Itemised expense rows sum to total personal expenditure (independent recomputation)", t.expensesMinor, independent.expensesMinor),
    check("Itemised income rows sum to total income", t.incomeMinor, independent.incomeMinor),
    check("Itemised investment rows sum to net investments", t.investmentsMinor, independent.investmentsMinor),
    check("Net savings = income − personal expenditure", t.incomeMinor - t.expensesMinor, t.netSavingsMinor),
    check("Savings rate = net savings ÷ income (2 dp, exact rounding)", bp === null ? "n/a" : (bp / 100).toFixed(2), t.savingsRatePercent === null ? "n/a" : t.savingsRatePercent.toFixed(2), "percent"),
    check("Every transaction counts in at most one bucket", 0, entries.filter((e) => [e.expenseMinor, e.incomeMinor, e.investmentMinor, e.otherReceivedMinor || e.otherSentMinor, e.rewardsMinor].filter((x) => x !== 0).length > 1).length, "count"),
    check("Card repayments and own-account transfers add no income or spending", 0, entries.filter((e) => (e.type === "credit_card_repayment" || e.type === "internal_transfer" || e.type === "international_self_transfer") && (e.expenseMinor || e.incomeMinor || e.investmentMinor || e.otherReceivedMinor || e.otherSentMinor)).length, "count"),
    check("Shared expenses: your share + others' shares = total (never double-counted)", 0, monthShared.filter((x) => x.userShareMinor + x.participants.reduce((a, p) => a + p.shareMinor, 0) !== x.totalMinor).length, "count"),
    check("Shared expenses count only your share", monthShared.reduce((a, x) => a + x.userShareMinor, 0), entries.filter((e) => e.type === "shared_expense").reduce((a, e) => a + e.expenseMinor, 0)),
    check(
      "Reimbursements equal the receivables they settle (not income, not reducing expenses again)",
      engine.settlements.filter((x) => x.txnId && entries.some((e) => e.txnId === x.txnId && e.type === "reimbursement")).reduce((a, x) => a + x.amountMinor, 0),
      entries.filter((e) => e.type === "reimbursement").reduce((a, e) => a + e.otherReceivedMinor, 0),
    ),
    check("Other Entries – Sent = money sent + payments also reported as sent (informational; not in expenditure)", t.otherSentMinor + (t.reportedSentMinor ?? 0), (independent.otherSentMinor) + (independent.reportedSentMinor ?? 0)),
    check("Other Entries – Received = money received + receipts also reported as received", t.otherReceivedMinor + (t.reportedReceivedMinor ?? 0), independent.otherReceivedMinor + (independent.reportedReceivedMinor ?? 0)),
    check("Payments reported in Other Entries count at most once in expenditure", 0, entries.filter((e) => (e.reportedSentMinor || e.reportedReceivedMinor) && (e.otherSentMinor || e.otherReceivedMinor)).length, "count"),
    check("Personal amounts never exceed the original amount", 0, entries.filter((e) => e.personalShareMinor != null && e.personalShareMinor > Math.abs(e.baseAmountMinor)).length, "count"),
    check("Transaction IDs are unique", entries.length, new Set(entries.map((e) => e.txnId)).size, "count"),
    check("Every transaction appears in the itemised preview (counted, neutral, excluded or unresolved)", rows.length, new Set([...shown, ...unresolved.map((r) => r.txnId)]).size, "count"),
  ];
  const housing = s.clarifications.find((c) => c.id === "mandatory:housing");
  if (housing?.finalPersonalHousingMinor != null) {
    // Housing counted: the Rent category (with its subcategories) plus any payment linked to a confirmed housing amount.
    validation.push(check("Housing counted = the final personal housing amounts you confirmed", housing.finalPersonalHousingMinor, housingModel(ws, month, views).countedTotalMinor));
  }

  const layers: Record<DecisionLayer, number> = { user_decision: 0, user_historical_workbook: 0, deterministic_rule: 0, llm_interpretation_provisional: 0, unresolved: 0 };
  for (const r of rows) layers[r.layer]++;

  const coverage = Object.values(s.inventory).map((i) => ({
    account: accounts.get(i.accountId) ?? i.accountId,
    accountId: i.accountId,
    status: i.status,
    documents: i.documentIds.map((id) => {
      const d = ws.documents.find((x) => x.id === id);
      return d ? `${d.fileName}${d.sheet ? ` › ${d.sheet}` : ""} (${d.extractionMethod}, ${d.imported} imported, ${d.skippedDuplicate} duplicate)` : id;
    }),
    period: i.coverageStart ? `${i.coverageStart} – ${i.coverageEnd}` : null,
    note: i.note,
    userStatement: i.userStatement,
  }));
  const outsideMonth = ws.documents.filter((d) => d.month === month).flatMap((d) => d.outsideMonthRows.map((r) => ({ document: d.fileName, sourceRef: r.sourceRef, date: r.txnDate, description: r.description, amount: `${toDecimalString(money(r.amountMinor, r.currency))} ${r.currency}` })));

  const totals = {
    incomeMinor: t.incomeMinor,
    expensesMinor: t.expensesMinor,
    netSavingsMinor: t.netSavingsMinor,
    savingsRatePercent: t.savingsRatePercent,
    investmentsMinor: t.investmentsMinor,
    otherReceivedMinor: t.otherReceivedMinor,
    otherSentMinor: t.otherSentMinor,
    rewardsMinor: t.rewardsMinor,
    transactionCount: t.transactionCount,
    otherEntriesSentMinor: t.otherSentMinor + (t.reportedSentMinor ?? 0),
    otherEntriesReceivedMinor: t.otherReceivedMinor + (t.reportedReceivedMinor ?? 0),
    reportedSentMinor: t.reportedSentMinor ?? 0,
    reportedReceivedMinor: t.reportedReceivedMinor ?? 0,
  };
  const personalShares: Preview["personalShares"] = mv.transactions
    .filter((v) => (v.housingShareMinor !== null && v.contribution.categoryId !== null) || personalShareApplies(v))
    .map((v) => ({
      txnId: v.txn.id,
      date: v.txn.txnDate,
      description: v.txn.description,
      category: catName(v.classification.categoryId),
      kind: v.housingShareMinor !== null ? ("housing" as const) : ("personal" as const),
      originalMinor: -(v.baseAmountMinor ?? 0),
      personalMinor: v.housingShareMinor ?? v.personalShare!.shareMinor,
      reason: v.housingShareMinor !== null ? "Original bill replaced by your confirmed personal housing amount" : v.personalShare!.reason,
    }));
  const counts: Preview["counts"] = {
    expenseEntries: rows.filter((r) => r.expenseMinor !== 0 && r.type !== "merchant_refund").length,
    refundEntries: refunds.length,
    incomeEntries: sections.income.length,
    otherEntriesReceived: sections.otherReceived.length,
    otherEntriesSent: sections.otherSent.length,
    transfers: sections.neutral.length,
    investments: sections.investments.length,
    rewards: sections.rewards.length,
    exclusions: sections.exclusions.length,
    adjustments: adjustments.length,
    transactions: rows.length,
  };
  const hashBasis = {
    month,
    rows: rows.map((r) => [r.txnId, r.type, r.categoryId, r.baseAmountMinor, r.expenseMinor, r.incomeMinor, r.investmentMinor, r.otherReceivedMinor, r.otherSentMinor, r.rewardsMinor, r.decisionSource, r.reportedSentMinor, r.reportedReceivedMinor, r.personalShareMinor, r.dateSource, r.reason]),
    totals,
    coverage: coverage.map((c) => [c.accountId, c.status, c.documents.length, c.userStatement]),
    shared: monthShared.map((x) => [x.id, x.totalMinor, x.userShareMinor, x.participants]),
    clarifications: s.clarifications.map((c) => [c.id, c.answer]),
    sourceGate: s.sourceGate?.userStatement ?? null,
    // Manual entries can be edited (imported rows cannot): an edited date, description or comment is a different preview.
    ...(mv.transactions.some((v) => v.txn.origin === "manual") ? { manual: mv.transactions.filter((v) => v.txn.origin === "manual").map((v) => [v.txn.id, v.txn.txnDate, v.txn.description, v.txn.note]) } : {}),
  };
  const ready = mv.ready && gates.ready && validation.every((v) => v.ok) && unresolved.length === 0;
  const closure = engine.closures[month];
  const officialVersion = closure?.state === "reopened" ? closure.versions.at(-1)! : null;
  const revision = officialVersion
    ? {
        fromVersion: officialVersion.version,
        startedAt: closure.revision?.startedAt ?? closure.reopenedAt ?? "",
        reason: closure.revision?.reason ?? closure.reopenReason ?? "",
        official: (({ incomeMinor, expensesMinor, netSavingsMinor, savingsRatePercent, investmentsMinor, otherReceivedMinor, otherSentMinor, rewardsMinor, transactionCount, reportedSentMinor = 0, reportedReceivedMinor = 0 }) => ({ incomeMinor, expensesMinor, netSavingsMinor, savingsRatePercent, investmentsMinor, otherReceivedMinor, otherSentMinor, rewardsMinor, transactionCount, reportedSentMinor, reportedReceivedMinor, otherEntriesSentMinor: otherSentMinor + reportedSentMinor, otherEntriesReceivedMinor: otherReceivedMinor + reportedReceivedMinor }))(officialVersion.totals),
      }
    : null;
  return {
    month,
    profile: engine.profile.name,
    currency: cur,
    generatedAt: now.toISOString(),
    hash: fnv1a64(JSON.stringify(hashBasis)),
    status: mv.status,
    gates,
    coverage,
    income: sections.income,
    expensesByCategory,
    categoryTotals,
    refunds,
    shared: monthShared.map((x) => ({ sharedExpenseId: x.id, description: x.description, date: x.date, paidBy: x.paidBy, totalMinor: x.totalMinor, userShareMinor: x.userShareMinor, participants: x.participants, method: x.splitMethod })),
    personalShares,
    counts,
    otherReceived: sections.otherReceived,
    otherSent: sections.otherSent,
    investments: { contributions: byType((r) => r.investmentMinor > 0), withdrawals: byType((r) => r.investmentMinor < 0), netMinor: t.investmentsMinor },
    rewards: sections.rewards,
    neutral: sections.neutral,
    exclusions: sections.exclusions,
    unresolved,
    adjustments,
    outsideMonth,
    totals,
    layers,
    validation,
    readyForApproval: ready,
    revision,
  };
}

/** Record that a preview was presented to the user (its hash is what an approval must reference). */
export function recordPreview(ws: Workspace, preview: Preview): Workspace {
  const s = session(ws, preview.month);
  const version = (s.previews.at(-1)?.version ?? 0) + 1;
  return { ...ws, months: { ...ws.months, [preview.month]: { ...s, previews: [...s.previews, { version, hash: preview.hash, generatedAt: preview.generatedAt, readyForApproval: preview.readyForApproval }] } } };
}

// ---------------------------------------------------------------------------
// Markdown rendering (what the user reads)
// ---------------------------------------------------------------------------

export function renderPreviewMarkdown(p: Preview, version?: number): string {
  const c = p.currency;
  const m = (minor: number) => dec(minor, c);
  const lines: string[] = [];
  const table = (head: string[], body: (string | number)[][]) => {
    if (!body.length) return lines.push("_None._", "");
    lines.push(`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...body.map((r) => `| ${r.map((x) => String(x).replace(/\|/g, "\\|")).join(" | ")} |`), "");
  };
  const dateCell = (r: PreviewRow) => (r.dateSource === "assigned" ? `${r.date} (assigned accounting date)` : r.dateSource === "posting" ? `${r.date} (posting date)` : r.date);
  const txRows = (rows: PreviewRow[], value: (r: PreviewRow) => number) => rows.map((r) => [dateCell(r), r.description, r.account, r.category ?? "—", m(value(r)), r.typeLabel, r.layer.replace(/_/g, " "), r.txnId]);
  const movementRows = (rows: PreviewRow[], dir: "sent" | "received") =>
    rows.map((r) => {
      const disposition = dir === "sent" ? r.otherSentMinor : r.otherReceivedMinor;
      const reported = dir === "sent" ? r.reportedSentMinor : r.reportedReceivedMinor;
      const how = disposition !== 0 ? `${r.typeLabel} (Other Entries only)` : `Also counted as ${r.typeLabel}${r.category ? ` / ${r.category}` : ""} — ${m(r.expenseMinor || r.incomeMinor)} in totals`;
      return [dateCell(r), r.description, r.account, m(disposition !== 0 ? disposition : reported), how, r.layer.replace(/_/g, " "), r.txnId];
    });
  const movementHead = ["Date", "Description", "Account", `Amount (${c})`, "Disposition", "Decided by", "ID"];
  const head = ["Date", "Description", "Account", "Category", `Amount (${c})`, "Type", "Decided by", "ID"];

  lines.push(`# Preview — ${p.profile} — ${p.month}${version ? ` (preview v${version})` : ""}`, "");
  lines.push(`Status: **${p.readyForApproval ? "ready for your approval" : "not ready — see open items"}** · Preview hash \`${p.hash}\` · Generated ${p.generatedAt}`, "");
  lines.push("> Draft figures. Nothing is official until you explicitly approve this complete preview.", "");
  if (p.revision) {
    const o = p.revision.official;
    lines.push(`## Draft revision of approved version ${p.revision.fromVersion}`, "", `Reason: ${p.revision.reason}. **Version ${p.revision.fromVersion} remains the official record** in the ledger, dashboards, analytics and reports until you approve this revision. Cancelling the revision leaves it unchanged.`, "");
    table(["Measure", `Official v${p.revision.fromVersion}`, "This draft revision", "Change"], [
      ["Income", m(o.incomeMinor), m(p.totals.incomeMinor), m(p.totals.incomeMinor - o.incomeMinor)],
      ["Personal expenditure", m(o.expensesMinor), m(p.totals.expensesMinor), m(p.totals.expensesMinor - o.expensesMinor)],
      ["Net savings", m(o.netSavingsMinor), m(p.totals.netSavingsMinor), m(p.totals.netSavingsMinor - o.netSavingsMinor)],
      ["Investments", m(o.investmentsMinor), m(p.totals.investmentsMinor), m(p.totals.investmentsMinor - o.investmentsMinor)],
      ["Transactions", o.transactionCount, p.totals.transactionCount, p.totals.transactionCount - o.transactionCount],
    ]);
  }

  lines.push("## Totals", "");
  table(["Measure", `Amount (${c})`], [
    ["Total income", m(p.totals.incomeMinor)],
    ["Total personal expenditure", m(p.totals.expensesMinor)],
    ["Net savings (income − expenditure)", m(p.totals.netSavingsMinor)],
    ["Savings rate", p.totals.savingsRatePercent === null ? "— (no positive income)" : `${p.totals.savingsRatePercent.toFixed(2)}%`],
    ["Investments (net, tracked separately)", m(p.totals.investmentsMinor)],
    ["Other Entries – Received", `${m(p.totals.otherEntriesReceivedMinor)}${p.totals.reportedReceivedMinor ? ` (of which ${m(p.totals.reportedReceivedMinor)} also counted under income or refunds)` : ""}`],
    ["Other Entries – Sent", `${m(p.totals.otherEntriesSentMinor)}${p.totals.reportedSentMinor ? ` (of which ${m(p.totals.reportedSentMinor)} also counted as expenses — counted once in expenditure)` : ""}`],
    ["Rewards / cashback (separate)", m(p.totals.rewardsMinor)],
  ]);
  lines.push("## Category totals", "");
  table(["Category", `Total (${c})`, "Subcategories"], p.categoryTotals.map((x) => [x.name, m(x.totalMinor), x.subcategories.map((s) => `${s.name} ${m(s.totalMinor)}`).join("; ") || "—"]));

  lines.push("## Financial source coverage", "");
  table(["Account", "Status", "Period", "Documents", "Note"], p.coverage.map((x) => [x.account, x.status, x.period ?? "—", x.documents.join("; ") || "—", [x.note, x.userStatement ? `User: “${x.userStatement}”` : null].filter(Boolean).join(" ") || "—"]));

  lines.push("## Income", "");
  table(head, txRows(p.income, (r) => r.incomeMinor));
  lines.push("## Expenses by category", "");
  for (const cat of p.expensesByCategory) {
    lines.push(`### ${cat.name}${cat.reportsUnder !== cat.name ? ` (reports under ${cat.reportsUnder})` : ""} — ${m(cat.totalMinor)} ${c}`, "");
    table(head, txRows(cat.rows, (r) => r.expenseMinor));
  }
  lines.push("## Refunds (negative expenses in their original category)", "");
  table(head, txRows(p.refunds, (r) => r.expenseMinor));
  lines.push("## Shared-expense adjustments", "");
  table(["Date", "Description", "Paid by", `Total (${c})`, `Your share (${c})`, "Others", "Method"], p.shared.map((x) => [x.date, x.description, x.paidBy, m(x.totalMinor), m(x.userShareMinor), x.participants.map((pp) => `${pp.name} ${m(pp.shareMinor)}`).join("; "), x.method]));
  lines.push("## Personal-share adjustments (your exact personal amount counts; no money owed is created)", "");
  table(["Date", "Description", "Category", `Original (${c})`, `Counted (${c})`, `Not counted (${c})`, "Reason", "ID"], p.personalShares.map((x) => [x.date, x.description, x.category ?? "—", m(x.originalMinor), m(x.personalMinor), m(x.originalMinor - x.personalMinor), x.reason, x.txnId]));
  lines.push(`## Other Entries – Received (${m(p.totals.otherEntriesReceivedMinor)} ${c})`, "");
  table(movementHead, movementRows(p.otherReceived, "received"));
  lines.push(`## Other Entries – Sent (${m(p.totals.otherEntriesSentMinor)} ${c})`, "");
  table(movementHead, movementRows(p.otherSent, "sent"));
  lines.push(`## Investments (net ${m(p.investments.netMinor)} ${c})`, "");
  table(head, txRows([...p.investments.contributions, ...p.investments.withdrawals], (r) => r.investmentMinor));
  lines.push("## Rewards and cashback", "");
  table(head, txRows(p.rewards, (r) => r.rewardsMinor));
  lines.push("## Transfers and card repayments (not income or spending)", "");
  table(["Date", "Description", "Account", "Original amount", "Type", "Decided by", "ID"], p.neutral.map((r) => [dateCell(r), r.description, r.account, `${r.originalAmount} ${r.originalCurrency}`, r.typeLabel, r.layer.replace(/_/g, " "), r.txnId]));
  lines.push("## Adjustments (what changed from the documents, and who decided)", "");
  table(["Date", "Description", "Adjustment", "Detail", "ID"], p.adjustments.map((a) => [a.date, a.description, a.kind, a.detail, a.txnId]));
  lines.push("## Exclusions and reasons", "");
  table(["Date", "Description", "Account", "Original amount", "Reason", "ID"], p.exclusions.map((r) => [r.date, r.description, r.account, `${r.originalAmount} ${r.originalCurrency}`, r.reason, r.txnId]));
  if (p.unresolved.length) {
    lines.push("## Unresolved — not counted (blocks approval)", "");
    table(["Date", "Description", "Account", `Amount`, "Why", "ID"], p.unresolved.map((r) => [r.date, r.description, r.account, `${r.originalAmount} ${r.originalCurrency}`, r.reason, r.txnId]));
  }
  if (p.outsideMonth.length) {
    lines.push(`## Rows dated outside ${p.month} (not counted here)`, "");
    table(["Document", "Where", "Date", "Description", "Amount"], p.outsideMonth.map((r) => [r.document, r.sourceRef, r.date, r.description, r.amount]));
  }
  lines.push("## Entry counts", "");
  const k = p.counts;
  table(["Section", "Entries"], [
    ["Expense entries (excluding refunds)", k.expenseEntries],
    ["Refund entries", k.refundEntries],
    ["Income entries", k.incomeEntries],
    ["Other Entries – Received", k.otherEntriesReceived],
    ["Other Entries – Sent", k.otherEntriesSent],
    ["Transfers and card repayments", k.transfers],
    ["Investment entries", k.investments],
    ["Rewards entries", k.rewards],
    ["Exclusions", k.exclusions],
    ["Adjustments recorded", k.adjustments],
    ["Transactions in the month (each counted once in totals)", k.transactions],
  ]);
  lines.push("## How each line was decided", "");
  table(["Layer", "Transactions"], Object.entries(p.layers).map(([k, v]) => [k.replace(/_/g, " "), v]));
  lines.push("## Validation", "");
  const shown = (v: PreviewCheck, x: string) => (v.unit === "money" && /^-?\d+$/.test(x) ? m(Number(x)) : x);
  table(["Check", "Expected", "Actual", "Result"], p.validation.map((v) => [v.check, shown(v, v.expected), shown(v, v.actual), v.ok ? "PASS" : "FAIL"]));
  if (!p.gates.ready) {
    lines.push("## Open items before approval", "");
    for (const x of p.gates.sources.problems) lines.push(`- Source: ${x}`);
    for (const x of p.gates.clarifications.unanswered) lines.push(`- Question (${x.id}): ${x.question}`);
    for (const x of p.gates.clarifications.generated) lines.push(`- ${x.id}: ${x.question}`);
    lines.push("");
  }
  return lines.join("\n");
}
