/**
 * Historical workbook migration: a thin, pure layer over the existing
 * historical import (src/lib/finance/workbook.ts, src/lib/reconciliation/history.ts).
 *
 *   inspect → per-sheet roles → per-layout column mapping → label maps (types,
 *   categories, accounts) → dry run (errors, summary rows, stated totals,
 *   fractional amounts) → category plan → import as DRAFT historical months →
 *   itemised review → explicit batch approval → rule learning (approval needed).
 *
 * Nothing here talks to a network or an AI provider. The workbook is read in the
 * browser and never changed: every adjustment (virtual columns, rows left out,
 * confirmed amounts) is applied to copies, and recorded in the import statement.
 */
import { normaliseMerchant } from "@/lib/finance/normalise";
import { applyMapping } from "@/lib/finance/csv";
import {
  applyHistoricalMapping,
  distinctValues,
  looksTabular,
  sheetRows,
  suggestAccount,
  suggestHistoricalMapping,
  suggestType,
  type ConfirmedAmount,
  type HistoricalMapping,
  type HistoricalResult,
  type LabelMaps,
  type SheetGrid,
  type SheetRows,
} from "@/lib/finance/workbook";
import { suggestMapping } from "@/lib/finance/csv";
import { buildTxnViews, isLocked } from "@/lib/finance/reconcile";
import { money, toDecimalString } from "@/lib/money";
import type { MonthKey, TransactionType } from "@/lib/finance/types";
import { TYPE_LABELS, fmtMonth } from "@/lib/format";
import {
  applyCategoryOp,
  applyDecisions,
  approvalBlockers,
  approveMonthFromPreview,
  buildOfficialModel,
  buildPreview,
  decisionInput,
  generatedQuestions,
  importGenericHistory,
  recordPreview,
  type Blocker,
  type Workspace,
} from "@/lib/reconciliation";

// ---------------------------------------------------------------------------
// 1. Inspection
// ---------------------------------------------------------------------------

export type SheetRole = "transactions" | "income" | "other_entries" | "rules" | "categories" | "skip";

export const ROLE_LABELS: Record<SheetRole, string> = {
  transactions: "Expenses (and refunds)",
  income: "Income",
  other_entries: "Other Entries (sent, received, transfers, investments)",
  rules: "Written rules or notes",
  categories: "Category list",
  skip: "Skip (summary, calculations or not needed)",
};

export interface SheetInspection {
  name: string;
  rows: number;
  shape: "table" | "text" | "empty";
  suggestedRole: SheetRole;
  /** Why the role was suggested (shown to the user). */
  reason: string;
  headers: string[];
  headerRow: number;
  /** Header signature: sheets with the same signature share one column mapping. */
  signature: string;
  summaryRows: number;
  formulaRows: number;
  dateRange: { from: string; to: string } | null;
  dateFormatNeedsChoice: boolean;
  categoryValues: string[];
  accountValues: string[];
  /** A currency mentioned in the sheet (a hint only — the profile's currency is never changed by it). */
  currencyHint: string | null;
}

const SUMMARY_NAME = /summary|dashboard|overview|total|chart|pivot|report|analysis|budget vs|calc/i;
const RULE_NAME = /rule|assumption|instruction|note|policy|guide|how to/i;
const CATEGORY_NAME = /categor|bucket list|chart of accounts/i;
const INCOME_NAME = /income|salary|earning|revenue/i;
const OTHER_NAME = /other|sent|received|transfer|investment|lend|borrow/i;
const CURRENCY_HINT = /\b(AUD|USD|INR|GBP|EUR|CAD|NZD|SGD|JPY|AED|CHF)\b|[₹£€¥]|A\$|C\$|NZ\$|S\$/;
const SYMBOL_CODES: Record<string, string> = { "₹": "INR", "£": "GBP", "€": "EUR", "¥": "JPY", A$: "AUD", C$: "CAD", NZ$: "NZD", S$: "SGD" };

/** A transaction table: the classic header test, or value-based detection of a date column and amount column(s) (e.g. "When", "Debit"). */
function tableLike(rows: string[][]): boolean {
  if (looksTabular(rows)) return true;
  if (rows.length < 3) return false;
  const m = suggestMapping(rows).mapping;
  return m.dateColumn !== null && (m.amountColumn !== null || m.debitColumn !== null || m.creditColumn !== null);
}

export function inspectWorkbook(grids: readonly SheetGrid[]): SheetInspection[] {
  return grids.map((grid) => {
    const s = sheetRows(grid);
    const nonEmpty = s.rows.filter((r) => r.some((c) => c.trim()));
    const text = nonEmpty.flat().join(" ");
    const hint = text.match(CURRENCY_HINT)?.[0] ?? null;
    const base = { name: grid.name, rows: nonEmpty.length, summaryRows: s.summaryRowIndices.size, formulaRows: grid.formulaRows.length, currencyHint: hint ? (SYMBOL_CODES[hint] ?? hint) : null };
    if (!nonEmpty.length) return { ...base, shape: "empty", suggestedRole: "skip", reason: "The sheet is empty.", headers: [], headerRow: 0, signature: "", dateRange: null, dateFormatNeedsChoice: false, categoryValues: [], accountValues: [] };
    if (!tableLike(s.rows)) {
      const role: SheetRole = CATEGORY_NAME.test(grid.name) ? "categories" : RULE_NAME.test(grid.name) ? "rules" : "skip";
      return { ...base, shape: "text", suggestedRole: role, reason: role === "skip" ? (SUMMARY_NAME.test(grid.name) ? "Looks like a summary or calculation sheet." : "No transaction table found (no date and amount columns).") : role === "rules" ? "Its name suggests written rules or notes." : "Its name suggests a category list.", headers: [], headerRow: 0, signature: "", dateRange: null, dateFormatNeedsChoice: false, categoryValues: [], accountValues: [] };
    }
    const m = suggestHistoricalMapping(s.rows);
    const sug = suggestMapping(s.rows);
    const headers = (s.rows[m.base.headerRow] ?? []).map((h) => h.trim());
    let dateRange: SheetInspection["dateRange"] = null;
    if (!sug.needs.dateFormat) {
      const probe = applyMapping(s.rows, m.base, "USD", { summaryRowIndices: s.summaryRowIndices });
      const dates = probe.rows.map((r) => r.txnDate).sort();
      if (dates.length) dateRange = { from: dates[0], to: dates.at(-1)! };
    }
    const role: SheetRole = SUMMARY_NAME.test(grid.name) ? "skip" : INCOME_NAME.test(grid.name) ? "income" : OTHER_NAME.test(grid.name) ? "other_entries" : "transactions";
    const reason = role === "skip" ? "A table, but its name suggests a summary — check before importing." : role === "income" ? "A dated table whose name suggests income." : role === "other_entries" ? "A dated table whose name suggests other money movements." : "A dated table with amounts.";
    return {
      ...base,
      shape: "table",
      suggestedRole: role,
      reason,
      headers,
      headerRow: m.base.headerRow,
      signature: headers.map((h) => h.toLowerCase()).join("|"),
      dateRange,
      dateFormatNeedsChoice: sug.needs.dateFormat,
      categoryValues: distinctValues([s], m.base.headerRow, m.categoryColumn),
      accountValues: distinctValues([s], m.base.headerRow, m.accountColumn),
    };
  });
}

