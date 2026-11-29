/**
 * Historical workbooks.
 *
 *  - MoneyBhai format (a workbook this skill produced): the Master Data sheet
 *    carries type codes, category IDs, contributions and transaction IDs, so
 *    previously approved months are restored EXACTLY as approved snapshots,
 *    then checked against the workbook's own Overview figures.
 *  - Any other format: the existing historical-workbook mapping
 *    (src/lib/finance/workbook.ts) is used after the user confirms the
 *    column and label mapping. Rows the mapping cannot read are refused.
 *
 * The original file is never modified: the skill writes a NEW consolidated
 * workbook. Months already approved in the workspace are never overwritten.
 */
import { confirmHistoricalMonths, importHistoricalWorkbook } from "@/lib/finance/actions";
import { totalsFromEntries } from "@/lib/finance/analytics";
import { normaliseMerchant } from "@/lib/finance/normalise";
import { buildMonthView, isLocked } from "@/lib/finance/reconcile";
import { applyHistoricalMapping, cellText, type CellValue, type HistoricalMapping, type LabelMaps, type SheetGrid, type SheetRows } from "@/lib/finance/workbook";
import type { DecisionSource, LedgerEntry, MonthKey, SourceTransaction, TransactionType } from "@/lib/finance/types";
import { minorUnitExponent } from "@/lib/money";
import { TRANSACTION_TYPES } from "./schemas";
import type { Workspace } from "./types";
import { DATE_BASIS_LABELS, MASTER_DATA_COLUMNS, OPTIONAL_MASTER_DATA_COLUMNS, monthSheetName, toMinorExact } from "./workbook";
import { SkillError, ensureMonth, recordDecision } from "./workspace";

export function isMoneyBhaiWorkbook(sheets: readonly SheetGrid[]): boolean {
  const md = sheets.find((s) => s.name === "Master Data");
  if (!md || !sheets.some((s) => s.name === "Overview")) return false;
  const header = (md.rows[0] ?? []).map((c) => cellText(c));
  return ["Type code", "Category ID", "Expense", "Income", "Transaction ID", "Account ID"].every((h) => header.includes(h));
}

export interface RestoreOutcome {
  ws: Workspace;
  restoredMonths: MonthKey[];
  skippedMonths: { month: MonthKey; reason: string }[];
  createdCategories: string[];
}

