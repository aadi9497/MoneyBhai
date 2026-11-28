/**
 * Excel (XLSX) imports — statements and historical financial workbooks.
 *
 * Pure functions over a decoded cell grid (see src/lib/files/xlsx.ts for the
 * browser-side decoding). Rows flow through the same mapping, validation and
 * import pipeline as CSV statements. Totals/summary rows (formula cells or
 * "Total" labels) are never imported; they are used only to validate the sum.
 */
import { parseDecimalAmount } from "@/lib/money";
import { applyMapping, suggestMapping, type DraftRow, type RowError } from "./csv";
import type { Account, Category, ColumnMapping, TransactionType } from "./types";

export type CellValue = string | number | boolean | Date | null;

export interface SheetGrid {
  name: string;
  rows: CellValue[][];
  /** 0-based row indices that contain at least one formula cell (totals). */
  formulaRows: number[];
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
  summaryRowIndices: Set<number>;
}

export function sheetRows(grid: SheetGrid): SheetRows {
  const width = Math.max(0, ...grid.rows.map((r) => r.length));
  const rows = grid.rows.map((r) => Array.from({ length: width }, (_, i) => cellText(r[i] ?? null)));
  // Drop fully empty trailing rows but keep row positions for provenance.
  while (rows.length && rows.at(-1)!.every((c) => c === "")) rows.pop();
  return { name: grid.name, rows, summaryRowIndices: new Set(grid.formulaRows) };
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
}

export interface HistoricalResult {
  rows: HistoricalRow[];
  errors: SheetError[];
  summaryRows: number;
  totalsChecks: TotalsCheck[];
  months: string[];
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
  const base = mapping.base;
  const cellAt = (sheet: SheetRows, rowRef: number, col: number | null) => (col === null ? "" : (sheet.rows[base.headerRow + rowRef]?.[col] ?? "").trim());

  for (const sheet of sheets) {
    const mapped = applyMapping(sheet.rows, mapping.signFromType ? { ...base, amountMode: "signed", positiveMeans: "money_in" } : base, currency, { summaryRowIndices: sheet.summaryRowIndices });
    summaryRows += mapped.summaryRows.length;
    errors.push(...mapped.errors.map((e) => ({ ...e, sheet: sheet.name })));

    for (const draft of mapped.rows) {
      const fail = (message: string) => errors.push({ rowRef: draft.rowRef, message, sheet: sheet.name });
      const typeLabel = cellAt(sheet, draft.rowRef, mapping.typeColumn);
      const categoryLabel = cellAt(sheet, draft.rowRef, mapping.categoryColumn);
      const accountLabel = cellAt(sheet, draft.rowRef, mapping.accountColumn);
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
      const shareText = cellAt(sheet, draft.rowRef, mapping.shareColumn);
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
      out.push({ ...draft, amountMinor, hint, personalShareMinor, sheet: sheet.name, accountId });
    }

    // Validate stated totals against the rows (raw amount column, as written in the sheet).
    if (base.amountMode === "signed" && base.amountColumn !== null) {
      const data = sheet.rows.slice(base.headerRow + 1);
      const valid = new Set(mapped.rows.map((r) => r.rowRef));
      const summary = new Set(mapped.summaryRows);
      let segment = 0;
      let total = 0;
      data.forEach((cells, i) => {
        const rowRef = i + 1;
        const parsed = parseDecimalAmount(cells[base.amountColumn!] ?? "", currency, { decimalSeparator: base.decimalSeparator });
        if (!parsed.ok) return;
        if (summary.has(rowRef)) {
          const ok = parsed.amountMinor === segment || parsed.amountMinor === total;
          totalsChecks.push({ sheet: sheet.name, rowRef, statedMinor: parsed.amountMinor, computedMinor: parsed.amountMinor === total ? total : segment, ok });
          segment = 0;
        } else if (valid.has(rowRef)) {
          segment += parsed.amountMinor;
          total += parsed.amountMinor;
        }
      });
    }
  }
  const months = [...new Set(out.map((r) => r.txnDate.slice(0, 7)))].sort();
  return { rows: out, errors, summaryRows, totalsChecks, months };
}
