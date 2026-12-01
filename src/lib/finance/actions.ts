/**
 * State transitions for a financial profile. Every function is pure: it takes
 * the current ProfileState and returns a new one (or throws FinanceError with a
 * message suitable for the user). The UI and the tests use exactly these
 * functions, so the structured Review Centre and any future conversational
 * interface update the same records.
 */
import { monthKey } from "@/lib/dates";
import { SYSTEM_CATEGORY_IDS } from "./categories";
import { isCurrencyCode } from "@/lib/money";
import type { DraftRow } from "./csv";
import { fnv1a64, newId } from "./ids";
import { normaliseMerchant } from "./normalise";
import { buildMonthView, buildTxnViews, isLocked, ledgerEntry, MONTH_QUESTIONS } from "./reconcile";
import { computeSplit, obligations, YOU, type SplitInput } from "./shared";
import type {
  Account,
  Category,
  ColumnMapping,
  Correction,
  FinancialRule,
  ImportBatch,
  IncomeSource,
  MonthKey,
  MonthQuestionAnswer,
  MonthQuestionId,
  MonthScopedRecords,
  MovementReport,
  Profile,
  ProfileState,
  Settlement,
  SharedExpense,
  SourceTransaction,
} from "./types";

export class FinanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FinanceError";
  }
}

const nowIso = (now?: Date) => (now ?? new Date()).toISOString();

function audit(state: ProfileState, action: string, detail: string, now?: Date): ProfileState {
  const event = { id: newId("evt", now), at: nowIso(now), action, detail };
  return { ...state, audit: [...state.audit, event].slice(-500) };
}

function txnOrThrow(state: ProfileState, txnId: string): SourceTransaction {
  const txn = state.transactions.find((t) => t.id === txnId);
  if (!txn) throw new FinanceError("Transaction not found.");
  return txn;
}

function assertMonthOpen(state: ProfileState, month: MonthKey) {
  if (isLocked(state, month)) throw new FinanceError(`${month} is approved and closed. Reopen the month to change it.`);
}

const assertTxnOpen = (state: ProfileState, txn: SourceTransaction) => assertMonthOpen(state, monthKey(txn.txnDate));

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

/** Content-derived ID: identical rows get an occurrence suffix, so genuine identical purchases stay distinct. */
export function transactionId(accountId: string, row: Pick<DraftRow, "txnDate" | "postingDate" | "amountMinor" | "currency" | "merchant" | "reference">, occurrence: number): string {
  const key = [accountId, row.txnDate, row.postingDate ?? "", row.amountMinor, row.currency, row.merchant, row.reference ?? ""].join("|");
  return `t_${fnv1a64(`${key}#${occurrence}`)}`;
}

export interface ImportInput {
  accountId: string;
  fileName: string;
  fileFingerprint: string;
  rows: DraftRow[];
  balanceCheck: ImportBatch["balanceCheck"];
  mapping?: ColumnMapping;
  /** Defaults to "csv". */
  origin?: "csv" | "xlsx" | "pdf" | "text";
  now?: Date;
}

export interface ImportOutcome {
  state: ProfileState;
  batch: ImportBatch | null;
  alreadyImported: boolean;
  imported: number;
  skippedDuplicate: number;
  skippedLockedMonth: number;
  lockedMonths: MonthKey[];
}

export function importStatement(state: ProfileState, input: ImportInput): ImportOutcome {
  const account = state.accounts.find((a) => a.id === input.accountId);
  if (!account) throw new FinanceError("Choose an account for this statement.");
  if (input.rows.length === 0) throw new FinanceError("No valid rows to import.");

  const previous = state.batches.find((b) => b.accountId === input.accountId && b.fileFingerprint === input.fileFingerprint);
  if (previous) {
    return { state, batch: null, alreadyImported: true, imported: 0, skippedDuplicate: input.rows.length, skippedLockedMonth: 0, lockedMonths: [] };
  }

  const existing = new Set(state.transactions.map((t) => t.id));
  const occurrences = new Map<string, number>();
  const batchId = newId("batch", input.now);
  const importedAt = nowIso(input.now);
  const added: SourceTransaction[] = [];
  let skippedDuplicate = 0;
  let skippedLockedMonth = 0;
  const lockedMonths = new Set<MonthKey>();
  const housingShares: Record<string, number> = {};

  for (const row of input.rows) {
    const baseKey = transactionId(input.accountId, row, 0);
    const occurrence = occurrences.get(baseKey) ?? 0;
    occurrences.set(baseKey, occurrence + 1);
    const id = transactionId(input.accountId, row, occurrence);
    if (existing.has(id)) {
      skippedDuplicate++;
      continue;
    }
    const month = monthKey(row.txnDate);
    if (isLocked(state, month)) {
      skippedLockedMonth++;
      lockedMonths.add(month);
      continue;
    }
    existing.add(id);
    added.push({
      id,
      accountId: input.accountId,
      batchId,
      origin: input.origin ?? "csv",
      fileFingerprint: input.fileFingerprint,
      fileName: input.fileName,
      rowRef: row.rowRef,
      txnDate: row.txnDate,
      postingDate: row.postingDate,
      ...(row.valueDate ? { valueDate: row.valueDate } : {}),
      dateUncertain: row.dateUncertain,
      description: row.description,
      merchant: row.merchant,
      amountMinor: row.amountMinor,
      currency: row.currency,
      reference: row.reference,
      importedAt,
      note: null,
      ...(row.hint ? { hint: row.hint } : {}),
      ...(row.dateSource === "posting" ? { dateSource: "posting" as const } : {}),
      ...(row.bankType ? { bankType: row.bankType } : {}),
      ...(row.bankCategory ? { bankCategory: row.bankCategory } : {}),
      ...(row.memo ? { memo: row.memo } : {}),
      ...(row.sourceRef ? { sourceRef: row.sourceRef } : {}),
      ...(row.extractionMethod ? { extractionMethod: row.extractionMethod } : {}),
    });
    if (row.personalShareMinor != null) housingShares[id] = row.personalShareMinor;
  }

  const dates = input.rows.map((r) => r.txnDate).sort();
  const batch: ImportBatch = {
    id: batchId,
    accountId: input.accountId,
    fileName: input.fileName,
    fileFingerprint: input.fileFingerprint,
    importedAt,
    rowsRead: input.rows.length,
    rowsImported: added.length,
    rowsSkippedDuplicate: skippedDuplicate,
    rowsSkippedLockedMonth: skippedLockedMonth,
    periodStart: dates[0] ?? null,
    periodEnd: dates.at(-1) ?? null,
    balanceCheck: input.balanceCheck,
  };

  let next: ProfileState = {
    ...state,
    transactions: [...state.transactions, ...added],
    batches: [...state.batches, batch],
    mappings: input.mapping ? { ...state.mappings, [input.accountId]: input.mapping } : state.mappings,
    resolutions: Object.keys(housingShares).length ? { ...state.resolutions, housingShares: { ...state.resolutions.housingShares, ...housingShares } } : state.resolutions,
  };
  next = audit(next, "import", `${input.fileName}: ${added.length} imported, ${skippedDuplicate} duplicates skipped, ${skippedLockedMonth} in closed months skipped.`, input.now);
  return { state: next, batch, alreadyImported: false, imported: added.length, skippedDuplicate, skippedLockedMonth, lockedMonths: [...lockedMonths] };
}