// ---------------------------------------------------------------------------
// 2. Plan: roles, per-layout mappings, label maps, exclusions, confirmations
// ---------------------------------------------------------------------------

export interface LayoutMapping {
  /** Sheets sharing this header layout. */
  sheets: string[];
  mapping: HistoricalMapping;
  subcategoryColumn: number | null;
  /** The user explicitly confirmed what a positive amount means (signed amounts without a type column). */
  signConfirmed: boolean;
  /** The dates fit more than one format: the user must choose (never guessed). */
  dateFormatNeedsChoice: boolean;
  dateFormatConfirmed: boolean;
}

export interface LeftOutRow {
  sheet: string;
  /** Excel row (1-based). */
  row: number;
  reason: string;
}

export interface MigrationPlan {
  fileName: string;
  fingerprint: string;
  roles: Record<string, SheetRole>;
  layouts: LayoutMapping[];
  labels: LabelMaps;
  defaultAccountId: string;
  leftOut: LeftOutRow[];
  confirmedAmounts: ConfirmedAmount[];
}

const IMPORT_ROLES: ReadonlySet<SheetRole> = new Set(["transactions", "income", "other_entries"]);
const CATEGORY_BEARING: ReadonlySet<TransactionType> = new Set(["personal_expense", "shared_expense", "merchant_refund", "loan_interest_fees"]);

/** Suggested type for a workbook label, including the labels MoneyBhai derives for sheets without a type column. */
export function suggestTypeLabel(label: string): TransactionType | "" {
  const m = /^Money (out|in)(?: \(no category\))?(?:: (.+))?$/.exec(label);
  if (m) {
    const cat = (m[2] ?? "").toLowerCase();
    if (m[1] === "out") return /transfer|saving/.test(cat) ? "internal_transfer" : /invest/.test(cat) ? "investment" : "personal_expense";
    return /income|salary|wage|payroll|\bpay\b|earning|bonus/.test(cat) ? "income" : cat ? "merchant_refund" : "";
  }
  if (label === "Money out (income sheet)") return "";
  return suggestType(label, TYPE_LABELS);
}

/** One layout per distinct header signature among the sheets chosen for import, each with a suggested mapping. */
export function suggestLayouts(grids: readonly SheetGrid[], inspection: readonly SheetInspection[], roles: Record<string, SheetRole>): LayoutMapping[] {
  const groups = new Map<string, string[]>();
  for (const s of inspection) if (s.shape === "table" && IMPORT_ROLES.has(roles[s.name])) groups.set(s.signature, [...(groups.get(s.signature) ?? []), s.name]);
  return [...groups.values()].map((sheets) => {
    const grid = grids.find((g) => g.name === sheets[0])!;
    const rows = sheetRows(grid).rows;
    const mapping = suggestHistoricalMapping(rows);
    const headers = (rows[mapping.base.headerRow] ?? []).map((h) => h.toLowerCase());
    const sub = headers.findIndex((h) => /sub.?(category|bucket|cat)/.test(h));
    if (sub >= 0 && mapping.categoryColumn === sub) mapping.categoryColumn = headers.findIndex((h, i) => i !== sub && /categor|bucket/.test(h)) >= 0 ? headers.findIndex((h, i) => i !== sub && /categor|bucket/.test(h)) : null;
    if (mapping.categoryColumn === null) {
      const bucket = headers.findIndex((h, i) => i !== sub && /bucket|head|group/.test(h));
      if (bucket >= 0) mapping.categoryColumn = bucket;
    }
    // Value analysis rejects an amount column whose cells carry extra decimals (e.g. 53.125) or a few blanks;
    // fall back to an unambiguous header (still a suggestion the user confirms; signs are always confirmed).
    if (mapping.base.amountMode === "signed" && mapping.base.amountColumn === null && mapping.base.debitColumn === null && mapping.base.creditColumn === null) {
      const named = headers.map((h, i) => [h, i] as const).filter(([h]) => /^(amount|amt|value|spent|cost|price|expense|expenses)\b/.test(h));
      if (named.length === 1) mapping.base = { ...mapping.base, amountColumn: named[0][1], bankCategoryColumn: mapping.base.bankCategoryColumn === named[0][1] ? null : mapping.base.bankCategoryColumn };
    }
    const bankCategory = mapping.base.bankCategoryColumn ?? null;
    if (mapping.categoryColumn === null && bankCategory !== null && /categor/.test(headers[bankCategory] ?? "")) mapping.categoryColumn = bankCategory;
    if (mapping.accountColumn !== null && (mapping.accountColumn === mapping.base.descriptionColumn || /source/.test(headers[mapping.accountColumn] ?? ""))) mapping.accountColumn = null;
    if (mapping.accountColumn === null) {
      const card = headers.findIndex((h) => /^(card|paid via|via|bank|wallet|account)$/.test(h));
      if (card >= 0) mapping.accountColumn = card;
    }
    const ambiguous = sheets.some((n) => inspection.find((s) => s.name === n)?.dateFormatNeedsChoice);
    return { sheets, mapping, subcategoryColumn: sub >= 0 ? sub : null, signConfirmed: false, dateFormatNeedsChoice: ambiguous, dateFormatConfirmed: !ambiguous };
  });
}

