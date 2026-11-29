/**
 * Excel (XLSX) imports — statements and historical financial workbooks.
 *
 * Pure functions over a decoded cell grid (see src/lib/files/xlsx.ts for the
 * browser-side decoding). Rows flow through the same mapping, validation and
 * import pipeline as CSV statements. Totals/summary rows (formula cells or
 * "Total" labels) are never imported; they are used only to validate the sum.
 */
import { minorUnitExponent, parseDecimalAmount } from "@/lib/money";
import { applyMapping, suggestMapping, type DraftRow, type RowError } from "./csv";
import type { Account, Category, ColumnMapping, TransactionType } from "./types";

export type CellValue = string | number | boolean | Date | null;

export interface SheetGrid {
  name: string;
  rows: CellValue[][];
  /** 0-based row indices that contain at least one formula cell. */
  formulaRows: number[];
  /** Formula text by 0-based row and column (without "="), when the reader captured it. */
  formulas?: Record<number, Record<number, string>>;
}

export const MAX_XLSX_BYTES = 10 * 1024 * 1024;

const pad = (n: number) => String(n).padStart(2, "0");

/** Exact text for a cell. Numbers use the shortest round-trip form (12.34 stays "12.34"); dates become ISO. */
export function cellText(value: CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return `${value.getUTCFullYear()}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
  }
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value).trim();
}

export interface SheetRows {
  name: string;
  rows: string[][];
  /** Rows holding an aggregating formula (totals, subtotals, links to other sheets) — never imported as transactions. */
  summaryRowIndices: Set<number>;
  /** Formula text by 0-based row and column, when known. Used to report amounts that a formula computed. */
  formulaCells?: ReadonlyMap<number, ReadonlyMap<number, string>>;
}

const AGGREGATE_FUNCTION = /\b(SUM|SUMIFS?|SUMPRODUCT|SUBTOTAL|AGGREGATE|AVERAGE|AVERAGEA|AVERAGEIFS?|COUNTA?|COUNTBLANK|COUNTIFS?|MIN|MINA|MINIFS|MAX|MAXA|MAXIFS|PRODUCT)\s*\(/i;
const RANGE_REFERENCE = /\$?[A-Z]{1,3}\$?\d+\s*:\s*\$?[A-Z]{1,3}\$?\d+|(?<![A-Z0-9_.])\$?[A-Z]{1,3}\s*:\s*\$?[A-Z]{1,3}(?![A-Z0-9_(])|(?<![A-Z0-9_.$])\$?\d+\s*:\s*\$?\d+(?![\d.])/i;
const CELL_REFERENCE = /(?<![A-Z0-9_.!$])\$?([A-Z]{1,3})\$?(\d+)(?![\d(A-Z_])/gi;

/** 0-based column index of column letters ("A" → 0, "AA" → 26). */
function columnIndex(letters: string): number {
  return letters.toUpperCase().split("").reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
}

/**
 * Whether a formula in column `column` aggregates other rows — a total, subtotal
 * or a link to another sheet — rather than computing a value for its own row.
 *
 *   SUM(E14:E40), SUBTOTAL(9,E:E), E14+E15+E16, 'Jan 2026'!E9   → aggregating (summary row)
 *   A14+1 (a serial number), F2+E3 (a running balance), 120.25/2 → not aggregating
 *
 * Unknown formula text is treated as aggregating, so a row is never imported on a guess.
 */
export function isAggregatingFormula(formula: string, column: number): boolean {
  const text = formula.replace(/"[^"]*"/g, "").trim();
  if (!text) return true;
  if (text.includes("!")) return true;
  if (AGGREGATE_FUNCTION.test(text) || RANGE_REFERENCE.test(text)) return true;
  let sameColumn = 0;
  for (const m of text.matchAll(CELL_REFERENCE)) if (columnIndex(m[1]) === column) sameColumn++;
  return sameColumn >= 2;
}

export function sheetRows(grid: SheetGrid): SheetRows {
  const width = Math.max(0, ...grid.rows.map((r) => r.length));
  const rows = grid.rows.map((r) => Array.from({ length: width }, (_, i) => cellText(r[i] ?? null)));
  // Drop fully empty trailing rows but keep row positions for provenance.
  while (rows.length && rows.at(-1)!.every((c) => c === "")) rows.pop();
  if (!grid.formulas) return { name: grid.name, rows, summaryRowIndices: new Set(grid.formulaRows) };
  const formulaCells = new Map<number, Map<number, string>>();
  for (const [r, cols] of Object.entries(grid.formulas)) formulaCells.set(Number(r), new Map(Object.entries(cols).map(([c, f]) => [Number(c), f])));
  // Formula rows without captured text stay summaries (conservative).
  const summary = new Set(grid.formulaRows.filter((r) => !formulaCells.has(r)));
  for (const [r, cols] of formulaCells) if ([...cols].some(([c, f]) => isAggregatingFormula(f, c))) summary.add(r);
  return { name: grid.name, rows, summaryRowIndices: summary, formulaCells };
}

/** Sheets that look like transaction tables (a header row with date and amount-like columns). */
export function looksTabular(rows: string[][]): boolean {
  if (rows.length < 2) return false;
  const s = suggestMapping(rows);
  const headerText = s.headers.join(" ").toLowerCase();
  return /date/.test(headerText) && /amount|debit|credit|value|spent/.test(headerText);
}

// ---------------------------------------------------------------------------
// Historical workbooks
// ---------------------------------------------------------------------------

export interface HistoricalMapping {
  base: ColumnMapping;
  typeColumn: number | null;
  categoryColumn: number | null;
  accountColumn: number | null;
  /** Personal share of a housing bill, when the workbook records it. */
  shareColumn: number | null;
  /** Amounts are all positive and the Type column decides money in or out. */
  signFromType: boolean;
  /**
   * Exact amounts the user confirmed for cells that are not a whole number of
   * minor units (a formula such as =120.25/2 giving 60.125, or an Excel
   * floating-point artefact such as 0.30000000000000004). Never rounded for the
   * user: each confirmation must be within one minor unit of the cell's value.
   */
  confirmedAmounts?: ConfirmedAmount[];
  /**
   * Round amounts with more decimal places than the currency allows to its precision, half away from zero,
   * with exact decimal arithmetic (no floating point). The original value and the difference are kept on
   * each row for audit. Used by the in-app migration; a confirmed amount for a cell always takes precedence.
   */
  roundToCurrency?: boolean;
}

export interface AmountRounding {
  /** The cell's value as stored in the workbook. */
  cellValue: string;
  /** The amount used, at the currency's precision. */
  amount: string;
  /** amount − cellValue, exact (e.g. "0.005", "-0.0000000000000006"). */
  difference: string;
}

/**
 * Round a plain decimal string to `exponent` places, half away from zero, exactly (BigInt on the digits).
 * Returns null when the text is not a plain decimal or already has at most `exponent` decimals.
 *   "53.125" → 53.13 · "-20.125" → -20.13 · "1.2799999999999994" → 1.28 · "6.460000000000001" → 6.46
 */
export function roundDecimalHalfUp(text: string, exponent: number): AmountRounding | null {
  const m = /^([-+])?(\d+)\.(\d+)$/.exec(text.trim());
  if (!m || m[3].length <= exponent) return null;
  const negative = m[1] === "-";
  const scale = m[3].length;
  const original = BigInt(m[2] + m[3]);
  const drop = 10n ** BigInt(scale - exponent);
  let kept = original / drop;
  if ((original % drop) * 2n >= drop) kept += 1n;
  const format = (v: bigint, places: number) => {
    const digits = v.toString().padStart(places + 1, "0");
    return places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  };
  const rounded = `${negative && kept !== 0n ? "-" : ""}${format(kept, exponent)}`;
  const diff = kept * drop - original; // in units of 10^-scale, for the magnitude
  const signed = negative ? -diff : diff;
  const abs = signed < 0n ? -signed : signed;
  const difference = `${signed < 0n ? "-" : ""}${format(abs, scale)}`.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return { cellValue: text.trim(), amount: rounded, difference };
}

export interface ConfirmedAmount {
  sheet: string;
  /** Excel row number (1-based, as shown in Excel). */
  row: number;
  /** The exact amount to use, as a decimal string in the cell's sign ("60.13", "-0.30"). */
  amount: string;
  /** The user's words. */
  userStatement: string;
}

export interface LabelMaps {
  /** Workbook type label → transaction type ("" = let MoneyBhai classify it). */
  types: Record<string, TransactionType | "">;
  /** Workbook category label → category id ("" = choose in review). */
  categories: Record<string, string>;
  /** Workbook account label → account id ("" = default account). */
  accounts: Record<string, string>;
}

const findHeader = (headers: string[], pattern: RegExp) => {
  const i = headers.findIndex((h) => pattern.test(h));
  return i >= 0 ? i : null;
};

export function suggestHistoricalMapping(rows: string[][]): HistoricalMapping {
  const suggestion = suggestMapping(rows);
  const headers = suggestion.headers;
  const typeColumn = findHeader(headers, /^(type|kind|entry type|transaction type)$/i);
  const values = rows.slice(suggestion.mapping.headerRow + 1);
  const amountCol = suggestion.mapping.amountColumn;
  const allPositive = amountCol !== null && values.every((r) => !(r[amountCol] ?? "").trim().startsWith("-"));
  return {
    base: { ...suggestion.mapping, positiveMeans: "money_in" },
    typeColumn,
    categoryColumn: findHeader(headers, /categor/i),
    accountColumn: findHeader(headers, /account|paid (from|with)|source/i),
    shareColumn: findHeader(headers, /my share|personal share|your share/i),
    signFromType: suggestion.mapping.amountMode === "signed" && typeColumn !== null && allPositive,
  };
}

const TYPE_SYNONYMS: readonly [RegExp, TransactionType][] = [
  [/^(expense|expenses|spend|spending|purchase|personal expense|debit)$/i, "personal_expense"],
  [/^shared( expense)?$/i, "shared_expense"],
  [/^(refund|merchant refund|return)$/i, "merchant_refund"],
  [/^(income|salary|wages|earnings)$/i, "income"],
  [/^(investment|investments|invest|sip)$/i, "investment"],
  [/^(transfer|internal transfer|self transfer)$/i, "internal_transfer"],
  [/^(card payment|card repayment|credit card payment)$/i, "credit_card_repayment"],
  [/^(cashback|reward|rewards|cashback \/ reward)$/i, "cashback_reward"],
  [/^(money sent|sent)$/i, "money_sent"],
  [/^(money received|received)$/i, "money_received"],
  [/^reimbursement$/i, "reimbursement"],
  [/^(cash withdrawal|atm)$/i, "cash_withdrawal"],
  [/^(excluded|ignore)$/i, "excluded"],
];

/** Suggested type for a workbook label (the user confirms every mapping). Unknown → "" (MoneyBhai classifies it). */
export function suggestType(label: string, typeLabels: Readonly<Record<TransactionType, string>>): TransactionType | "" {
  const clean = label.trim();
  const exact = (Object.entries(typeLabels) as [TransactionType, string][]).find(([type, l]) => type !== "pending" && l.toLowerCase() === clean.toLowerCase());
  if (exact) return exact[0];
  return TYPE_SYNONYMS.find(([re]) => re.test(clean))?.[1] ?? "";
}

const CATEGORY_SYNONYMS: Record<string, RegExp> = {
  food: /^(food|dining|restaurants?|eating out|coffee|cafes?)$/i,
  transport: /^(transport|transportation|travel|commute|taxi|fuel)$/i,
  shopping: /^(shopping|clothes|clothing|electronics)$/i,
  household: /^(household|groceries|grocery|home)$/i,
  rent: /^(rent|housing|rent & utilities|rent and utilities|utilities)$/i,
  miscellaneous: /^(misc|miscellaneous|other|subscriptions|health|fitness)$/i,
};

export function suggestCategory(label: string, categories: readonly Category[]): string {
  const clean = label.trim();
  if (!clean) return "";
  const active = categories.filter((c) => !c.archived);
  const byName = active.find((c) => c.name.toLowerCase() === clean.toLowerCase());
  if (byName) return byName.id;
  return Object.entries(CATEGORY_SYNONYMS).find(([id, re]) => re.test(clean) && active.some((c) => c.id === id))?.[0] ?? "";
}

export function suggestAccount(label: string, accounts: readonly Account[]): string {
  const clean = label.trim().toLowerCase();
  return accounts.find((a) => !a.archived && (a.alias.toLowerCase() === clean || (a.last4 && clean.endsWith(a.last4))))?.id ?? "";
}

/** Distinct non-empty values of a column across sheets (data rows only). */
export function distinctValues(sheets: readonly SheetRows[], headerRow: number, column: number | null): string[] {
  if (column === null) return [];
  const values = new Set<string>();
  for (const sheet of sheets) {
    sheet.rows.slice(headerRow + 1).forEach((r, i) => {
      if (sheet.summaryRowIndices.has(i + headerRow + 1)) return;
      const v = (r[column] ?? "").trim();
      if (v) values.add(v);
    });
  }
  return [...values].sort((a, b) => a.localeCompare(b));
}

export function suggestLabelMaps(sheets: readonly SheetRows[], mapping: HistoricalMapping, ctx: { categories: readonly Category[]; accounts: readonly Account[]; typeLabels: Readonly<Record<TransactionType, string>> }): LabelMaps {
  const h = mapping.base.headerRow;
  return {
    types: Object.fromEntries(distinctValues(sheets, h, mapping.typeColumn).map((l) => [l, suggestType(l, ctx.typeLabels)])),
    categories: Object.fromEntries(distinctValues(sheets, h, mapping.categoryColumn).map((l) => [l, suggestCategory(l, ctx.categories)])),
    accounts: Object.fromEntries(distinctValues(sheets, h, mapping.accountColumn).map((l) => [l, suggestAccount(l, ctx.accounts)])),
  };
}

const INFLOW_TYPES: ReadonlySet<TransactionType> = new Set(["income", "merchant_refund", "money_received", "reimbursement", "cashback_reward"]);
const CATEGORY_TYPES: ReadonlySet<TransactionType> = new Set(["personal_expense", "shared_expense", "merchant_refund", "loan_interest_fees"]);

export interface SheetError extends RowError {
  sheet: string;
  /** Excel row number (1-based), when the error concerns a row. */
  excelRow?: number;
}

export interface TotalsCheck {
  sheet: string;
  rowRef: number;
  statedMinor: number;
  computedMinor: number;
  ok: boolean;
}

export interface HistoricalRow extends DraftRow {
  sheet: string;
  accountId: string;
  /** Excel row number (1-based). */
  excelRow?: number;
  /** The amount cell's formula, when a formula computed the amount. */
  amountFormula?: string | null;
  /** The user's confirmation, when the cell was not a whole number of minor units. */
  amountConfirmation?: { cellValue: string; amount: string; userStatement: string } | null;
  /** Automatic rounding to the currency's precision (roundToCurrency), with the original value and difference. */
  amountRounding?: AmountRounding | null;
}

export interface HistoricalResult {
  rows: HistoricalRow[];
  errors: SheetError[];
  summaryRows: number;
  totalsChecks: TotalsCheck[];
  months: string[];
}

/** A decimal string scaled to an integer at `scale` decimal places, or null when it is not a plain decimal. */
function scaledDecimal(text: string, scale: number): bigint | null {
  const m = /^([-+])?(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m || (m[3] ?? "").length > scale) return null;
  const value = BigInt(m[2] + (m[3] ?? "").padEnd(scale, "0"));
  return m[1] === "-" ? -value : value;
}

const decimals = (text: string) => (/\.(\d+)$/.exec(text.trim())?.[1].length ?? 0);

/** "0.30000000000000004" → "0.30" when the value is an Excel floating-point artefact of a whole number of minor units. Wording only — never used as an amount. */
function floatArtefactOf(text: string, exponent: number): string | null {
  const n = Number(text);
  if (!Number.isFinite(n) || decimals(text) < 10) return null;
  const scaled = n * 10 ** exponent;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6 ? (Math.round(scaled) / 10 ** exponent).toFixed(exponent) : null;
}

export function applyHistoricalMapping(
  sheets: readonly SheetRows[],
  mapping: HistoricalMapping,
  maps: LabelMaps,
  ctx: { defaultAccountId: string; accounts: readonly Account[] },
): HistoricalResult {
  const out: HistoricalRow[] = [];
  const errors: SheetError[] = [];
  const totalsChecks: TotalsCheck[] = [];
  let summaryRows = 0;
  const defaultAccount = ctx.accounts.find((a) => a.id === ctx.defaultAccountId);
  if (!defaultAccount) throw new Error("Choose the default account for workbook rows.");
  const currency = defaultAccount.currency;
  const exponent = minorUnitExponent(currency);
  const base = mapping.base;
  const amountColumns = (base.amountMode === "debit_credit" ? [base.debitColumn, base.creditColumn] : [base.amountColumn]).filter((c): c is number => c !== null && c !== undefined);
  const confirmations = mapping.confirmedAmounts ?? [];
  const usedConfirmations = new Set<ConfirmedAmount>();

  for (const source of sheets) {
    const excelRowOf = (rowRef: number) => base.headerRow + rowRef + 1;
    // Apply the user's confirmed amounts to a copy of the rows; the workbook itself is never changed.
    const rows = source.rows.map((r) => [...r]);
    const confirmedAt = new Map<number, NonNullable<HistoricalRow["amountConfirmation"]>>();
    for (const c of confirmations.filter((x) => x.sheet === source.name)) {
      usedConfirmations.add(c);
      const fail = (message: string) => errors.push({ sheet: source.name, rowRef: c.row - base.headerRow - 1, excelRow: c.row, message });
      const index = c.row - 1;
      const col = amountColumns.find((k) => (rows[index]?.[k] ?? "").trim());
      if (index <= base.headerRow || index >= rows.length || col === undefined) {
        fail(`Confirmed amount ${c.amount}: Excel row ${c.row} has no amount to confirm.`);
        continue;
      }
      if (!c.userStatement.trim()) {
        fail("A confirmed amount needs the user's words.");
        continue;
      }
      const cellValue = rows[index][col].trim();
      if (parseDecimalAmount(cellValue, currency, { decimalSeparator: base.decimalSeparator }).ok) {
        fail(`The amount ${cellValue} is already exact; there is nothing to confirm (change it in review instead).`);
        continue;
      }
      const scale = Math.max(decimals(cellValue), decimals(c.amount), exponent);
      const original = scaledDecimal(cellValue, scale);
      const confirmed = decimals(c.amount) <= exponent ? scaledDecimal(c.amount, scale) : null;
      if (original === null || confirmed === null) {
        fail(`Confirmed amount "${c.amount}" must be a plain decimal with at most ${exponent} decimal places (cell value ${cellValue}).`);
        continue;
      }
      const diff = original > confirmed ? original - confirmed : confirmed - original;
      if (diff >= 10n ** BigInt(scale - exponent)) {
        fail(`Confirmed amount ${c.amount} differs from the cell value ${cellValue} by one ${currency} minor unit or more. A confirmation only settles precision; correct other amounts in review.`);
        continue;
      }
      rows[index][col] = c.amount.trim();
      confirmedAt.set(index, { cellValue, amount: c.amount.trim(), userStatement: c.userStatement });
    }
    // Automatic, exact rounding of amounts with more decimal places than the currency allows (opt-in).
    const roundedAt = new Map<number, AmountRounding>();
    if (mapping.roundToCurrency && base.decimalSeparator === ".") {
      const roundable = [...amountColumns, ...(mapping.shareColumn !== null ? [mapping.shareColumn] : [])];
      for (let index = base.headerRow + 1; index < rows.length; index++) {
        if (source.summaryRowIndices.has(index) || confirmedAt.has(index)) continue;
        for (const col of roundable) {
          const r = roundDecimalHalfUp(rows[index]?.[col] ?? "", exponent);
          if (!r) continue;
          rows[index][col] = r.amount;
          if (amountColumns.includes(col)) roundedAt.set(index, r);
        }
      }
    }
    const sheet: SheetRows = { ...source, rows };
    const amountFormulaAt = (index: number) => {
      const cols = source.formulaCells?.get(index);
      const col = cols && amountColumns.find((k) => cols.has(k));
      return col === undefined || !cols ? null : cols.get(col)!;
    };
    const cellAt = (rowRef: number, col: number | null) => (col === null ? "" : (sheet.rows[base.headerRow + rowRef]?.[col] ?? "").trim());

    const mapped = applyMapping(sheet.rows, mapping.signFromType ? { ...base, amountMode: "signed", positiveMeans: "money_in" } : base, currency, { summaryRowIndices: sheet.summaryRowIndices });
    summaryRows += mapped.summaryRows.length;
    for (const e of mapped.errors) {
      const index = base.headerRow + e.rowRef;
      const formula = amountFormulaAt(index);
      let message = e.message;
      if (/decimal places/.test(message)) {
        const cellValue = amountColumns.map((k) => (sheet.rows[index]?.[k] ?? "").trim()).find(Boolean) ?? "";
        const artefact = floatArtefactOf(cellValue, exponent);
        message = `Amount ${cellValue}${formula ? ` is the result of the formula =${formula} and` : ""} is not a whole number of ${currency} minor units${artefact ? ` (it looks like an Excel floating-point artefact of ${artefact})` : ""}. MoneyBhai never rounds: ask the user for the exact amount and pass it in the mapping's confirmedAmounts (sheet "${sheet.name}", row ${excelRowOf(e.rowRef)}).`;
      }
      errors.push({ ...e, message, sheet: sheet.name, excelRow: excelRowOf(e.rowRef) });
    }

    for (const draft of mapped.rows) {
      const excelRow = excelRowOf(draft.rowRef);
      const fail = (message: string) => errors.push({ rowRef: draft.rowRef, excelRow, message, sheet: sheet.name });
      const typeLabel = cellAt(draft.rowRef, mapping.typeColumn);
      const categoryLabel = cellAt(draft.rowRef, mapping.categoryColumn);
      const accountLabel = cellAt(draft.rowRef, mapping.accountColumn);
      const type = typeLabel ? (maps.types[typeLabel] ?? "") : "";
      const accountId = (accountLabel && maps.accounts[accountLabel]) || ctx.defaultAccountId;
      const account = ctx.accounts.find((a) => a.id === accountId);
      if (!account || account.currency !== currency) {
        fail(`Account “${accountLabel}” must be a ${currency} account.`);
        continue;
      }
      let amountMinor = draft.amountMinor;
      if (mapping.signFromType) {
        if (!type) {
          fail(`Type “${typeLabel}” is not mapped, so the direction of the amount is unknown.`);
          continue;
        }
        amountMinor = INFLOW_TYPES.has(type) ? Math.abs(amountMinor) : -Math.abs(amountMinor);
      }
      const categoryId = categoryLabel ? maps.categories[categoryLabel] || null : null;
      let hint: DraftRow["hint"] = null;
      if (type) hint = { type, categoryId: CATEGORY_TYPES.has(type) ? categoryId : null, label: [typeLabel, categoryLabel].filter(Boolean).join(" / ") };
      else if (!mapping.typeColumn && categoryId && amountMinor < 0) hint = { type: "personal_expense", categoryId, label: categoryLabel };

      let personalShareMinor: number | null = null;
      const shareText = cellAt(draft.rowRef, mapping.shareColumn);
      if (shareText) {
        const parsed = parseDecimalAmount(shareText, currency, { decimalSeparator: base.decimalSeparator });
        if (!parsed.ok) {
          fail(`My share: ${parsed.error}`);
          continue;
        }
        const share = Math.abs(parsed.amountMinor);
        if (share > Math.abs(amountMinor)) {
          fail("My share is larger than the amount.");
          continue;
        }
        if (hint?.categoryId === "rent") personalShareMinor = share;
      }
      const index = base.headerRow + draft.rowRef;
      out.push({ ...draft, amountMinor, hint, personalShareMinor, sheet: sheet.name, accountId, excelRow, amountFormula: amountFormulaAt(index), amountConfirmation: confirmedAt.get(index) ?? null, amountRounding: roundedAt.get(index) ?? null });
    }

    // Validate stated totals against the rows (raw amount column, as written in the sheet).
    // Each user-confirmed amount may differ from its cell by less than one minor unit.
    if (base.amountMode === "signed" && base.amountColumn !== null) {
      const data = sheet.rows.slice(base.headerRow + 1);
      const valid = new Set(mapped.rows.map((r) => r.rowRef));
      const summary = new Set(mapped.summaryRows);
      let segment = 0;
      let total = 0;
      let segmentConfirmed = 0;
      let totalConfirmed = 0;
      data.forEach((cells, i) => {
        const rowRef = i + 1;
        const text = cells[base.amountColumn!] ?? "";
        // With roundToCurrency, a stated total with extra decimals (e.g. =SUM(...) → 1231.075) is compared at currency precision.
        const statedText = mapping.roundToCurrency && base.decimalSeparator === "." ? (roundDecimalHalfUp(text, exponent)?.amount ?? text) : text;
        const parsed = parseDecimalAmount(statedText, currency, { decimalSeparator: base.decimalSeparator });
        if (!parsed.ok) return;
        if (summary.has(rowRef)) {
          const near = (sum: number, slack: number) => Math.abs(parsed.amountMinor - sum) <= slack;
          const ok = near(segment, segmentConfirmed) || near(total, totalConfirmed);
          totalsChecks.push({ sheet: sheet.name, rowRef, statedMinor: parsed.amountMinor, computedMinor: near(total, totalConfirmed) ? total : segment, ok });
          segment = 0;
          segmentConfirmed = 0;
        } else if (valid.has(rowRef)) {
          segment += parsed.amountMinor;
          total += parsed.amountMinor;
          if (confirmedAt.has(base.headerRow + rowRef) || roundedAt.has(base.headerRow + rowRef)) {
            segmentConfirmed++;
            totalConfirmed++;
          }
        }
      });
    }
  }
  for (const c of confirmations) if (!usedConfirmations.has(c)) errors.push({ sheet: c.sheet, rowRef: 0, excelRow: c.row, message: `Confirmed amount for sheet "${c.sheet}" row ${c.row} does not match a sheet being imported.` });
  const months = [...new Set(out.map((r) => r.txnDate.slice(0, 7)))].sort();
  return { rows: out, errors, summaryRows, totalsChecks, months };
}
