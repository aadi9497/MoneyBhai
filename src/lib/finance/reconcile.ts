/**
 * Reconciliation: turns source transactions + the user's decisions into
 * accounting contributions, review issues, month status and totals.
 *
 * Everything here is a pure, deterministic function of ProfileState. The UI
 * never computes financial figures itself.
 */
import { monthKey } from "@/lib/dates";
import { percentageOf, money } from "@/lib/money";
import { classifyTransaction, type ClassificationContext } from "./classify";
import { obligations, outstandingTotals } from "./shared";
import type {
  ApprovalVersion,
  Classification,
  LedgerEntry,
  MonthKey,
  MonthQuestionId,
  MonthTotals,
  MovementReport,
  PersonalShare,
  ProfileState,
  SharedExpense,
  SourceTransaction,
  TransactionType,
} from "./types";

export interface Contribution {
  expenseMinor: number;
  categoryId: string | null;
  incomeMinor: number;
  investmentMinor: number;
  otherReceivedMinor: number;
  otherSentMinor: number;
  rewardsMinor: number;
  /** Informational Other Entries amounts (a reporting attribute, not a bucket): never part of expenditure, income or net savings. */
  reportedSentMinor?: number;
  reportedReceivedMinor?: number;
}

const ZERO: Contribution = {
  expenseMinor: 0,
  categoryId: null,
  incomeMinor: 0,
  investmentMinor: 0,
  otherReceivedMinor: 0,
  otherSentMinor: 0,
  rewardsMinor: 0,
  reportedSentMinor: 0,
  reportedReceivedMinor: 0,
};

export type IssueKind =
  | "classify"
  | "category"
  | "shared_details"
  | "shared_suggestion"
  | "housing_share"
  | "fx_rate"
  | "duplicate"
  | "date"
  | "coverage"
  | "question";

export interface ReviewIssue {
  id: string;
  kind: IssueKind;
  month: MonthKey;
  txnId: string | null;
  accountId: string | null;
  questionId: MonthQuestionId | null;
  title: string;
  /** Why the user's input is needed. */
  reason: string;
  /** Material issues block monthly approval. */
  blocking: boolean;
}

export interface TxnView {
  txn: SourceTransaction;
  month: MonthKey;
  classification: Classification;
  effectiveType: TransactionType;
  baseAmountMinor: number | null;
  contribution: Contribution;
  sharedExpense: SharedExpense | null;
  housingShareMinor: number | null;
  /** The user's exact personal amount for a non-housing expense (no counterparty, no receivable). */
  personalShare: PersonalShare | null;
  /** Reporting attribute: also listed in Other Entries as money sent/received. */
  movementReport: MovementReport | null;
  excludedAsDuplicate: boolean;
  locked: boolean;
}

export type MonthStatus = "not_started" | "review_required" | "ready_for_approval" | "approved" | "reopened";

export interface MonthView {
  month: MonthKey;
  status: MonthStatus;
  /** True when every material issue is resolved and the month can be approved. */
  ready: boolean;
  locked: boolean;
  transactions: TxnView[];
  issues: ReviewIssue[];
  draftTotals: MonthTotals;
  approved: ApprovalVersion | null;
  /** Approved snapshot when locked, otherwise the draft. */
  officialTotals: MonthTotals | null;
  /** The latest approved version, also while a draft revision is in progress — the authoritative record. */
  authoritative: ApprovalVersion | null;
}

export const MONTH_QUESTIONS: readonly { id: MonthQuestionId; text: string }[] = [
  { id: "shared", text: "Are there any shared expenses this month?" },
  { id: "missing", text: "Are there any missing or manually paid transactions?" },
  { id: "clarify", text: "Are there any refunds, transfers or reimbursements that need clarification?" },
  { id: "other", text: "Are there any other financial exceptions or corrections this month?" },
];

export const isLocked = (state: ProfileState, month: MonthKey) => state.closures[month]?.state === "approved";

/** Merchant → category learned from approved months (latest approval wins). */
export function learnedCategories(state: ProfileState): Map<string, string> {
  const learned = new Map<string, string>();
  const months = Object.keys(state.closures).sort();
  for (const month of months) {
    const latest = state.closures[month].versions.at(-1);
    for (const entry of latest?.entries ?? []) {
      if ((entry.type === "personal_expense" || entry.type === "shared_expense") && entry.categoryId) learned.set(entry.merchant, entry.categoryId);
    }
  }
  return learned;
}