/** Whether the layout still needs the user's decision before any row can be read. */
export function layoutNeeds(l: LayoutMapping): string[] {
  const b = l.mapping.base;
  const needs: string[] = [];
  if (b.dateColumn === null) needs.push("Choose the date column.");
  if (l.dateFormatNeedsChoice && !l.dateFormatConfirmed) needs.push("Choose the date format (the dates fit more than one).");
  if (b.descriptionColumn === null) needs.push("Choose the description column.");
  if (b.amountMode === "debit_credit" ? b.debitColumn === null && b.creditColumn === null : b.amountColumn === null) needs.push("Choose the amount column(s).");
  if (b.amountMode === "signed" && !l.mapping.signFromType && !l.signConfirmed) needs.push("Confirm what a positive amount means in these sheets.");
  if (l.mapping.signFromType && l.mapping.typeColumn === null) needs.push("Choose the type column that decides money in or out.");
  return needs;
}

const isNegativeText = (t: string) => /^\s*(-|\()/.test(t) || /\bDR\b/i.test(t);

/** Type label for a row without a type column: from its sheet's role, its direction and (in expense sheets) its category. */
function virtualType(role: SheetRole, out: boolean, category: string): string {
  if (role === "income") return out ? "Money out (income sheet)" : "Income";
  if (role === "other_entries") return out ? "Money sent" : "Money received";
  return category ? `${out ? "Money out" : "Money in"}: ${category}` : out ? "Expense" : "Money in (no category)";
}

/**
 * Copies of the layout's sheets, ready for the existing historical mapping: rows the user left out are
 * blanked; a "Category › Subcategory" column is added when a subcategory column is mapped; when the layout
 * has no type column, a type label is derived from each row's direction and its sheet's role.
 */
export function prepareLayout(grids: readonly SheetGrid[], plan: Pick<MigrationPlan, "roles" | "leftOut" | "confirmedAmounts">, layout: LayoutMapping): { sheets: SheetRows[]; mapping: HistoricalMapping } {
  const base = layout.mapping.base;
  const sources = layout.sheets.map((name) => sheetRows(grids.find((g) => g.name === name)!));
  const width = Math.max(0, ...sources.flatMap((s) => s.rows.map((r) => r.length)));
  const categoryAt = layout.subcategoryColumn !== null ? width : layout.mapping.categoryColumn;
  const typeAt = layout.mapping.typeColumn === null ? width + (layout.subcategoryColumn !== null ? 1 : 0) : layout.mapping.typeColumn;
  const sheets = sources.map((src) => {
    const role = plan.roles[src.name];
    const rows = src.rows.map((r, i) => {
      const copy = [...r];
      while (copy.length < width) copy.push("");
      if (plan.leftOut.some((x) => x.sheet === src.name && x.row === i + 1)) return copy.map(() => "");
      if (layout.subcategoryColumn !== null) {
        const cat = i === base.headerRow ? "Category › Subcategory" : (r[layout.mapping.categoryColumn ?? -1] ?? "").trim();
        const sub = i === base.headerRow ? "" : (r[layout.subcategoryColumn] ?? "").trim();
        copy[width] = i === base.headerRow ? cat : cat && sub ? `${cat} › ${sub}` : cat || sub;
      }
      if (layout.mapping.typeColumn === null) {
        let label = "";
        if (i === base.headerRow) label = "Type (from the sheet)";
        else if (i > base.headerRow && !src.summaryRowIndices.has(i)) {
          let out: boolean | null = null;
          if (base.amountMode === "debit_credit") out = (r[base.debitColumn ?? -1] ?? "").trim() ? true : (r[base.creditColumn ?? -1] ?? "").trim() ? false : null;
          else if (base.amountColumn !== null && (r[base.amountColumn] ?? "").trim()) out = isNegativeText(r[base.amountColumn]) ? base.positiveMeans === "money_in" : base.positiveMeans === "money_out";
          const cat = layout.subcategoryColumn !== null ? copy[width] : (r[layout.mapping.categoryColumn ?? -1] ?? "").trim();
          if (out !== null) label = virtualType(role, out, cat);
        }
        copy[typeAt!] = label;
      }
      return copy;
    });
    return { ...src, rows };
  });
  const mapping: HistoricalMapping = {
    ...layout.mapping,
    categoryColumn: categoryAt,
    typeColumn: typeAt,
    signFromType: layout.mapping.typeColumn !== null && layout.mapping.signFromType,
    confirmedAmounts: plan.confirmedAmounts.filter((c) => layout.sheets.includes(c.sheet)),
    // Amounts with more decimals than the currency allows are rounded half-up, exactly, with an audit trail.
    roundToCurrency: true,
  };
  return { sheets, mapping };
}

/** Distinct labels across all layouts (types, categories, accounts), with row counts. */
export function planLabels(grids: readonly SheetGrid[], plan: MigrationPlan): { types: Map<string, number>; categories: Map<string, number>; accounts: Map<string, number> } {
  const out = { types: new Map<string, number>(), categories: new Map<string, number>(), accounts: new Map<string, number>() };
  for (const l of plan.layouts) {
    if (layoutNeeds(l).length) continue;
    const { sheets, mapping } = prepareLayout(grids, plan, l);
    const h = mapping.base.headerRow;
    for (const sheet of sheets) {
      sheet.rows.slice(h + 1).forEach((r, i) => {
        if (sheet.summaryRowIndices.has(i + h + 1) || r.every((c) => !c.trim())) return;
        const add = (m: Map<string, number>, col: number | null) => {
          const v = col === null ? "" : (r[col] ?? "").trim();
          if (v) m.set(v, (m.get(v) ?? 0) + 1);
        };
        add(out.types, mapping.typeColumn);
        const t = plan.labels.types[(r[mapping.typeColumn ?? -1] ?? "").trim()];
        if (!t || CATEGORY_BEARING.has(t)) add(out.categories, mapping.categoryColumn);
        add(out.accounts, mapping.accountColumn);
      });
    }
  }
  return out;
}

export function suggestLabels(ws: Workspace, labels: ReturnType<typeof planLabels>, previous?: LabelMaps): LabelMaps {
  const pick = <T extends string>(prev: Record<string, T> | undefined, keys: Iterable<string>, suggest: (k: string) => T) => Object.fromEntries([...keys].map((k) => [k, prev && k in prev ? prev[k] : suggest(k)]));
  return {
    types: pick(previous?.types, labels.types.keys(), (k) => suggestTypeLabel(k)),
    // Only an exact name match is suggested: the user's own categories are kept unless they choose to map them.
    categories: pick(previous?.categories, labels.categories.keys(), (k) => (k.includes(" › ") ? "" : exactCategory(ws, k))),
    accounts: pick(previous?.accounts, labels.accounts.keys(), (k) => suggestAccount(k, ws.engine.accounts)),
  };
}

// ---------------------------------------------------------------------------
// 3. Dry run (nothing written): what would be imported, and every problem
// ---------------------------------------------------------------------------

export interface DryRun {
  rows: HistoricalResult["rows"];
  errors: HistoricalResult["errors"];
  summaryRows: number;
  totalsChecks: HistoricalResult["totalsChecks"];
  months: MonthKey[];
  /** Months already approved in this profile: never overwritten (their rows are not imported). */
  approvedOverlap: MonthKey[];
  /** Months reconciled from statements in this profile: the import is refused for them. */
  statementOverlap: MonthKey[];
  /** Rows whose amount is not a whole number of minor units and could not be rounded automatically — each needs attention. */
  fractional: { sheet: string; row: number; cellValue: string; artefactOf: string | null }[];
  /** Amounts rounded automatically to the currency's precision (non-blocking; each can be overridden). */
  rounded: { sheet: string; row: number; description: string; cellValue: string; amount: string; difference: string }[];
  /** Sum of all rounding differences, exact, in the currency (e.g. "0.015"). */
  roundingNet: string;
  /** Amounts the user set by hand (overrides), applied instead of the automatic rounding. */
  overridden: { sheet: string; row: number; cellValue: string; amount: string }[];
  formulaAmounts: number;
}

/** Exact sum of decimal strings (BigInt on a common scale). */
export function sumDecimals(values: readonly string[]): string {
  const scale = Math.max(0, ...values.map((v) => (v.split(".")[1] ?? "").length));
  let total = 0n;
  for (const v of values) {
    const neg = v.startsWith("-");
    const [i, f = ""] = v.replace(/^[-+]/, "").split(".");
    const n = BigInt(i + f.padEnd(scale, "0"));
    total += neg ? -n : n;
  }
  const neg = total < 0n;
  const digits = (neg ? -total : total).toString().padStart(scale + 1, "0");
  const text = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, "") : digits;
  return `${neg && text !== "0" ? "-" : ""}${text || "0"}`;
}