export interface WorkbookImportOutcome {
  state: ProfileState;
  imported: number;
  skippedDuplicate: number;
  skippedLockedMonth: number;
  lockedMonths: MonthKey[];
  alreadyImportedSheets: string[];
  months: MonthKey[];
}

/**
 * Import the rows of a historical workbook. Each sheet × account becomes an
 * import batch with its own provenance (file fingerprint + sheet + row), and
 * goes through the same duplicate and closed-month protection as statements.
 */
export function importHistoricalWorkbook(
  state: ProfileState,
  input: { fileName: string; fileFingerprint: string; rows: readonly (DraftRow & { sheet: string; accountId: string })[]; now?: Date },
): WorkbookImportOutcome {
  if (input.rows.length === 0) throw new FinanceError("No valid rows to import.");
  const groups = new Map<string, { sheet: string; accountId: string; rows: DraftRow[] }>();
  for (const row of input.rows) {
    const key = `${row.sheet}\u0000${row.accountId}`;
    if (!groups.has(key)) groups.set(key, { sheet: row.sheet, accountId: row.accountId, rows: [] });
    groups.get(key)!.rows.push(row);
  }
  let next = state;
  const result: Omit<WorkbookImportOutcome, "state" | "months"> = { imported: 0, skippedDuplicate: 0, skippedLockedMonth: 0, lockedMonths: [], alreadyImportedSheets: [] };
  for (const group of groups.values()) {
    const outcome = importStatement(next, {
      accountId: group.accountId,
      fileName: `${input.fileName} › ${group.sheet}`,
      fileFingerprint: `${input.fileFingerprint}#${group.sheet}`,
      rows: group.rows,
      balanceCheck: "not_available",
      origin: "xlsx",
      now: input.now,
    });
    next = outcome.state;
    result.imported += outcome.imported;
    result.skippedDuplicate += outcome.skippedDuplicate;
    result.skippedLockedMonth += outcome.skippedLockedMonth;
    result.lockedMonths = [...new Set([...result.lockedMonths, ...outcome.lockedMonths])].sort();
    if (outcome.alreadyImported && !result.alreadyImportedSheets.includes(group.sheet)) result.alreadyImportedSheets.push(group.sheet);
  }
  const months = [...new Set(input.rows.map((r) => monthKey(r.txnDate)))].filter((m) => !isLocked(state, m)).sort();
  return { state: next, ...result, months };
}

export interface ManualTransactionInput {
  accountId: string;
  date: string;
  description: string;
  amountMinor: number;
  currency: string;
  note?: string | null;
  /** "assigned": the date is an accounting date the user assigned because the actual payment date is unknown. */
  dateSource?: "transaction" | "assigned";
  now?: Date;
}

export function addManualTransaction(state: ProfileState, input: ManualTransactionInput): ProfileState {
  if (!state.accounts.some((a) => a.id === input.accountId)) throw new FinanceError("Choose an account.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new FinanceError("Enter a valid date.");
  if (!input.description.trim()) throw new FinanceError("Enter a description.");
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor === 0) throw new FinanceError("Enter a non-zero amount.");
  if (!isCurrencyCode(input.currency)) throw new FinanceError("Choose a valid currency.");
  assertMonthOpen(state, monthKey(input.date));
  const txn: SourceTransaction = {
    id: newId("m", input.now),
    accountId: input.accountId,
    batchId: null,
    origin: "manual",
    fileFingerprint: null,
    fileName: null,
    rowRef: null,
    txnDate: input.date,
    postingDate: null,
    dateUncertain: false,
    description: input.description.trim(),
    merchant: normaliseMerchant(input.description),
    amountMinor: input.amountMinor,
    currency: input.currency,
    reference: null,
    importedAt: nowIso(input.now),
    note: input.note?.trim() || null,
    ...(input.dateSource === "assigned" ? { dateSource: "assigned" as const } : {}),
  };
  return audit({ ...state, transactions: [...state.transactions, txn] }, "manual_entry", `${txn.description} on ${txn.txnDate}${input.dateSource === "assigned" ? " (assigned accounting date)" : ""}`, input.now);
}