export function classificationContext(state: ProfileState): ClassificationContext {
  return {
    profile: state.profile,
    accounts: state.accounts,
    corrections: state.corrections,
    monthlyAdjustments: state.monthlyAdjustments,
    rules: state.rules,
    learned: learnedCategories(state),
    suggestions: state.suggestions,
    activeCategoryIds: new Set(state.categories.filter((c) => !c.archived).map((c) => c.id)),
    transactions: state.transactions,
  };
}

const EXPENSE_TYPES: ReadonlySet<TransactionType> = new Set(["personal_expense", "merchant_refund", "loan_interest_fees"]);
const NO_FX_NEEDED: ReadonlySet<TransactionType> = new Set([
  "credit_card_repayment",
  "internal_transfer",
  "international_self_transfer",
  "excluded",
  "informational",
  "pending",
]);

/** Dispositions that may also be listed in Other Entries as money sent/received (a reporting attribute). */
const MOVEMENT_REPORTABLE: ReadonlySet<TransactionType> = new Set(["personal_expense", "shared_expense", "merchant_refund", "loan_interest_fees", "cash_withdrawal", "income"]);

/** Whether a recorded movement report applies to this view (right direction, a reportable disposition, not already other money). */
export function movementReportApplies(view: Pick<TxnView, "movementReport" | "effectiveType" | "baseAmountMinor" | "excludedAsDuplicate">): boolean {
  const { movementReport: report, baseAmountMinor: base } = view;
  if (!report || base === null || base === 0 || view.excludedAsDuplicate || !MOVEMENT_REPORTABLE.has(view.effectiveType)) return false;
  return report === "sent" ? base < 0 : base > 0;
}

/** Whether a recorded personal share applies (a personal expense paid out, not housing — housing uses its own share). */
export function personalShareApplies(view: Pick<TxnView, "personalShare" | "effectiveType" | "baseAmountMinor" | "housingShareMinor" | "excludedAsDuplicate">): boolean {
  return !!view.personalShare && view.effectiveType === "personal_expense" && view.housingShareMinor === null && view.baseAmountMinor !== null && view.baseAmountMinor < 0 && !view.excludedAsDuplicate;
}

function contributionFor(view: Omit<TxnView, "contribution">, state: ProfileState): Contribution {
  const base = dispositionFor(view, state);
  if (!movementReportApplies(view)) return base;
  const amount = Math.abs(view.baseAmountMinor!);
  return view.movementReport === "sent" ? { ...base, reportedSentMinor: amount } : { ...base, reportedReceivedMinor: amount };
}

function dispositionFor(view: Omit<TxnView, "contribution">, state: ProfileState): Contribution {
  const { effectiveType: type, baseAmountMinor: base, classification } = view;
  if (base === null || view.excludedAsDuplicate) return ZERO;
  const out = Math.max(-base, 0);
  const inn = Math.max(base, 0);
  switch (type) {
    case "personal_expense": {
      if (!classification.categoryId) return ZERO;
      const expense = view.housingShareMinor !== null ? view.housingShareMinor : personalShareApplies(view) ? view.personalShare!.shareMinor : -base;
      return { ...ZERO, expenseMinor: expense, categoryId: classification.categoryId };
    }
    case "shared_expense":
      return view.sharedExpense
        ? { ...ZERO, expenseMinor: view.sharedExpense.userShareMinor, categoryId: view.sharedExpense.categoryId }
        : ZERO;
    case "merchant_refund":
      return classification.categoryId ? { ...ZERO, expenseMinor: -base, categoryId: classification.categoryId } : ZERO;
    case "income":
      return { ...ZERO, incomeMinor: base };
    case "money_sent":
    case "money_received":
    case "reimbursement":
    case "loan_principal":
      return { ...ZERO, otherReceivedMinor: inn, otherSentMinor: out };
    case "cashback_reward":
      return { ...ZERO, rewardsMinor: base };
    case "investment":
      // From the investment account's own statement, money in is a contribution and money out a withdrawal;
      // from any other account, money out is a contribution and money in a withdrawal.
      return { ...ZERO, investmentMinor: state.accounts.find((a) => a.id === view.txn.accountId)?.kind === "investment" ? base : -base };
    case "loan_interest_fees":
      return { ...ZERO, expenseMinor: -base, categoryId: classification.categoryId ?? "miscellaneous" };
    case "cash_withdrawal":
      return state.profile.cashPolicy === "withdrawal_expense"
        ? { ...ZERO, expenseMinor: -base, categoryId: "miscellaneous" }
        : ZERO;
    default:
      return ZERO;
  }
}