export function dryRun(ws: Workspace, grids: readonly SheetGrid[], plan: MigrationPlan): DryRun {
  const rows: DryRun["rows"] = [];
  const errors: DryRun["errors"] = [];
  const totalsChecks: DryRun["totalsChecks"] = [];
  let summaryRows = 0;
  for (const l of plan.layouts) {
    if (layoutNeeds(l).length) continue;
    const { sheets, mapping } = prepareLayout(grids, plan, l);
    const r = applyHistoricalMapping(sheets, mapping, plan.labels, { defaultAccountId: plan.defaultAccountId, accounts: ws.engine.accounts });
    rows.push(...r.rows);
    errors.push(...r.errors);
    totalsChecks.push(...r.totalsChecks);
    summaryRows += r.summaryRows;
  }
  const months = [...new Set(rows.map((r) => r.txnDate.slice(0, 7)))].sort();
  const fractional = errors
    .filter((e) => /not a whole number of/.test(e.message))
    .map((e) => ({ sheet: e.sheet, row: e.excelRow ?? 0, cellValue: /Amount (\S+)/.exec(e.message)?.[1] ?? "", artefactOf: /artefact of (\S+?)\)/.exec(e.message)?.[1] ?? null }));
  return {
    rows,
    errors,
    summaryRows,
    totalsChecks,
    months,
    approvedOverlap: months.filter((m) => isLocked(ws.engine, m)),
    statementOverlap: months.filter((m) => ws.months[m] && ws.months[m].kind !== "historical_workbook" && !isLocked(ws.engine, m)),
    fractional,
    rounded: rows.filter((r) => r.amountRounding).map((r) => ({ sheet: r.sheet, row: r.excelRow ?? 0, description: r.description, ...r.amountRounding! })),
    roundingNet: sumDecimals(rows.flatMap((r) => (r.amountRounding ? [r.amountRounding.difference] : []))),
    overridden: rows.filter((r) => r.amountConfirmation).map((r) => ({ sheet: r.sheet, row: r.excelRow ?? 0, cellValue: r.amountConfirmation!.cellValue, amount: r.amountConfirmation!.amount })),
    formulaAmounts: rows.filter((r) => r.amountFormula).length,
  };
}

// ---------------------------------------------------------------------------
// 4. Categories: preserve, map, create, nest — previewed before anything changes
// ---------------------------------------------------------------------------

export interface CategoryChoice {
  label: string;
  count: number;
  /** "existing": use targetId; "create": create a new category (optionally under a parent). */
  action: "existing" | "create";
  targetId: string;
  name: string;
  parentId: string | null;
  /** A parent to create first (when the parent itself is new). */
  parentName: string | null;
  definition: string;
}

const exactCategory = (ws: Workspace, name: string) => ws.engine.categories.find((c) => !c.archived && !ws.categoryMeta[c.id]?.parentId && c.name.toLowerCase() === name.trim().toLowerCase())?.id ?? "";

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "category";