export function deleteManualTransaction(state: ProfileState, txnId: string): ProfileState {
  const txn = txnOrThrow(state, txnId);
  if (txn.origin !== "manual") throw new FinanceError("Only manual entries can be deleted. Exclude imported transactions instead.");
  assertTxnOpen(state, txn);
  if (state.sharedExpenses.some((s) => s.txnId === txnId) || state.settlements.some((s) => s.txnId === txnId)) {
    throw new FinanceError("Remove the linked shared expense or settlement first.");
  }
  return audit({ ...state, transactions: state.transactions.filter((t) => t.id !== txnId) }, "manual_delete", txn.description);
}

// ---------------------------------------------------------------------------
// Corrections and rules
// ---------------------------------------------------------------------------

export type CorrectionScope = "this" | "month" | "permanent";

export function correctTransaction(state: ProfileState, txnId: string, correction: Correction, scope: CorrectionScope, now?: Date): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  validateCorrection(state, correction);
  if (state.sharedExpenses.some((s) => s.txnId === txnId) && correction.type !== "shared_expense") {
    throw new FinanceError("This transaction has a shared-expense split. Remove the split first.");
  }

  if (scope === "this") {
    return audit({ ...state, corrections: { ...state.corrections, [txnId]: correction } }, "correction", `${txn.description}: ${correction.type}`, now);
  }
  const month = monthKey(txn.txnDate);
  if (scope === "month") {
    const adjustments = state.monthlyAdjustments.filter((a) => !(a.month === month && a.merchant === txn.merchant));
    const adjustment = { id: newId("adj", now), month, merchant: txn.merchant, correction };
    return audit({ ...state, monthlyAdjustments: [...adjustments, adjustment] }, "monthly_adjustment", `${txn.merchant} in ${month}: ${correction.type}`, now);
  }
  const rule: FinancialRule = {
    id: newId("rule", now),
    name: `${txn.merchant} → ${correction.type.replace(/_/g, " ")}`,
    conditions: { merchantEquals: txn.merchant, direction: txn.amountMinor > 0 ? "money_in" : "money_out" },
    action: correction,
    priority: 100,
    version: 1,
    effectiveFrom: month,
    active: true,
    reason: `Created from a correction to “${txn.description}” on ${txn.txnDate}.`,
    createdAt: nowIso(now),
    updatedAt: nowIso(now),
  };
  return audit({ ...state, rules: [...state.rules, rule] }, "rule_created", rule.name, now);
}

function validateCorrection(state: ProfileState, c: Correction) {
  const needsCategory = c.type === "personal_expense" || c.type === "merchant_refund";
  if (needsCategory && !c.categoryId) throw new FinanceError("Choose a category.");
  if (c.categoryId && !state.categories.some((cat) => cat.id === c.categoryId && !cat.archived)) throw new FinanceError("Unknown category.");
  if (c.type === "income" && !c.incomeSourceId) throw new FinanceError("Choose the income source.");
  if (c.incomeSourceId && !state.profile.incomeSources.some((s) => s.id === c.incomeSourceId)) throw new FinanceError("Unknown income source.");
}

export function clearCorrection(state: ProfileState, txnId: string): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  const corrections = { ...state.corrections };
  delete corrections[txnId];
  return audit({ ...state, corrections }, "correction_cleared", txn.description);
}

export function updateRule(state: ProfileState, ruleId: string, patch: Partial<Pick<FinancialRule, "name" | "active" | "priority" | "action">>, now?: Date): ProfileState {
  const rule = state.rules.find((r) => r.id === ruleId);
  if (!rule) throw new FinanceError("Rule not found.");
  if (patch.action) validateCorrection(state, patch.action);
  const updated = { ...rule, ...patch, version: rule.version + 1, updatedAt: nowIso(now) };
  return audit({ ...state, rules: state.rules.map((r) => (r.id === ruleId ? updated : r)) }, "rule_updated", `${updated.name} v${updated.version}`, now);
}

/** Deleting a rule never changes approved months — their snapshots keep the rule ID and reason. */
export function deleteRule(state: ProfileState, ruleId: string): ProfileState {
  const rule = state.rules.find((r) => r.id === ruleId);
  if (!rule) throw new FinanceError("Rule not found.");
  return audit({ ...state, rules: state.rules.filter((r) => r.id !== ruleId) }, "rule_deleted", rule.name);
}

// ---------------------------------------------------------------------------
// Review resolutions
// ---------------------------------------------------------------------------

function withResolutions(state: ProfileState, patch: Partial<ProfileState["resolutions"]>): ProfileState {
  return { ...state, resolutions: { ...state.resolutions, ...patch } };
}

export function setHousingShare(state: ProfileState, txnId: string, shareMinor: number): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  if (!Number.isSafeInteger(shareMinor) || shareMinor < 0) throw new FinanceError("Enter your personal share (zero or more).");
  if (txn.currency !== state.profile.baseCurrency) throw new FinanceError("Confirm the base-currency amount first.");
  if (shareMinor > Math.abs(txn.amountMinor)) throw new FinanceError("Your share cannot be more than the bill.");
  return audit(withResolutions(state, { housingShares: { ...state.resolutions.housingShares, [txnId]: shareMinor } }), "housing_share", `${txn.description}: ${shareMinor}`);
}