/** Possible duplicates: same account, merchant and amount within 3 days, from different sources (or no references). */
function possibleDuplicateOf(txn: SourceTransaction, all: readonly SourceTransaction[]): SourceTransaction | null {
  const dayMs = 86_400_000;
  for (const other of all) {
    if (other.id === txn.id || other.accountId !== txn.accountId) continue;
    if (other.amountMinor !== txn.amountMinor || other.merchant !== txn.merchant || other.currency !== txn.currency) continue;
    if (txn.reference && other.reference && txn.reference !== other.reference) continue;
    if (txn.reference && other.reference && txn.reference === other.reference) return other;
    const gap = Math.abs(Date.parse(txn.txnDate) - Date.parse(other.txnDate)) / dayMs;
    if (gap > 3) continue;
    // Only flag the later-imported / later-positioned transaction of a pair.
    const order = (t: SourceTransaction) => `${t.importedAt}|${t.batchId ?? ""}|${String(t.rowRef ?? 0).padStart(6, "0")}|${t.id}`;
    if (order(other) < order(txn)) return other;
  }
  return null;
}

const FEE_POLICY = /^Bank or card fee/;

/**
 * Fees follow their underlying expense where identifiable: a fee classified by
 * the fee policy whose description names exactly one purchase on the same
 * account in the 3 days before it takes that purchase's category
 * ("FOREIGN TXN FEE HARBOURVIEW HOTEL" → the hotel's category). Otherwise the
 * fee stays Miscellaneous and the user can link it explicitly.
 */
function linkFeesToPurchases(state: ProfileState, classified: Map<string, Classification>) {
  const day = 86_400_000;
  const shared = new Map(state.sharedExpenses.filter((x) => x.txnId).map((x) => [x.txnId!, x.categoryId]));
  for (const fee of state.transactions) {
    const c = classified.get(fee.id);
    if (!c || c.source !== "profile_policy" || c.type !== "personal_expense" || !FEE_POLICY.test(c.reason)) continue;
    const text = fee.description.toUpperCase();
    const matches = state.transactions.filter((p) => {
      const pc = classified.get(p.id);
      if (p.id === fee.id || p.accountId !== fee.accountId || p.amountMinor >= 0 || !pc || FEE_POLICY.test(pc.reason)) return false;
      const gap = (Date.parse(fee.txnDate) - Date.parse(p.txnDate)) / day;
      return gap >= 0 && gap <= 3 && p.merchant.length >= 4 && text.includes(p.merchant);
    });
    if (matches.length !== 1) continue;
    const purchase = matches[0];
    const categoryId = shared.get(purchase.id) ?? classified.get(purchase.id)!.categoryId;
    if (!categoryId) continue;
    classified.set(fee.id, { ...c, categoryId, reason: `Fee on “${purchase.description}” (${purchase.txnDate}) — follows that purchase's category.` });
  }
}