export function proposeCategories(ws: Workspace, labels: Map<string, number>, maps: LabelMaps, definitions: Record<string, string> = {}): CategoryChoice[] {
  return [...labels.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([label, count]) => {
    const [parentLabel, sub] = label.includes(" › ") ? label.split(" › ") : [null, label];
    const mapped = maps.categories[label];
    if (mapped) return { label, count, action: "existing", targetId: mapped, name: label, parentId: null, parentName: null, definition: "" };
    const parentId = parentLabel ? exactCategory(ws, parentLabel) || null : null;
    // Already migrated before (e.g. a second import of the same workbook): reuse the subcategory.
    const child = parentId ? ws.engine.categories.find((x) => !x.archived && ws.categoryMeta[x.id]?.parentId === parentId && [sub.toLowerCase(), `${sub} (${parentLabel})`.toLowerCase()].includes(x.name.toLowerCase())) : null;
    if (child) return { label, count, action: "existing", targetId: child.id, name: label, parentId: null, parentName: null, definition: "" };
    return { label, count, action: "create", targetId: "", name: sub, parentId, parentName: parentLabel && !parentId ? parentLabel : null, definition: definitions[label] ?? definitions[sub] ?? "" };
  });
}

/**
 * The name a new category will get: its own name, unless that name is already used by another category
 * (names are unique in MoneyBhai) — then "Name (Parent)" for a subcategory, or "Name (imported)".
 */
export function plannedCategoryName(ws: Workspace, c: Pick<CategoryChoice, "name" | "parentId" | "parentName">): string {
  const parent = c.parentName ?? (c.parentId ? ws.engine.categories.find((x) => x.id === c.parentId)?.name ?? null : null);
  // A parent still to be created is a new id, so any existing category with this name is elsewhere.
  const eventualParent = c.parentId ?? (c.parentName ? "\u0000new" : null);
  const taken = (n: string) => ws.engine.categories.some((x) => !x.archived && x.name.toLowerCase() === n.toLowerCase() && (ws.categoryMeta[x.id]?.parentId ?? null) !== eventualParent);
  if (!taken(c.name.trim())) return c.name.trim();
  return parent ? `${c.name.trim()} (${parent})` : `${c.name.trim()} (imported)`;
}

/** Create the chosen categories (parents first) with stable ids, and return the label → category id map. */
export function applyCategoryChoices(ws0: Workspace, choices: readonly CategoryChoice[], statement: string, now: Date = new Date()): { ws: Workspace; categories: Record<string, string>; created: string[] } {
  let ws = ws0;
  const created: string[] = [];
  const idFor = (name: string, parent: string | null) => {
    const base = slug(parent ? `${parent}-${name}` : name);
    let id = base;
    for (let n = 2; ws.engine.categories.some((c) => c.id === id); n++) id = `${base}-${n}`;
    return id;
  };
  const byName = (name: string) => ws.engine.categories.find((c) => !c.archived && c.name.toLowerCase() === name.toLowerCase());
  const map: Record<string, string> = {};
  for (const c of choices) {
    if (c.action === "existing") {
      if (!ws.engine.categories.some((x) => x.id === c.targetId)) throw new Error(`Choose an existing category for “${c.label}”.`);
      map[c.label] = c.targetId;
      continue;
    }
    let parentId = c.parentId;
    if (!parentId && c.parentName) {
      const existing = byName(c.parentName);
      if (existing) parentId = existing.id;
      else {
        parentId = idFor(c.parentName, null);
        ws = applyCategoryOp(ws, { op: "add", id: parentId, name: c.parentName, description: "", parentId: null, userStatement: statement }, now);
        created.push(c.parentName);
      }
    }
    const planned = plannedCategoryName(ws, { name: c.name, parentId, parentName: null });
    const same = ws.engine.categories.find((x) => !x.archived && [c.name.toLowerCase(), planned.toLowerCase()].includes(x.name.toLowerCase()) && (ws.categoryMeta[x.id]?.parentId ?? null) === parentId);
    if (same) {
      map[c.label] = same.id;
      continue;
    }
    const name = plannedCategoryName(ws, { name: c.name, parentId, parentName: null });
    const id = idFor(c.name, parentId);
    ws = applyCategoryOp(ws, { op: "add", id, name, description: c.definition, parentId, userStatement: statement }, now);
    created.push(parentId ? `${ws.engine.categories.find((x) => x.id === parentId)?.name} › ${name}` : name);
    map[c.label] = id;
  }
  return { ws, categories: map, created };
}

/** Create accounts the user chose to add for workbook account labels (base currency). */
export function applyAccountChoices(ws: Workspace, create: readonly string[], statement: string, now: Date = new Date()): { ws: Workspace; accounts: Record<string, string> } {
  const map: Record<string, string> = {};
  let next = ws;
  for (const label of create) {
    let id = slug(label);
    for (let n = 2; next.engine.accounts.some((a) => a.id === id); n++) id = `${slug(label)}-${n}`;
    next = applyDecisions(next, [decisionInput.parse({ kind: "add_account", account: { id, alias: label, kind: "bank", currency: next.engine.profile.baseCurrency, institution: null, last4: null, documentTypes: [], requiresStatements: false, note: "Created from a historical workbook label." }, userStatement: statement })], now).ws;
    map[label] = id;
  }
  return { ws: next, accounts: map };
}

// ---------------------------------------------------------------------------
// 5. Import as draft historical months (the existing backend), one call per layout
// ---------------------------------------------------------------------------

export function importPlan(ws0: Workspace, grids: readonly SheetGrid[], plan: MigrationPlan, statement: string, now: Date = new Date()): { ws: Workspace; imported: number; months: MonthKey[]; notes: string[] } {
  const check = dryRun(ws0, grids, plan);
  if (check.errors.length) throw new Error(`${check.errors.length} row(s) still need attention; nothing was imported.`);
  if (check.statementOverlap.length) throw new Error(`${check.statementOverlap.map((m) => fmtMonth(m)).join(", ")} already ${check.statementOverlap.length === 1 ? "has" : "have"} a statement-based reconciliation in this profile. Leave those rows out, or finish that month first.`);
  let ws = ws0;
  let imported = 0;
  const months = new Set<MonthKey>();
  const notes: string[] = [];
  const full = `${statement}${plan.leftOut.length ? ` Rows left out: ${plan.leftOut.map((x) => `“${x.sheet}” row ${x.row} (${x.reason})`).join("; ")}.` : ""}`;
  for (const l of plan.layouts) {
    const { sheets, mapping } = prepareLayout(grids, plan, l);
    if (!sheets.length) continue;
    const open = applyHistoricalMapping(sheets, mapping, plan.labels, { defaultAccountId: plan.defaultAccountId, accounts: ws.engine.accounts }).rows.filter((r) => !isLocked(ws.engine, r.txnDate.slice(0, 7)));
    if (!open.length) {
      notes.push(`${l.sheets.map((x) => `“${x}”`).join(", ")}: every row is in a month that is already approved — those records are unchanged. Use a revision to change an approved month.`);
      continue;
    }
    const out = importGenericHistory(ws, { fileName: plan.fileName, fingerprint: plan.fingerprint, sheets, mapping, labels: plan.labels, defaultAccountId: plan.defaultAccountId, userStatement: full, now });
    ws = out.ws;
    imported += out.imported;
    out.months.forEach((m) => months.add(m.month));
    notes.push(...out.errors);
  }
  if (!imported) notes.push("No new rows were imported: these sheets were imported before (duplicates are never added twice), or every row is in an approved month.");
  return { ws, imported, months: [...months].sort(), notes };
}