/** Remove a recorded personal housing amount: the bill counts in full again (and is asked about again if it is housing). */
export function clearHousingShare(state: ProfileState, txnId: string): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  if (!(txnId in state.resolutions.housingShares)) throw new FinanceError("This transaction has no personal housing amount to remove.");
  const housingShares = { ...state.resolutions.housingShares };
  delete housingShares[txnId];
  return audit(withResolutions(state, { housingShares }), "housing_share_removed", txn.description);
}

export type UndoableResolution = "duplicate" | "confirmed_date" | "not_shared" | "fx_amount";

/** Undo one review decision on an open month's transaction (the question it answered is asked again). */
export function clearResolution(state: ProfileState, txnId: string, resolution: UndoableResolution): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  const key = ({ duplicate: "duplicates", confirmed_date: "confirmedDates", not_shared: "notShared", fx_amount: "fxBaseAmounts" } as const)[resolution];
  const current = state.resolutions[key] as Record<string, unknown>;
  if (!(txnId in current)) throw new FinanceError("There is no such decision to undo for this transaction.");
  const next = { ...current };
  delete next[txnId];
  return audit(withResolutions(state, { [key]: next }), `${resolution}_undone`, txn.description);
}

export interface ManualTransactionPatch {
  date?: string;
  description?: string;
  amountMinor?: number;
  note?: string | null;
}

/**
 * Edit a manual entry in an open month. Its ID stays the same, so every decision attached to it is kept;
 * a change that would make an attached decision invalid (a housing or personal amount above the new amount,
 * a split, a different month) is refused with the reason.
 */
export function updateManualTransaction(state: ProfileState, txnId: string, patch: ManualTransactionPatch, now?: Date): ProfileState {
  const txn = txnOrThrow(state, txnId);
  if (txn.origin !== "manual") throw new FinanceError("Only manual entries can be edited. Imported transactions keep their source evidence; correct their classification or amount counted instead.");
  assertTxnOpen(state, txn);
  const date = patch.date ?? txn.txnDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new FinanceError("Enter a valid date.");
  if (monthKey(date) !== monthKey(txn.txnDate)) throw new FinanceError("A manual entry can only move within its month. Delete it and add it to the other month instead.");
  const description = (patch.description ?? txn.description).trim();
  if (!description) throw new FinanceError("Enter a description.");
  const amountMinor = patch.amountMinor ?? txn.amountMinor;
  if (!Number.isSafeInteger(amountMinor) || amountMinor === 0) throw new FinanceError("Enter a non-zero amount.");
  if (Math.sign(amountMinor) !== Math.sign(txn.amountMinor)) throw new FinanceError("The direction (money in or out) cannot change; delete the entry and add a new one.");
  if (state.sharedExpenses.some((s) => s.txnId === txnId) && amountMinor !== txn.amountMinor) throw new FinanceError("This entry has a shared-expense split; remove the split before changing the amount.");
  const housing = state.resolutions.housingShares[txnId];
  if (housing !== undefined && housing > Math.abs(amountMinor)) throw new FinanceError("Your personal housing amount for this entry is more than the new amount; change the housing amount first.");
  const personal = state.resolutions.personalShares?.[txnId];
  if (personal && personal.shareMinor > Math.abs(amountMinor)) throw new FinanceError("Your personal amount for this entry is more than the new amount; change it first.");
  const updated: SourceTransaction = { ...txn, txnDate: date, description, merchant: normaliseMerchant(description), amountMinor, note: patch.note === undefined ? txn.note : patch.note?.trim() || null };
  return audit({ ...state, transactions: state.transactions.map((t) => (t.id === txnId ? updated : t)) }, "manual_edit", `${txn.description} → ${description}, ${amountMinor} on ${date}`, now);
}

/**
 * The user's exact personal amount for one expense (not housing — housing bills
 * use setHousingShare). Only this amount counts as expenditure; the original
 * transaction and amount stay untouched. No counterparty, receivable, payable
 * or settlement is created or needed.
 */
export function setPersonalShare(state: ProfileState, txnId: string, shareMinor: number, reason: string): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  if (!Number.isSafeInteger(shareMinor) || shareMinor < 0) throw new FinanceError("Enter your personal amount (zero or more).");
  if (txn.amountMinor >= 0) throw new FinanceError("A personal amount applies only to money paid out.");
  const fx = state.resolutions.fxBaseAmounts[txnId];
  const paidMinor = txn.currency === state.profile.baseCurrency ? -txn.amountMinor : fx?.baseAmountMinor;
  if (paidMinor === undefined) throw new FinanceError("Confirm the base-currency amount first.");
  if (shareMinor > paidMinor) throw new FinanceError("Your personal amount cannot be more than the amount paid.");
  if (state.sharedExpenses.some((s) => s.txnId === txnId)) throw new FinanceError("This transaction has a shared-expense split; remove it before recording a personal amount.");
  if (state.resolutions.housingShares[txnId] !== undefined) throw new FinanceError("This is a housing bill with a housing share; change the housing share instead.");
  if (!reason.trim()) throw new FinanceError("Give the reason for the adjustment.");
  const personalShares = { ...(state.resolutions.personalShares ?? {}), [txnId]: { shareMinor, reason: reason.trim() } };
  return audit(withResolutions(state, { personalShares }), "personal_share", `${txn.description}: ${shareMinor} (${reason.trim()})`);
}