export function restoreMoneyBhaiWorkbook(ws0: Workspace, input: { fileName: string; fingerprint: string; sheets: readonly SheetGrid[]; userStatement: string; accountMap?: Record<string, string>; now?: Date }): RestoreOutcome {
  const now = input.now ?? new Date();
  if (!input.userStatement.trim()) throw new SkillError("Quote the user's confirmation to import this workbook.");
  if (!isMoneyBhaiWorkbook(input.sheets)) throw new SkillError("This is not a MoneyBhai consolidated workbook. Use the generic historical import with a confirmed mapping.");
  let ws = ws0;
  const engine0 = ws.engine;
  const cur = engine0.profile.baseCurrency;
  const exp = minorUnitExponent(cur);
  const md = input.sheets.find((s) => s.name === "Master Data")!;
  const header = md.rows[0].map((c) => cellText(c));
  const at = (row: CellValue[], name: string) => {
    const label = name === "Amount" ? header.find((h) => h.startsWith("Amount (")) : name;
    const i = label ? header.indexOf(label) : -1;
    return i >= 0 ? (row[i] ?? null) : null;
  };
  const amountHeader = header.find((h) => h.startsWith("Amount ("));
  if (amountHeader && amountHeader !== `Amount (${cur})`) throw new SkillError(`The workbook is in ${amountHeader.slice(8, 11)}, but this profile's base currency is ${cur}. Currencies are never converted.`);
  for (const col of MASTER_DATA_COLUMNS) if (!header.includes(col) && col !== "Amount" && !OPTIONAL_MASTER_DATA_COLUMNS.has(col)) throw new SkillError(`Master Data is missing column “${col}”; the workbook cannot be restored safely.`);

  const num = (v: CellValue, currency = cur, e = exp) => (typeof v === "number" ? toMinorExact(v, currency, e) : 0);
  const accountMap = input.accountMap ?? {};
  const missingAccounts = new Set<string>();
  const created: string[] = [];
  let categories = engine0.categories;
  const byMonth = new Map<MonthKey, { entry: LedgerEntry; txn: SourceTransaction; version: number }[]>();

  md.rows.slice(1).forEach((row, i) => {
    const txnId = cellText(at(row, "Transaction ID"));
    if (!txnId) return; // totals row
    const date = cellText(at(row, "Date"));
    const month = cellText(at(row, "Month")) || date.slice(0, 7);
    const type = cellText(at(row, "Type code")) as TransactionType;
    if (!(TRANSACTION_TYPES as readonly string[]).includes(type)) throw new SkillError(`Master Data line ${i + 2}: unknown type code “${type}”.`);
    const wbAccount = cellText(at(row, "Account ID"));
    const accountId = accountMap[wbAccount] ?? wbAccount;
    if (!engine0.accounts.some((a) => a.id === accountId)) missingAccounts.add(`${wbAccount} (${cellText(at(row, "Account"))})`);
    const categoryId = cellText(at(row, "Category ID")) || null;
    if (categoryId && !categories.some((c) => c.id === categoryId)) {
      categories = [...categories, { id: categoryId, name: cellText(at(row, "Category")) || categoryId, foundation: false, archived: false }];
      created.push(categoryId);
    }
    const originalCurrency = cellText(at(row, "Original currency")) || cur;
    const description = cellText(at(row, "Description"));
    const entry: LedgerEntry = {
      txnId,
      date,
      month,
      accountId,
      description,
      merchant: cellText(at(row, "Merchant")) || normaliseMerchant(description),
      type,
      categoryId,
      originalAmountMinor: num(at(row, "Original amount"), originalCurrency, minorUnitExponent(originalCurrency)),
      originalCurrency,
      baseAmountMinor: num(at(row, "Amount")),
      expenseMinor: num(at(row, "Expense")),
      incomeMinor: num(at(row, "Income")),
      investmentMinor: num(at(row, "Investment")),
      otherReceivedMinor: num(at(row, "Other received")),
      otherSentMinor: num(at(row, "Other sent")),
      rewardsMinor: num(at(row, "Rewards")),
      sharedExpenseId: cellText(at(row, "Shared expense ID")) || null,
      ruleId: null,
      decisionSource: (cellText(at(row, "Decision source")) || "workbook") as DecisionSource,
      reason: cellText(at(row, "Reason")),
      note: cellText(at(row, "Note")) || null,
      reportedSentMinor: num(at(row, "Reported sent (informational)")),
      reportedReceivedMinor: num(at(row, "Reported received (informational)")),
      personalShareMinor: typeof at(row, "Personal amount") === "number" ? num(at(row, "Personal amount")) : null,
      adjustmentReason: cellText(at(row, "Adjustment reason")) || null,
      dateSource: (Object.entries(DATE_BASIS_LABELS).find(([, label]) => label === cellText(at(row, "Date basis")))?.[0] as LedgerEntry["dateSource"]) ?? "transaction",
    };
    const txn: SourceTransaction = {
      id: txnId,
      accountId,
      batchId: `restore_${input.fingerprint.slice(0, 12)}`,
      origin: "xlsx",
      fileFingerprint: `${input.fingerprint}#Master Data`,
      fileName: `${input.fileName} › Master Data`,
      rowRef: i + 1,
      txnDate: date,
      postingDate: null,
      dateUncertain: false,
      description,
      merchant: entry.merchant,
      amountMinor: entry.originalAmountMinor,
      currency: originalCurrency,
      reference: null,
      importedAt: now.toISOString(),
      note: entry.note,
      sourceRef: `sheet "Master Data", line ${i + 2} (originally: ${cellText(at(row, "Provenance")) || "unknown"})`,
      extractionMethod: "moneybhai_workbook_restore",
      ...(entry.dateSource === "assigned" || entry.dateSource === "posting" ? { dateSource: entry.dateSource } : {}),
    };
    const version = Number(cellText(at(row, "Approved version"))) || 1;
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month)!.push({ entry, txn, version });
  });
  if (missingAccounts.size) throw new SkillError(`The workbook uses accounts this profile does not have: ${[...missingAccounts].join(", ")}. Add them (add_account) or pass an account map confirmed by the user.`);

  // The workbook's own Overview figures must match the restored entries.
  const overview = input.sheets.find((s) => s.name === "Overview")!;
  const stated = new Map<string, { income: number; expenses: number }>();
  for (const row of overview.rows) {
    const label = cellText(row[0] ?? null);
    if (typeof row[2] === "number" && typeof row[3] === "number") stated.set(label, { income: num(row[2]), expenses: num(row[3]) });
  }

  let engine = { ...engine0, categories };
  const restored: MonthKey[] = [];
  const skipped: RestoreOutcome["skippedMonths"] = [];
  const existingIds = new Set(engine.transactions.map((t) => t.id));
  for (const [month, items] of [...byMonth].sort(([a], [b]) => a.localeCompare(b))) {
    if (engine.closures[month]) {
      skipped.push({ month, reason: `already ${engine.closures[month].state} in this workspace — kept as is` });
      continue;
    }
    if (engine.transactions.some((t) => t.txnDate.startsWith(month))) {
      skipped.push({ month, reason: "this workspace already has draft transactions for the month — resolve that month first" });
      continue;
    }
    const entries = items.map((x) => x.entry);
    const totals = totalsFromEntries(entries, cur);
    const s = stated.get(monthSheetName(month));
    if (!s || s.income !== totals.incomeMinor || s.expenses !== totals.expensesMinor) {
      throw new SkillError(`${month}: the Master Data rows (income ${totals.incomeMinor}, expenditure ${totals.expensesMinor}) do not match the workbook's Overview (${s ? `income ${s.income}, expenditure ${s.expenses}` : "missing"}). The workbook may have been edited; nothing was restored.`);
    }
    const version = Math.max(...items.map((x) => x.version));
    engine = {
      ...engine,
      transactions: [...engine.transactions, ...items.map((x) => x.txn).filter((t) => !existingIds.has(t.id))],
      closures: {
        ...engine.closures,
        [month]: { month, state: "approved", versions: [{ version, approvedAt: now.toISOString(), totals, entries, note: `Restored from ${input.fileName} (approved version ${version}). User: “${input.userStatement}”` }], reopenedAt: null, reopenReason: null },
      },
    };
    restored.push(month);
  }
  ws = { ...ws, engine, historicalWorkbooks: [...ws.historicalWorkbooks, { fileName: input.fileName, fingerprint: input.fingerprint, format: "moneybhai", months: restored, importedAt: now.toISOString(), userStatement: input.userStatement }] };
  ws = recordDecision(ws, { month: null, kind: "history_restore", userStatement: input.userStatement, input: { fileName: input.fileName, restored, skipped }, result: `Restored ${restored.length} approved month(s) from ${input.fileName}` }, now);
  return { ws, restoredMonths: restored, skippedMonths: skipped, createdCategories: created };
}