export function buildTxnViews(state: ProfileState): TxnView[] {
  const ctx = classificationContext(state);
  const base = state.profile.baseCurrency;
  // Approved months are shown exactly as approved — later rule changes never alter them.
  const snapshot = new Map<string, LedgerEntry>();
  for (const closure of Object.values(state.closures)) {
    if (closure.state !== "approved") continue;
    for (const entry of closure.versions.at(-1)!.entries) snapshot.set(entry.txnId, entry);
  }
  const classified = new Map<string, Classification>();
  for (const txn of state.transactions) if (!snapshot.has(txn.id)) classified.set(txn.id, classifyTransaction(txn, ctx));
  linkFeesToPurchases(state, classified);
  return state.transactions.map((txn) => {
    const month = monthKey(txn.txnDate);
    const approved = snapshot.get(txn.id);
    if (approved) {
      return {
        txn,
        month,
        classification: { type: approved.type, categoryId: approved.categoryId, incomeSourceId: null, source: approved.decisionSource, ruleId: approved.ruleId, reason: approved.reason },
        effectiveType: approved.type,
        baseAmountMinor: approved.baseAmountMinor,
        contribution: {
          expenseMinor: approved.expenseMinor,
          categoryId: approved.expenseMinor !== 0 ? approved.categoryId : null,
          incomeMinor: approved.incomeMinor,
          investmentMinor: approved.investmentMinor,
          otherReceivedMinor: approved.otherReceivedMinor,
          otherSentMinor: approved.otherSentMinor,
          rewardsMinor: approved.rewardsMinor,
          reportedSentMinor: approved.reportedSentMinor ?? 0,
          reportedReceivedMinor: approved.reportedReceivedMinor ?? 0,
        },
        sharedExpense: state.sharedExpenses.find((s) => s.id === approved.sharedExpenseId) ?? null,
        housingShareMinor: state.resolutions.housingShares[txn.id] ?? null,
        personalShare: state.resolutions.personalShares?.[txn.id] ?? null,
        movementReport: approved.reportedSentMinor ? "sent" : approved.reportedReceivedMinor ? "received" : null,
        excludedAsDuplicate: state.resolutions.duplicates[txn.id] === "exclude",
        locked: true,
      };
    }
    const classification = classified.get(txn.id)!;
    const sharedExpense = state.sharedExpenses.find((s) => s.txnId === txn.id) ?? null;
    const effectiveType: TransactionType = sharedExpense ? "shared_expense" : classification.type;
    const fx = state.resolutions.fxBaseAmounts[txn.id];
    const baseAmountMinor = txn.currency === base ? txn.amountMinor : fx ? Math.sign(txn.amountMinor) * fx.baseAmountMinor : null;
    const housing = state.resolutions.housingShares[txn.id];
    const view: Omit<TxnView, "contribution"> = {
      txn,
      month,
      classification: sharedExpense ? { ...classification, categoryId: sharedExpense.categoryId } : classification,
      effectiveType,
      baseAmountMinor,
      sharedExpense,
      housingShareMinor: housing ?? null,
      personalShare: state.resolutions.personalShares?.[txn.id] ?? null,
      movementReport: state.resolutions.movementReports?.[txn.id] ?? null,
      excludedAsDuplicate: state.resolutions.duplicates[txn.id] === "exclude",
      locked: isLocked(state, month),
    };
    return { ...view, contribution: contributionFor(view, state) };
  });
}

function issuesForTxn(view: TxnView, state: ProfileState, all: readonly SourceTransaction[]): ReviewIssue[] {
  const { txn, month, classification, effectiveType } = view;
  const issues: ReviewIssue[] = [];
  const add = (kind: IssueKind, title: string, reason: string) =>
    issues.push({ id: `${kind}:${txn.id}`, kind, month, txnId: txn.id, accountId: txn.accountId, questionId: null, title, reason, blocking: true });
  const r = state.resolutions;

  if (!r.duplicates[txn.id]) {
    const dup = possibleDuplicateOf(txn, all);
    if (dup) {
      add("duplicate", "Possible duplicate", `Same account, merchant and amount as a transaction on ${dup.txnDate}${dup.fileName ? ` from ${dup.fileName}` : ""}. Keep both only if they are separate purchases.`);
    }
  }
  if (view.excludedAsDuplicate) return issues;

  if (txn.dateUncertain && !r.confirmedDates[txn.id]) {
    add("date", "Transaction date uncertain", "Only a posting date was available. Confirm the date or correct it.");
  }
  if (effectiveType === "pending") add("classify", "Needs classification", classification.reason);
  if (effectiveType === "shared_expense" && !view.sharedExpense) {
    add("shared_details", "Shared expense details needed", "Enter who shared this expense and your personal share.");
  }
  if ((EXPENSE_TYPES.has(effectiveType)) && !view.classification.categoryId) {
    add("category", "Choose a category", "Expenses need a category before the month can be approved.");
  }
  if (txn.currency !== state.profile.baseCurrency && !NO_FX_NEEDED.has(effectiveType) && view.baseAmountMinor === null) {
    add("fx_rate", `Confirm ${state.profile.baseCurrency} amount`, `This ${txn.currency} transaction has no ${state.profile.baseCurrency} settlement amount. Enter the amount you were charged — MoneyBhai never invents exchange rates.`);
  }
  if (view.personalShare && !personalShareApplies(view)) {
    add("classify", "Personal amount cannot apply", `You recorded a personal amount for this transaction, but it is now ${view.housingShareMinor !== null ? "a housing bill with its own housing share" : `classified as ${effectiveType.replace(/_/g, " ")}`}. Remove the personal amount or reclassify it as a personal expense.`);
  }
  if (view.movementReport && !movementReportApplies(view)) {
    add("classify", "Other Entries report cannot apply", `This transaction is marked to appear in Other Entries as money ${view.movementReport}, but its direction or classification (${effectiveType.replace(/_/g, " ")}) does not allow it. Remove the report or correct the classification.`);
  }
  const outflow = txn.amountMinor < 0;
  if (
    state.profile.sharedHousing &&
    effectiveType === "personal_expense" &&
    classification.categoryId === "rent" &&
    outflow &&
    view.housingShareMinor === null
  ) {
    add("housing_share", "Confirm your personal share", "You share your home. Enter your final personal share of this bill for this month — last month's split is never reused automatically.");
  }
  if (
    effectiveType === "personal_expense" &&
    outflow &&
    (classification.categoryId === "food" || classification.categoryId === "household") &&
    -txn.amountMinor >= state.profile.sharedExpenseSuggestionMinor &&
    !r.notShared[txn.id]
  ) {
    add("shared_suggestion", "Was this shared?", "This is larger than your usual purchases in this category. If others owe you part of it, split it; otherwise confirm it was yours alone.");
  }
  return issues;
}