export function clearPersonalShare(state: ProfileState, txnId: string): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  const personalShares = { ...(state.resolutions.personalShares ?? {}) };
  if (!(txnId in personalShares)) throw new FinanceError("This transaction has no personal amount to remove.");
  delete personalShares[txnId];
  return audit(withResolutions(state, { personalShares }), "personal_share_removed", txn.description);
}

/**
 * Reporting attribute: list the transaction in Other Entries as money sent or
 * received as well as under its disposition (e.g. a payment to a person that is
 * a personal expense). It never changes expenditure, income or any total that
 * feeds net savings. `null` removes it.
 */
export function setMovementReport(state: ProfileState, txnId: string, report: MovementReport | null): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  if (report === "sent" && txn.amountMinor >= 0) throw new FinanceError("Only money paid out can be reported as money sent.");
  if (report === "received" && txn.amountMinor <= 0) throw new FinanceError("Only money coming in can be reported as money received.");
  const movementReports = { ...(state.resolutions.movementReports ?? {}) };
  if (report) movementReports[txnId] = report;
  else delete movementReports[txnId];
  return audit(withResolutions(state, { movementReports }), "movement_report", `${txn.description}: ${report ?? "removed"}`);
}

export function setFxBaseAmount(state: ProfileState, txnId: string, baseAmountMinor: number, note: string): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  if (!Number.isSafeInteger(baseAmountMinor) || baseAmountMinor <= 0) throw new FinanceError("Enter the positive amount charged in your base currency.");
  return audit(
    withResolutions(state, { fxBaseAmounts: { ...state.resolutions.fxBaseAmounts, [txnId]: { baseAmountMinor, note: note.trim() || "Confirmed by user" } } }),
    "fx_confirmed",
    `${txn.description}: ${baseAmountMinor} ${state.profile.baseCurrency}`,
  );
}

export function resolveDuplicate(state: ProfileState, txnId: string, decision: "keep" | "exclude"): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  return audit(withResolutions(state, { duplicates: { ...state.resolutions.duplicates, [txnId]: decision } }), "duplicate_" + decision, txn.description);
}

export function confirmDate(state: ProfileState, txnId: string): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  return audit(withResolutions(state, { confirmedDates: { ...state.resolutions.confirmedDates, [txnId]: true } }), "date_confirmed", txn.description);
}

export function markNotShared(state: ProfileState, txnId: string): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  return audit(withResolutions(state, { notShared: { ...state.resolutions.notShared, [txnId]: true } }), "not_shared", txn.description);
}

export function confirmNoActivity(state: ProfileState, month: MonthKey, accountId: string): ProfileState {
  assertMonthOpen(state, month);
  return audit(withResolutions(state, { coverage: { ...state.resolutions.coverage, [`${month}|${accountId}`]: "no_activity" } }), "coverage_no_activity", `${accountId} ${month}`);
}

export function answerMonthQuestion(state: ProfileState, month: MonthKey, questionId: MonthQuestionId, answer: MonthQuestionAnswer): ProfileState {
  assertMonthOpen(state, month);
  const current = state.resolutions.questions[month] ?? {};
  return audit(
    withResolutions(state, { questions: { ...state.resolutions.questions, [month]: { ...current, [questionId]: answer } } }),
    "month_question",
    `${month} ${questionId}: ${answer.answer}`,
  );
}

// ---------------------------------------------------------------------------
// Shared expenses and settlements
// ---------------------------------------------------------------------------

export interface SharedExpenseInput {
  txnId: string | null;
  date: string;
  description: string;
  categoryId: string;
  paidBy: string;
  split: SplitInput;
  now?: Date;
}

export function createSharedExpense(state: ProfileState, input: SharedExpenseInput): ProfileState {
  assertMonthOpen(state, monthKey(input.date));
  if (!state.categories.some((c) => c.id === input.categoryId)) throw new FinanceError("Choose a category.");
  if (input.split.currency !== state.profile.baseCurrency) throw new FinanceError(`Shared expenses are recorded in ${state.profile.baseCurrency}.`);
  if (input.txnId) {
    const txn = txnOrThrow(state, input.txnId);
    if (state.sharedExpenses.some((s) => s.txnId === input.txnId)) throw new FinanceError("This transaction is already split.");
    if (txn.amountMinor >= 0) throw new FinanceError("Only money you paid out can be split.");
    const view = buildTxnViews(state).find((v) => v.txn.id === txn.id)!;
    if (view.baseAmountMinor === null) throw new FinanceError("Confirm the base-currency amount first.");
    if (input.split.totalMinor !== -view.baseAmountMinor) throw new FinanceError("The split total must equal the transaction amount.");
    if (input.paidBy !== YOU) throw new FinanceError("You paid this transaction, so the payer is you.");
  } else if (input.paidBy === YOU) {
    throw new FinanceError("Link the transaction you paid, or choose who paid.");
  }
  const split = computeSplit(input.split);
  if (input.paidBy !== YOU && !split.participants.some((p) => p.name === input.paidBy)) {
    throw new FinanceError("The payer must be one of the participants.");
  }
  const expense: SharedExpense = {
    id: newId("shared", input.now),
    txnId: input.txnId,
    date: input.date,
    description: input.description.trim() || "Shared expense",
    categoryId: input.categoryId,
    currency: input.split.currency,
    totalMinor: input.split.totalMinor,
    paidBy: input.paidBy,
    splitMethod: input.split.method,
    userShareMinor: split.userShareMinor,
    participants: split.participants,
    createdAt: nowIso(input.now),
  };
  let next: ProfileState = { ...state, sharedExpenses: [...state.sharedExpenses, expense] };
  if (input.paidBy !== YOU) {
    // Someone else paid: record the user's personal expense as a manual entry so it is counted once.
    next = {
      ...next,
      transactions: [
        ...next.transactions,
        {
          id: `m_${expense.id}`,
          accountId: state.accounts.find((a) => !a.archived)?.id ?? state.accounts[0].id,
          batchId: null,
          origin: "manual",
          fileFingerprint: null,
          fileName: null,
          rowRef: null,
          txnDate: input.date,
          postingDate: null,
          dateUncertain: false,
          description: `${expense.description} (paid by ${input.paidBy})`,
          merchant: normaliseMerchant(expense.description),
          amountMinor: -expense.totalMinor,
          currency: expense.currency,
          reference: null,
          importedAt: nowIso(input.now),
          note: "Paid by someone else — your share is a payable, not money that left your account.",
        },
      ],
      sharedExpenses: next.sharedExpenses.map((s) => (s.id === expense.id ? { ...s, txnId: `m_${expense.id}` } : s)),
    };
    // The manual entry never moves money in base totals except via the shared split (user share only).
  }
  return audit(next, "shared_expense", `${expense.description}: your share ${expense.userShareMinor} of ${expense.totalMinor}`, input.now);
}