// ---------------------------------------------------------------------------
// 6. Review and explicit batch approval of historical months
// ---------------------------------------------------------------------------

export interface HistoricalMonthReview {
  month: MonthKey;
  approved: boolean;
  transactions: number;
  ready: boolean;
  open: string[];
  /** Each open item with its exact failure and where to resolve it. */
  blockers: Blocker[];
  totals: ReturnType<typeof buildPreview>["totals"];
  categories: { name: string; totalMinor: number }[];
}

export function historicalMonths(ws: Workspace, now: Date = new Date()): HistoricalMonthReview[] {
  return Object.values(ws.months)
    .filter((s) => s.kind === "historical_workbook")
    .map((s) => {
      const approved = isLocked(ws.engine, s.month);
      const p = buildPreview(ws, s.month, now);
      // Every specific blocker of this month (the same ones the preview shows), never a summary count only.
      const blockers = approved ? [] : approvalBlockers(ws, s.month, p);
      return {
        month: s.month,
        approved,
        transactions: ws.engine.transactions.filter((t) => t.txnDate.startsWith(s.month)).length,
        ready: approved || (p.readyForApproval && blockers.length === 0),
        open: blockers.map((b) => `${b.title}${b.expected !== null ? ` (expected ${b.expected}, actual ${b.actual})` : ""}`),
        blockers,
        totals: p.totals,
        categories: p.categoryTotals.map((c) => ({ name: c.name, totalMinor: c.totalMinor })),
      };
    })
    .sort((a, b) => a.month.localeCompare(b.month));
}

/** Housing rows in draft historical months that still need the user's personal amount. */
export function historicalHousingRows(ws: Workspace, months: readonly MonthKey[]): { month: MonthKey; txnId: string; description: string; date: string; amountMinor: number }[] {
  return months.flatMap((month) =>
    generatedQuestions(ws, month)
      .filter((q) => q.kind === "housing_confirm" || q.kind === "housing_share")
      .flatMap((q) => q.txnIds)
      .map((id) => ws.engine.transactions.find((t) => t.id === id)!)
      .filter(Boolean)
      .map((t) => ({ month, txnId: t.id, description: t.description, date: t.txnDate, amountMinor: t.amountMinor })),
  );
}

/** The user confirms that each listed housing row's recorded amount was their personal amount (explicit, row by row). */
export function confirmHistoricalHousing(ws: Workspace, txnIds: readonly string[], statement: string, now: Date = new Date()): Workspace {
  const cur = ws.engine.profile.baseCurrency;
  const decisions = txnIds.map((id) => {
    const t = ws.engine.transactions.find((x) => x.id === id);
    if (!t) throw new Error("Unknown transaction.");
    return decisionInput.parse({ kind: "housing_share", txnId: id, personalShare: toDecimalString(money(Math.abs(t.amountMinor), cur)), userStatement: `${statement} (${t.description}, ${t.txnDate})` });
  });
  return decisions.length ? applyDecisions(ws, decisions, now).ws : ws;
}

/** Approve the named historical months with the user's explicit words; each month's preview is shown (recorded) and hash-bound. */
export function approveHistoricalMonths(ws0: Workspace, months: readonly MonthKey[], userStatement: string, now: Date = new Date()): Workspace {
  let ws = ws0;
  for (const month of [...months].sort()) {
    if (ws.months[month]?.kind !== "historical_workbook") throw new Error(`${fmtMonth(month)} is not an imported historical month.`);
    const p = buildPreview(ws, month, now);
    const blockers = approvalBlockers(ws, month, p);
    if (!p.readyForApproval || blockers.length) throw new Error(`${fmtMonth(month)} still has ${blockers.length || "open"} open item(s)${blockers.length ? `: ${blockers.slice(0, 3).map((b) => b.title).join("; ")}` : ""}. Resolve them first.`);
    ws = approveMonthFromPreview(recordPreview(ws, p), month, { previewHash: p.hash, userStatement, now });
  }
  return ws;
}