function monthIssues(state: ProfileState, month: MonthKey, views: readonly TxnView[]): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const all = state.transactions;
  for (const view of views) issues.push(...issuesForTxn(view, state, all));

  for (const account of state.accounts) {
    if (account.archived || !account.requiresStatements) continue;
    const hasData = views.some((v) => v.txn.accountId === account.id);
    if (!hasData && !state.resolutions.coverage[`${month}|${account.id}`]) {
      issues.push({
        id: `coverage:${month}:${account.id}`,
        kind: "coverage",
        month,
        txnId: null,
        accountId: account.id,
        questionId: null,
        title: `No statement for ${account.alias}`,
        reason: "A missing statement is not proof of zero activity. Import the statement, or confirm there was no activity this month.",
        blocking: true,
      });
    }
  }

  const answers = state.resolutions.questions[month] ?? {};
  for (const q of MONTH_QUESTIONS) {
    if (!answers[q.id]) {
      issues.push({
        id: `question:${month}:${q.id}`,
        kind: "question",
        month,
        txnId: null,
        accountId: null,
        questionId: q.id,
        title: q.text,
        reason: "Month-end check required before approval.",
        blocking: true,
      });
    }
  }
  return issues;
}

export function totalsFor(entries: readonly { contribution: Contribution }[], currency: string, count: number): MonthTotals {
  const byCategory: Record<string, number> = {};
  let income = 0;
  let expenses = 0;
  let investments = 0;
  let received = 0;
  let sent = 0;
  let rewards = 0;
  let reportedSent = 0;
  let reportedReceived = 0;
  for (const { contribution: c } of entries) {
    if (c.categoryId) byCategory[c.categoryId] = (byCategory[c.categoryId] ?? 0) + c.expenseMinor;
    expenses += c.expenseMinor;
    income += c.incomeMinor;
    investments += c.investmentMinor;
    received += c.otherReceivedMinor;
    sent += c.otherSentMinor;
    rewards += c.rewardsMinor;
    reportedSent += c.reportedSentMinor ?? 0;
    reportedReceived += c.reportedReceivedMinor ?? 0;
  }
  const net = income - expenses;
  const rate = percentageOf(money(net, currency), money(income, currency));
  return {
    currency,
    incomeMinor: income,
    expensesMinor: expenses,
    expensesByCategory: byCategory,
    netSavingsMinor: net,
    savingsRatePercent: rate === null ? null : Math.round(rate * 100) / 100,
    investmentsMinor: investments,
    otherReceivedMinor: received,
    otherSentMinor: sent,
    rewardsMinor: rewards,
    transactionCount: count,
    reportedSentMinor: reportedSent,
    reportedReceivedMinor: reportedReceived,
    otherEntriesSentMinor: sent + reportedSent,
    otherEntriesReceivedMinor: received + reportedReceived,
  };
}