export function deleteSharedExpense(state: ProfileState, sharedExpenseId: string): ProfileState {
  const expense = state.sharedExpenses.find((s) => s.id === sharedExpenseId);
  if (!expense) throw new FinanceError("Shared expense not found.");
  assertMonthOpen(state, monthKey(expense.date));
  if (state.settlements.some((s) => s.sharedExpenseId === sharedExpenseId)) throw new FinanceError("Remove its settlements first.");
  const manualId = expense.paidBy !== YOU ? expense.txnId : null;
  return audit(
    {
      ...state,
      sharedExpenses: state.sharedExpenses.filter((s) => s.id !== sharedExpenseId),
      transactions: manualId ? state.transactions.filter((t) => t.id !== manualId) : state.transactions,
    },
    "shared_expense_deleted",
    expense.description,
  );
}

export interface SettlementInput {
  sharedExpenseId: string;
  participant: string;
  kind: Settlement["kind"];
  amountMinor: number;
  date: string;
  txnId?: string | null;
  note?: string | null;
  now?: Date;
}

/** Settlements may be recorded after a month is closed — they change balances, never approved expenses. */
export function recordSettlement(state: ProfileState, input: SettlementInput): ProfileState {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new FinanceError("Enter a positive amount.");
  const obligation = obligations(state.sharedExpenses, state.settlements).find(
    (o) => o.sharedExpenseId === input.sharedExpenseId && o.participant === input.participant,
  );
  if (!obligation) throw new FinanceError("No matching amount owed.");
  if (input.kind === "collected" && obligation.direction !== "receivable") throw new FinanceError("This person does not owe you for this expense.");
  if (input.kind === "paid" && obligation.direction !== "payable") throw new FinanceError("You do not owe this person for this expense.");
  if (input.amountMinor > obligation.outstandingMinor) {
    throw new FinanceError("That is more than the outstanding amount. Record the outstanding amount and classify any extra separately.");
  }
  const settlement: Settlement = {
    id: newId("settle", input.now),
    sharedExpenseId: input.sharedExpenseId,
    participant: input.participant,
    kind: input.kind,
    amountMinor: input.amountMinor,
    date: input.date,
    txnId: input.txnId ?? null,
    note: input.note?.trim() || null,
  };
  return audit({ ...state, settlements: [...state.settlements, settlement] }, `settlement_${input.kind}`, `${input.participant}: ${input.amountMinor}`, input.now);
}

/**
 * Classify an incoming bank transaction as a reimbursement and apply it to
 * outstanding receivables. The allocations must add up to the transaction
 * exactly — it never counts as income or reduces expenses again.
 */
export function applyReimbursement(
  state: ProfileState,
  txnId: string,
  allocations: { sharedExpenseId: string; participant: string; amountMinor: number }[],
  now?: Date,
): ProfileState {
  const txn = txnOrThrow(state, txnId);
  assertTxnOpen(state, txn);
  if (txn.amountMinor <= 0) throw new FinanceError("Only money received can be a reimbursement.");
  if (txn.currency !== state.profile.baseCurrency) throw new FinanceError("Confirm the base-currency amount first.");
  const total = allocations.reduce((a, x) => a + x.amountMinor, 0);
  if (total !== txn.amountMinor) throw new FinanceError("Allocate the full amount received to what people owed you.");
  let next = correctTransaction(state, txnId, { type: "reimbursement", categoryId: null, incomeSourceId: null, note: null }, "this", now);
  for (const allocation of allocations) {
    next = recordSettlement(next, { ...allocation, kind: "collected", date: txn.txnDate, txnId, now });
  }
  return next;
}

export function deleteSettlement(state: ProfileState, settlementId: string): ProfileState {
  const settlement = state.settlements.find((s) => s.id === settlementId);
  if (!settlement) throw new FinanceError("Settlement not found.");
  return audit({ ...state, settlements: state.settlements.filter((s) => s.id !== settlementId) }, "settlement_deleted", settlement.participant);
}

// ---------------------------------------------------------------------------
// Monthly approval
// ---------------------------------------------------------------------------