/** Provenance for a workbook row: sheet, Excel row, and how its amount was obtained. */
export function historicalSourceRef(r: { sheet: string; rowRef: number; excelRow?: number; amountFormula?: string | null; amountConfirmation?: { cellValue: string; amount: string; userStatement: string } | null; amountRounding?: { cellValue: string; amount: string; difference: string } | null }): string {
  const parts = [`sheet "${r.sheet}", ${r.excelRow ? `Excel row ${r.excelRow}` : `row ${r.rowRef}`}`];
  if (r.amountFormula) parts.push(`amount computed by the workbook formula =${r.amountFormula}`);
  if (r.amountRounding) parts.push(`cell value ${r.amountRounding.cellValue} rounded half-up to ${r.amountRounding.amount} (difference ${r.amountRounding.difference})`);
  if (r.amountConfirmation) parts.push(`cell value ${r.amountConfirmation.cellValue} confirmed by the user as ${r.amountConfirmation.amount} (“${r.amountConfirmation.userStatement}”)`);
  return parts.join("; ");
}

export interface GenericHistoryOutcome {
  ws: Workspace;
  imported: number;
  /** Rows whose amount a workbook formula computed (kept, with the formula in their provenance). */
  computedAmounts: { sheet: string; excelRow: number; formula: string }[];
  /** Rows whose amount the user confirmed because the cell was not a whole number of minor units. */
  confirmedAmounts: { sheet: string; excelRow: number; cellValue: string; amount: string }[];
  /** Rows whose amount was rounded to the currency's precision (roundToCurrency), with the exact difference. */
  roundedAmounts: { sheet: string; excelRow: number; cellValue: string; amount: string; difference: string }[];
  /** Months imported as drafts. Each becomes official only after its preview is shown and explicitly approved. */
  months: { month: MonthKey; openIssues: number }[];
  errors: string[];
}

/**
 * Import a non-MoneyBhai historical workbook with a mapping the user confirmed.
 * Nothing is approved here: each imported month gets a "historical_workbook"
 * session whose source gate is the user's confirmation that the workbook is
 * their complete record for those months, and it must then be previewed and
 * explicitly approved like any other month.
 */