/** The month after the latest approved month (the next one to reconcile from statements). */
export function nextMonthAfterHistory(ws: Workspace): MonthKey | null {
  const approved = Object.keys(ws.engine.closures).filter((m) => isLocked(ws.engine, m)).sort();
  const last = approved.at(-1);
  if (!last) return null;
  const [y, m] = last.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// 7. Learning: written rules and recurring classification patterns (proposals only)
// ---------------------------------------------------------------------------

export interface WrittenRule {
  sheet: string;
  row: number;
  text: string;
  /** A structured reading, only when the text plainly says "<pattern> → <existing category>". */
  structured: { pattern: string; categoryId: string } | null;
}

const RULE_SPLIT = /^(?:anything (?:from|at)\s+)?(.+?)\s*(?:->|→|=>|=|:|\bis\b|\bare\b|\bgoes to\b|\bgo to\b|\bbelongs? (?:to|in)\b)\s*(.+?)\.?$/i;

export function extractWrittenRules(grids: readonly SheetGrid[], sheets: readonly string[], ws: Workspace, categoryByLabel: Record<string, string> = {}): WrittenRule[] {
  const resolve = (name: string) => {
    const n = name.trim().toLowerCase().replace(/^(the|my)\s+/, "");
    const viaMap = Object.entries(categoryByLabel).find(([label]) => label.toLowerCase() === n || label.toLowerCase().split(" › ").at(-1) === n)?.[1];
    return viaMap ?? ws.engine.categories.find((c) => !c.archived && c.name.toLowerCase() === n)?.id ?? null;
  };
  const out: WrittenRule[] = [];
  for (const name of sheets) {
    const s = sheetRows(grids.find((g) => g.name === name)!);
    s.rows.forEach((r, i) => {
      const text = r.map((c) => c.trim()).filter(Boolean).join(" — ");
      if (text.length < 4 || text.length > 300 || s.summaryRowIndices.has(i)) return;
      let structured: WrittenRule["structured"] = null;
      const m = RULE_SPLIT.exec(r.find((c) => c.trim())?.trim() ?? "");
      if (m && !/\b(unless|except|but|sometimes|usually|if)\b/i.test(text)) {
        const categoryId = resolve(m[2]);
        const pattern = normaliseMerchant(m[1]).split(" ").slice(0, 3).join(" ");
        if (categoryId && pattern.length >= 3) structured = { pattern, categoryId };
      }
      out.push({ sheet: name, row: i + 1, text, structured });
    });
  }
  return out;
}

export interface PatternProposal {
  pattern: string;
  direction: "money_out" | "money_in";
  type: TransactionType;
  categoryId: string | null;
  support: number;
  total: number;
  /** Share of this pattern's records with the proposed classification (0–100). */
  consistency: number;
  conflicts: { type: TransactionType; categoryId: string | null; count: number }[];
  examples: string[];
}

/** Types a reusable rule may set. Person-to-person, transfers, reimbursements, shared or excluded items are never learned. */
const LEARNABLE: ReadonlySet<TransactionType> = new Set(["personal_expense", "merchant_refund", "income", "investment", "cash_withdrawal", "loan_interest_fees", "cashback_reward"]);
const GENERIC = new Set(["THE", "PAYMENT", "PAYMENTS", "UPI", "POS", "CARD", "ONLINE", "PURCHASE", "DEBIT", "CREDIT", "TRANSFER", "BILL", "CAFE", "SHOP", "STORE", "MARKET", "RESTAURANT", "FOOD", "TAXI", "RENT", "SALARY", "REFUND", "ORDER", "TO", "FROM", "FOR", "AND", "WITH", "PAID", "PAY", "NEFT", "IMPS", "ACH", "DIRECT", "DEPOSIT", "WITHDRAWAL", "ATM", "INTEREST", "FEE", "FEES", "CHARGE", "MONTHLY", "SUBSCRIPTION", "MY", "FOR", "MISC", "OTHER", "SENT", "RECEIVED", "CASH"]);

function patternOf(descriptions: readonly string[]): string {
  const tokens = descriptions.map((d) => normaliseMerchant(d).split(" ").filter((t) => /[A-Z]/.test(t)));
  const first = tokens[0]?.[0] ?? "";
  if (first.length >= 4 && !GENERIC.has(first) && tokens.every((t) => t[0] === first)) return first;
  const common: string[] = [];
  for (let i = 0; i < Math.min(...tokens.map((t) => t.length)); i++) {
    if (tokens.every((t) => t[i] === tokens[0][i])) common.push(tokens[0][i]);
    else break;
  }
  return common.join(" ");
}

/**
 * Recurring patterns in APPROVED historical records (or, for category-only migration, the user's mapped rows):
 * grouped by the first distinctive word of the merchant, proposed only with at least `minSupport` records,
 * a learnable type and at least `minConsistency` percent agreement. Nothing is activated here.
 */
export function learnPatterns(records: readonly { description: string; type: TransactionType; categoryId: string | null; amountMinor: number; personalShare?: boolean }[], opts: { minSupport?: number; minConsistency?: number } = {}): PatternProposal[] {
  const minSupport = opts.minSupport ?? 2;
  const minConsistency = opts.minConsistency ?? 80;
  const groups = new Map<string, typeof records[number][]>();
  for (const r of records) {
    const first = normaliseMerchant(r.description).split(" ").find((t) => /[A-Z]/.test(t)) ?? "";
    if (!first) continue;
    const key = `${GENERIC.has(first) ? normaliseMerchant(r.description).split(" ").slice(0, 3).join(" ") : first}|${r.amountMinor < 0 ? "out" : "in"}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: PatternProposal[] = [];
  for (const [key, list] of groups) {
    const counts = new Map<string, { type: TransactionType; categoryId: string | null; count: number }>();
    for (const r of list) {
      const k = `${r.type}|${r.categoryId ?? ""}`;
      counts.set(k, { type: r.type, categoryId: r.categoryId, count: (counts.get(k)?.count ?? 0) + 1 });
    }
    const ranked = [...counts.values()].sort((a, b) => b.count - a.count);
    const top = ranked[0];
    const consistency = Math.round((top.count * 100) / list.length);
    if (top.count < minSupport || consistency < minConsistency || !LEARNABLE.has(top.type)) continue;
    if (list.some((r) => r.personalShare)) continue;
    const pattern = patternOf(list.filter((r) => r.type === top.type && r.categoryId === top.categoryId).map((r) => r.description));
    if (pattern.length < 3) continue;
    out.push({ pattern, direction: key.endsWith("|out") ? "money_out" : "money_in", type: top.type, categoryId: top.categoryId, support: top.count, total: list.length, consistency, conflicts: ranked.slice(1), examples: [...new Set(list.map((r) => r.description))].slice(0, 3) });
  }
  return out.sort((a, b) => b.support - a.support || a.pattern.localeCompare(b.pattern));
}

/** Approved historical entries as learning records (only months the user approved). */
export function approvedHistoricalRecords(ws: Workspace): Parameters<typeof learnPatterns>[0] {
  const historical = new Set(Object.values(ws.months).filter((s) => s.kind === "historical_workbook").map((s) => s.month));
  return buildOfficialModel(ws).months.filter((m) => historical.has(m.month)).flatMap((m) => m.entries.map((e) => ({ description: e.description, type: e.type, categoryId: e.categoryId, amountMinor: e.baseAmountMinor, personalShare: e.personalShareMinor !== null })));
}

export const LEARNED_PREFIX = "Learned from history";
export const IMPORTED_PREFIX = "Imported rule";

export interface RuleConflict {
  /** The explicit rule that would take precedence. */
  name: string;
  type: TransactionType;
  categoryId: string | null;
  source: "existing_rule" | "written_rule_in_this_import";
}

/**
 * Explicit rules a proposed pattern conflicts with: they match the pattern's historical examples (or its text)
 * and classify differently. An explicit rule always wins over a learned one, so the user sees this before approving.
 */
export function patternConflicts(ws: Workspace, p: Pick<PatternProposal, "pattern" | "direction" | "type" | "categoryId" | "examples">, written: readonly { pattern: string; categoryId: string }[] = []): RuleConflict[] {
  const samples = [p.pattern, ...p.examples];
  const differs = (type: TransactionType, categoryId: string | null) => type !== p.type || (categoryId ?? null) !== (p.categoryId ?? null);
  const out: RuleConflict[] = [];
  for (const r of ws.engine.rules) {
    if (!r.active || r.tier === "learned") continue;
    const c = r.conditions;
    if (c.direction && c.direction !== p.direction) continue;
    if (!c.descriptionContains && !c.merchantEquals) continue;
    const hit = samples.some((d) => (c.descriptionContains ? d.toUpperCase().includes(c.descriptionContains.toUpperCase()) : true) && (c.merchantEquals ? normaliseMerchant(d) === c.merchantEquals : true));
    if (hit && differs(r.action.type, r.action.categoryId)) out.push({ name: r.name, type: r.action.type, categoryId: r.action.categoryId, source: "existing_rule" });
  }
  if (p.direction === "money_out") {
    for (const w of written) {
      if (samples.some((d) => d.toUpperCase().includes(w.pattern.toUpperCase())) && differs("personal_expense", w.categoryId)) out.push({ name: `description contains “${w.pattern}”`, type: "personal_expense", categoryId: w.categoryId, source: "written_rule_in_this_import" });
    }
  }
  return out;
}

/** The add_rule decision for an approved pattern (the user may have edited it). Learned tier: below every explicit rule. */
export function patternRuleDecision(p: Pick<PatternProposal, "pattern" | "direction" | "type" | "categoryId">, incomeSourceId: string | null, effectiveFrom: MonthKey, cats: Workspace["engine"]["categories"]) {
  const cat = cats.find((c) => c.id === p.categoryId)?.name;
  const text = `${LEARNED_PREFIX}: description contains “${p.pattern}” (${p.direction === "money_out" ? "money out" : "money in"}) → ${TYPE_LABELS[p.type]}${cat ? ` / ${cat}` : ""}`;
  return decisionInput.parse({
    kind: "add_rule",
    rule: { text, userStatement: `Approved in MoneyBhai historical migration: ${text}.`, structured: { name: text.slice(0, 120), conditions: { descriptionContains: p.pattern, direction: p.direction }, action: { type: p.type, categoryId: p.categoryId, incomeSourceId }, priority: 100, effectiveFrom, tier: "learned" } },
  });
}

export function writtenRuleDecision(r: WrittenRule, edited: { text: string; structured: { pattern: string; categoryId: string } | null }, effectiveFrom: MonthKey, cats: Workspace["engine"]["categories"]) {
  const s = edited.structured;
  const text = s ? `${IMPORTED_PREFIX}: description contains “${s.pattern}” → ${cats.find((c) => c.id === s.categoryId)?.name ?? s.categoryId} (from “${r.sheet}” row ${r.row})` : `${IMPORTED_PREFIX} (guidance, from “${r.sheet}” row ${r.row}): ${edited.text}`;
  return decisionInput.parse({
    kind: "add_rule",
    rule: { text, userStatement: `Approved in MoneyBhai historical migration: ${edited.text}`, structured: s ? { name: text.slice(0, 120), conditions: { descriptionContains: s.pattern, direction: "money_out" }, action: { type: "personal_expense", categoryId: s.categoryId, incomeSourceId: null }, priority: 90, effectiveFrom } : null },
  });
}

// ---------------------------------------------------------------------------
// 8. Next month: where each classification came from
// ---------------------------------------------------------------------------

export interface ClassificationSources {
  /** A rule the user approved from a written rule in the imported workbook. */
  importedRule: number;
  /** A rule the user approved from a recurring historical pattern. */
  learnedPattern: number;
  /** Other rules the user created. */
  otherUserRule: number;
  /** MoneyBhai's memory of exact merchants from approved months (existing, generic behaviour). */
  merchantMemory: number;
  /** Generic deterministic rules and profile policies (transfers, card repayments, known merchants, income keywords…). */
  generic: number;
  /** The user's own decision on the transaction. */
  yourDecision: number;
  aiSuggestion: number;
  /** Still open: needs the user. */
  needsYou: number;
  total: number;
}

export function classificationSources(ws: Workspace, month: MonthKey): ClassificationSources {
  const out: ClassificationSources = { importedRule: 0, learnedPattern: 0, otherUserRule: 0, merchantMemory: 0, generic: 0, yourDecision: 0, aiSuggestion: 0, needsYou: 0, total: 0 };
  const rules = new Map(ws.engine.rules.map((r) => [r.id, r]));
  for (const v of buildTxnViews(ws.engine).filter((x) => x.month === month)) {
    out.total++;
    const c = v.classification;
    if (v.effectiveType === "pending" || c.source === "pending") out.needsYou++;
    else if (c.source === "user_rule") {
      const rule = c.ruleId ? rules.get(c.ruleId) : undefined;
      if (rule?.tier === "learned") out.learnedPattern++;
      else if (rule?.name.startsWith(IMPORTED_PREFIX)) out.importedRule++;
      else out.otherUserRule++;
    } else if (c.source === "merchant_rule" && c.reason.startsWith("Learned from your approved history")) out.merchantMemory++;
    else if (c.source === "correction" || c.source === "monthly_adjustment") out.yourDecision++;
    else if (c.source === "ai_suggestion") out.aiSuggestion++;
    else out.generic++;
  }
  return out;
}