export function approveMonth(state: ProfileState, month: MonthKey, note: string | null = null, now?: Date): ProfileState {
  const view = buildMonthView(state, month);
  if (view.locked) throw new FinanceError(`${month} is already approved.`);
  if (!view.ready) {
    const count = view.issues.filter((i) => i.blocking).length;
    throw new FinanceError(view.transactions.length === 0 ? "There are no transactions to approve." : `Resolve ${count} review item${count === 1 ? "" : "s"} before approving.`);
  }
  const previous = state.closures[month];
  const version = (previous?.versions.at(-1)?.version ?? 0) + 1;
  const closure = {
    ...(previous ?? {}),
    month,
    state: "approved" as const,
    versions: [
      ...(previous?.versions ?? []),
      { version, approvedAt: nowIso(now), totals: view.draftTotals, entries: view.transactions.map(ledgerEntry), note },
    ],
    reopenedAt: null,
    reopenReason: null,
    // Approving the draft revision makes it the new official version.
    revision: null,
  };
  return audit({ ...state, closures: { ...state.closures, [month]: closure } }, "month_approved", `${month} v${version}`, now);
}

/**
 * Explicit user confirmation after a historical workbook import: the workbook is
 * the complete record for these months (statement coverage) and the month-end
 * checks were already settled when the workbook was kept. Never applied automatically.
 */
export function confirmHistoricalMonths(state: ProfileState, months: readonly MonthKey[], now?: Date): ProfileState {
  if (months.length === 0) throw new FinanceError("Choose at least one month.");
  const coverage = { ...state.resolutions.coverage };
  const questions = { ...state.resolutions.questions };
  const note = "Confirmed by you during historical workbook import.";
  for (const month of months) {
    assertMonthOpen(state, month);
    for (const account of state.accounts) {
      if (!account.archived && account.requiresStatements && !coverage[`${month}|${account.id}`]) coverage[`${month}|${account.id}`] = "historical_workbook";
    }
    questions[month] = { ...Object.fromEntries(MONTH_QUESTIONS.map((q) => [q.id, { answer: "no" as const, note }])), ...questions[month] };
  }
  return audit(withResolutions(state, { coverage, questions }), "historical_months_confirmed", months.join(", "), now);
}

/** Snapshot of one month's working records (see MonthScopedRecords). */
export function captureMonthRecords(state: ProfileState, month: MonthKey): MonthScopedRecords {
  const txns = state.transactions.filter((t) => monthKey(t.txnDate) === month);
  const ids = new Set(txns.map((t) => t.id));
  const pick = <T,>(record: Record<string, T> | undefined) => Object.fromEntries(Object.entries(record ?? {}).filter(([id]) => ids.has(id)));
  const r = state.resolutions;
  return structuredClone({
    transactions: txns,
    corrections: pick(state.corrections),
    suggestions: pick(state.suggestions),
    monthlyAdjustments: state.monthlyAdjustments.filter((a) => a.month === month),
    housingShares: pick(r.housingShares),
    fxBaseAmounts: pick(r.fxBaseAmounts),
    duplicates: pick(r.duplicates),
    confirmedDates: pick(r.confirmedDates),
    notShared: pick(r.notShared),
    coverage: Object.fromEntries(Object.entries(r.coverage).filter(([k]) => k.startsWith(`${month}|`))),
    questions: r.questions[month] ?? null,
    sharedExpenses: state.sharedExpenses.filter((x) => monthKey(x.date) === month),
    settlements: state.settlements.filter((x) => monthKey(x.date) === month),
    ...(r.personalShares ? { personalShares: pick(r.personalShares) } : {}),
    ...(r.movementReports ? { movementReports: pick(r.movementReports) } : {}),
  });
}

/** Replace one month's working records with a snapshot. Other months are untouched. */
function restoreMonthRecords(state: ProfileState, month: MonthKey, base: MonthScopedRecords, revisionStartedAt: string): ProfileState {
  const inMonth = (date: string) => monthKey(date) === month;
  const currentIds = new Set(state.transactions.filter((t) => inMonth(t.txnDate)).map((t) => t.id));
  const drop = <T,>(record: Record<string, T> | undefined) => Object.fromEntries(Object.entries(record ?? {}).filter(([id]) => !currentIds.has(id)));
  const r = state.resolutions;
  const questions = { ...r.questions };
  if (base.questions) questions[month] = base.questions;
  else delete questions[month];
  const keptBatchIds = new Set([...state.transactions.filter((t) => !inMonth(t.txnDate)), ...base.transactions].map((t) => t.batchId));
  const restored: ProfileState = {
    ...state,
    transactions: [...state.transactions.filter((t) => !inMonth(t.txnDate)), ...base.transactions],
    // Import batches whose only rows were added during the cancelled revision are removed, so the files can be imported again.
    batches: state.batches.filter((b) => keptBatchIds.has(b.id) || b.importedAt < revisionStartedAt),
    corrections: { ...drop(state.corrections), ...base.corrections },
    suggestions: { ...drop(state.suggestions), ...base.suggestions },
    monthlyAdjustments: [...state.monthlyAdjustments.filter((a) => a.month !== month), ...base.monthlyAdjustments],
    resolutions: {
      housingShares: { ...drop(r.housingShares), ...base.housingShares },
      fxBaseAmounts: { ...drop(r.fxBaseAmounts), ...base.fxBaseAmounts },
      duplicates: { ...drop(r.duplicates), ...base.duplicates },
      confirmedDates: { ...drop(r.confirmedDates), ...base.confirmedDates },
      notShared: { ...drop(r.notShared), ...base.notShared },
      coverage: { ...Object.fromEntries(Object.entries(r.coverage).filter(([k]) => !k.startsWith(`${month}|`))), ...base.coverage },
      questions,
      // Optional maps are only present when this profile has used them, so a cancelled revision restores the state exactly.
      ...(r.personalShares || base.personalShares ? { personalShares: { ...drop(r.personalShares), ...(base.personalShares ?? {}) } } : {}),
      ...(r.movementReports || base.movementReports ? { movementReports: { ...drop(r.movementReports), ...(base.movementReports ?? {}) } } : {}),
    },
    sharedExpenses: [...state.sharedExpenses.filter((x) => !inMonth(x.date)), ...base.sharedExpenses],
    settlements: [...state.settlements.filter((x) => !inMonth(x.date)), ...base.settlements],
  };
  return structuredClone(restored);
}