export function ledgerEntry(view: TxnView): LedgerEntry {
  const c = view.contribution;
  return {
    txnId: view.txn.id,
    date: view.txn.txnDate,
    month: view.month,
    accountId: view.txn.accountId,
    description: view.txn.description,
    merchant: view.txn.merchant,
    type: view.excludedAsDuplicate ? "excluded" : view.effectiveType,
    categoryId: c.categoryId ?? view.classification.categoryId,
    originalAmountMinor: view.txn.amountMinor,
    originalCurrency: view.txn.currency,
    baseAmountMinor: view.baseAmountMinor ?? 0,
    expenseMinor: c.expenseMinor,
    incomeMinor: c.incomeMinor,
    investmentMinor: c.investmentMinor,
    otherReceivedMinor: c.otherReceivedMinor,
    otherSentMinor: c.otherSentMinor,
    rewardsMinor: c.rewardsMinor,
    sharedExpenseId: view.sharedExpense?.id ?? null,
    ruleId: view.classification.ruleId,
    decisionSource: view.classification.source,
    reason: view.excludedAsDuplicate ? "Excluded as a duplicate by you." : view.classification.reason,
    note: view.txn.note,
    reportedSentMinor: c.reportedSentMinor ?? 0,
    reportedReceivedMinor: c.reportedReceivedMinor ?? 0,
    personalShareMinor: view.housingShareMinor !== null && c.categoryId !== null ? view.housingShareMinor : personalShareApplies(view) ? view.personalShare!.shareMinor : null,
    adjustmentReason:
      view.housingShareMinor !== null && c.categoryId !== null
        ? "Original bill replaced by your confirmed personal housing amount"
        : personalShareApplies(view)
          ? view.personalShare!.reason
          : null,
    dateSource: view.txn.dateSource ?? (view.txn.dateUncertain ? "posting" : "transaction"),
  };
}

/** Months that have transactions or approvals, newest first. */
export function knownMonths(state: ProfileState): MonthKey[] {
  const months = new Set<MonthKey>(Object.keys(state.closures));
  for (const t of state.transactions) months.add(monthKey(t.txnDate));
  return [...months].sort().reverse();
}

export function buildMonthView(state: ProfileState, month: MonthKey, allViews: readonly TxnView[] = buildTxnViews(state)): MonthView {
  const views = allViews.filter((v) => v.month === month).sort((a, b) => a.txn.txnDate.localeCompare(b.txn.txnDate) || a.txn.id.localeCompare(b.txn.id));
  const closure = state.closures[month];
  const locked = closure?.state === "approved";
  const issues = locked ? [] : monthIssues(state, month, views);
  const blocking = issues.filter((i) => i.blocking).length;
  const draftTotals = totalsFor(views, state.profile.baseCurrency, views.length);
  const approved = closure?.versions.at(-1) ?? null;

  let status: MonthStatus;
  if (locked) status = "approved";
  else if (closure?.state === "reopened") status = "reopened";
  else if (views.length === 0) status = "not_started";
  else status = blocking > 0 ? "review_required" : "ready_for_approval";

  return {
    month,
    status,
    ready: !locked && views.length > 0 && blocking === 0,
    locked,
    transactions: views,
    issues,
    draftTotals,
    approved,
    officialTotals: locked ? approved!.totals : null,
    authoritative: approved,
  };
}

export function profileObligations(state: ProfileState) {
  const list = obligations(state.sharedExpenses, state.settlements);
  return { list, ...outstandingTotals(list, state.profile.baseCurrency) };
}

/** Approved master ledger: every entry from the latest approval of every approved month. */
export function masterLedger(state: ProfileState): LedgerEntry[] {
  // A month with a draft revision in progress keeps its latest approved version as the official record.
  return Object.values(state.closures)
    .filter((c) => c.versions.length > 0)
    .flatMap((c) => c.versions.at(-1)!.entries)
    .sort((a, b) => a.date.localeCompare(b.date) || a.txnId.localeCompare(b.txnId));
}