export function importGenericHistory(
  ws0: Workspace,
  input: { fileName: string; fingerprint: string; sheets: readonly SheetRows[]; mapping: HistoricalMapping; labels: LabelMaps; defaultAccountId: string; userStatement: string; now?: Date },
): GenericHistoryOutcome {
  const now = input.now ?? new Date();
  if (!input.userStatement.trim()) throw new SkillError("Quote the user's confirmation of the workbook mapping.");
  const mapped = applyHistoricalMapping(input.sheets, input.mapping, input.labels, { defaultAccountId: input.defaultAccountId, accounts: ws0.engine.accounts });
  if (mapped.errors.length) throw new SkillError(`${mapped.errors.length} workbook row(s) could not be read with this mapping — nothing was imported:\n${mapped.errors.slice(0, 40).map((e) => `- “${e.sheet}” ${e.excelRow ? `Excel row ${e.excelRow}` : `row ${e.rowRef}`}: ${e.message}`).join("\n")}${mapped.errors.length > 40 ? `\n- … and ${mapped.errors.length - 40} more` : ""}`);
  const badTotals = mapped.totalsChecks.filter((t) => !t.ok);
  if (badTotals.length) throw new SkillError(`The workbook's own totals do not match its rows on ${badTotals.map((t) => `${t.sheet} row ${t.rowRef}`).join(", ")}. Nothing was imported.`);
  const locked = mapped.months.filter((m) => isLocked(ws0.engine, m) || ws0.engine.closures[m]);
  const statementMonths = mapped.months.filter((m) => ws0.months[m] && ws0.months[m].kind !== "historical_workbook" && !locked.includes(m));
  if (statementMonths.length) throw new SkillError(`${statementMonths.join(", ")} already ${statementMonths.length === 1 ? "has" : "have"} a statement-based session in this workspace. Import history only for months not being reconciled from statements.`);
  const outcome = importHistoricalWorkbook(ws0.engine, { fileName: input.fileName, fileFingerprint: input.fingerprint, rows: mapped.rows.filter((r) => !locked.includes(r.txnDate.slice(0, 7))).map((r) => ({ ...r, extractionMethod: "historical_workbook_mapping", sourceRef: historicalSourceRef(r) })), now });
  let engine = outcome.state;
  if (outcome.months.length) engine = confirmHistoricalMonths(engine, outcome.months, now);
  let ws: Workspace = { ...ws0, engine };
  const at = now.toISOString();
  for (const month of outcome.months) {
    ws = ensureMonth(ws, month, now);
    const s = ws.months[month];
    const inventory = Object.fromEntries(Object.values(s.inventory).map((i) => [i.accountId, { ...i, status: "complete" as const, note: `Covered by the user's historical workbook ${input.fileName}.`, userStatement: input.userStatement }]));
    ws = { ...ws, months: { ...ws.months, [month]: { ...s, kind: "historical_workbook", inventory, sourceGate: { confirmedAt: at, userStatement: input.userStatement }, clarifications: [] } } };
  }
  const months = outcome.months.map((month) => ({ month, openIssues: buildMonthView(ws.engine, month).issues.filter((i) => i.blocking).length }));
  ws = { ...ws, historicalWorkbooks: [...ws.historicalWorkbooks, { fileName: input.fileName, fingerprint: input.fingerprint, format: "generic", months: outcome.months, importedAt: at, userStatement: input.userStatement }] };
  ws = recordDecision(ws, { month: null, kind: "history_import", userStatement: input.userStatement, input: { fileName: input.fileName, mapping: input.mapping, labels: input.labels, confirmedAmounts: input.mapping.confirmedAmounts ?? [], roundedAmounts: mapped.rows.filter((r) => r.amountRounding && !locked.includes(r.txnDate.slice(0, 7))).map((r) => ({ sheet: r.sheet, excelRow: r.excelRow ?? r.rowRef, ...r.amountRounding! })) }, result: `Imported ${outcome.imported} rows as draft months ${outcome.months.join(", ") || "none"}; each needs a preview and explicit approval` }, now);
  const imported = mapped.rows.filter((r) => !locked.includes(r.txnDate.slice(0, 7)));
  const computedAmounts = imported.filter((r) => r.amountFormula).map((r) => ({ sheet: r.sheet, excelRow: r.excelRow ?? r.rowRef, formula: r.amountFormula! }));
  const confirmedAmounts = imported.filter((r) => r.amountConfirmation).map((r) => ({ sheet: r.sheet, excelRow: r.excelRow ?? r.rowRef, cellValue: r.amountConfirmation!.cellValue, amount: r.amountConfirmation!.amount }));
  const roundedAmounts = imported.filter((r) => r.amountRounding).map((r) => ({ sheet: r.sheet, excelRow: r.excelRow ?? r.rowRef, ...r.amountRounding! }));
  return { ws, imported: outcome.imported, computedAmounts, confirmedAmounts, roundedAmounts, months, errors: locked.length ? [`Rows in months already approved in this workspace (${locked.join(", ")}) were not imported; those records are unchanged.`] : [] };
}