/**
 * Start an editable draft revision of an approved month. The latest approved
 * version stays official (master ledger, dashboards, analytics, reports) until
 * the revision is approved; cancelling it restores the month's records.
 */
export function reopenMonth(state: ProfileState, month: MonthKey, reason: string, now?: Date): ProfileState {
  const closure = state.closures[month];
  if (!closure || closure.state !== "approved") throw new FinanceError(`${month} is not approved.`);
  if (!reason.trim()) throw new FinanceError("Give a reason for reopening.");
  const revision = { startedAt: nowIso(now), reason: reason.trim(), fromVersion: closure.versions.at(-1)!.version, base: captureMonthRecords(state, month) };
  return audit(
    { ...state, closures: { ...state.closures, [month]: { ...closure, state: "reopened", reopenedAt: revision.startedAt, reopenReason: revision.reason, revision } } },
    "month_reopened",
    `${month}: ${reason.trim()} (draft revision of v${revision.fromVersion}; v${revision.fromVersion} stays official)`,
    now,
  );
}

/** Discard a draft revision: the month's records return to how they were when it was reopened, and the approved version stays official. */
export function cancelRevision(state: ProfileState, month: MonthKey, cancelReason: string, now?: Date): ProfileState {
  const closure = state.closures[month];
  if (!closure || closure.state !== "reopened") throw new FinanceError(`${month} has no draft revision to cancel.`);
  if (!closure.revision) throw new FinanceError(`${month} was reopened before revisions were recorded; its draft cannot be restored automatically. Approve or edit it instead.`);
  const rev = closure.revision;
  const restored = restoreMonthRecords(state, month, rev.base, rev.startedAt);
  const next: ProfileState = {
    ...restored,
    closures: {
      ...restored.closures,
      [month]: {
        ...closure,
        state: "approved",
        reopenedAt: null,
        reopenReason: null,
        revision: null,
        cancelledRevisions: [...(closure.cancelledRevisions ?? []), { startedAt: rev.startedAt, cancelledAt: nowIso(now), reason: rev.reason, fromVersion: rev.fromVersion, cancelReason: cancelReason.trim() || "Cancelled" }],
      },
    },
  };
  return audit(next, "revision_cancelled", `${month}: draft revision discarded; v${rev.fromVersion} remains official`, now);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function updateProfile(state: ProfileState, patch: Partial<Omit<Profile, "id" | "isDemo" | "baseCurrency">>): ProfileState {
  return audit({ ...state, profile: { ...state.profile, ...patch } }, "profile_updated", Object.keys(patch).join(", "));
}

export function upsertAccount(state: ProfileState, account: Account): ProfileState {
  if (!account.alias.trim()) throw new FinanceError("Give the account a name.");
  if (!isCurrencyCode(account.currency)) throw new FinanceError("Choose a valid currency.");
  if (account.last4 !== null && !/^\d{4}$/.test(account.last4)) throw new FinanceError("Last four digits must be exactly four numbers — never enter a full account or card number.");
  const exists = state.accounts.some((a) => a.id === account.id);
  const accounts = exists ? state.accounts.map((a) => (a.id === account.id ? account : a)) : [...state.accounts, account];
  return audit({ ...state, accounts }, exists ? "account_updated" : "account_added", account.alias);
}

export function upsertCategory(state: ProfileState, category: Category): ProfileState {
  if (!category.name.trim()) throw new FinanceError("Give the category a name.");
  const existing = state.categories.find((c) => c.id === category.id);
  if (existing && SYSTEM_CATEGORY_IDS.has(existing.id) && category.archived) throw new FinanceError(`${existing.name} is used by the accounting policies (housing or fallback category): it can be renamed but not archived.`);
  if (state.categories.some((c) => c.id !== category.id && c.name.toLowerCase() === category.name.trim().toLowerCase())) {
    throw new FinanceError("A category with that name already exists.");
  }
  const clean = { ...category, name: category.name.trim(), foundation: existing?.foundation ?? false };
  const categories = existing ? state.categories.map((c) => (c.id === category.id ? clean : c)) : [...state.categories, clean];
  return audit({ ...state, categories }, existing ? "category_updated" : "category_added", clean.name);
}

export function upsertIncomeSource(state: ProfileState, source: IncomeSource): ProfileState {
  if (!source.name.trim()) throw new FinanceError("Name the income source.");
  const keywords = source.keywords.map((k) => k.trim().toUpperCase()).filter(Boolean);
  const clean = { ...source, name: source.name.trim(), keywords };
  const exists = state.profile.incomeSources.some((s) => s.id === source.id);
  const incomeSources = exists ? state.profile.incomeSources.map((s) => (s.id === source.id ? clean : s)) : [...state.profile.incomeSources, clean];
  return audit({ ...state, profile: { ...state.profile, incomeSources } }, "income_source", clean.name);
}
