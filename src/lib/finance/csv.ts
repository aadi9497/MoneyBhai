/**
 * Local CSV statement parsing and column mapping. Runs in the browser — the
 * original file never leaves the device. Deterministic; never guesses dates or
 * amounts: anything it cannot read exactly is reported as a row error.
 */
import Papa from "papaparse";
import { parseStatementDate } from "@/lib/dates";
import { isCurrencyCode, parseDecimalAmount } from "@/lib/money";
import {
  cleanAmountText,
  dataRows,
  detectHeaderRow,
  directionOf,
  inferSign,
  mappingFromRoles,
  normaliseHeaders,
  profileColumns,
  recommendDateFormat,
  suggestRoles,
  type ColumnProfile,
  type ColumnRole,
  type SignInference,
} from "./columns";
import { normaliseMerchant } from "./normalise";
import type { ColumnMapping } from "./types";

export { detectDateFormats, detectHeaderRow } from "./columns";

export const MAX_CSV_BYTES = 5 * 1024 * 1024;
export const MAX_CSV_ROWS = 20_000;

export interface ParsedCsv {
  rows: string[][];
  delimiter: string;
}

const DELIMITERS = [",", ";", "\t", "|"] as const;

/**
 * Parse CSV text. The delimiter is chosen by consistency: the one giving the
 * most rows with the same (multi-column) width wins, so metadata lines above
 * the table do not confuse detection. Quoted fields are handled by Papa Parse.
 */
export function parseCsvText(text: string): ParsedCsv {
  if (text.length > MAX_CSV_BYTES) throw new Error("This file is larger than 5 MB. Split it into smaller statements.");
  const clean = text.replace(/^\uFEFF/, "");
  let best: ParsedCsv | null = null;
  let bestScore = -1;
  for (const delimiter of DELIMITERS) {
    const result = Papa.parse<string[]>(clean, { delimiter, skipEmptyLines: "greedy" });
    const rows = result.data.map((row) => row.map((cell) => (cell ?? "").trim()));
    const widths = new Map<number, number>();
    for (const r of rows) {
      const w = r.filter(Boolean).length;
      if (w >= 2) widths.set(w, (widths.get(w) ?? 0) + 1);
    }
    const score = Math.max(0, ...[...widths].map(([w, n]) => n * Math.min(w, 8)));
    if (score > bestScore) {
      bestScore = score;
      best = { rows, delimiter };
    }
  }
  if (!best || best.rows.length === 0) throw new Error("The file is empty.");
  if (best.rows.length > MAX_CSV_ROWS) throw new Error(`The file has more than ${MAX_CSV_ROWS} rows.`);
  return best;
}

export interface SuggestOptions {
  /** Profile country — informs (never decides) ambiguous date formats. */
  country?: string;
  /** Account type — informs (never decides) the sign of unsigned amounts. */
  accountKind?: string;
  summaryRowIndices?: ReadonlySet<number>;
}

export interface MappingSuggestion {
  mapping: ColumnMapping;
  headers: string[];
  columns: ColumnProfile[];
  roles: ColumnRole[];
  /** Human-readable problems that need the user's attention before importing. */
  warnings: string[];
  dateFormatCandidates: import("@/lib/dates").StatementDateFormat[];
  dateFormatReason: string | null;
  sign: SignInference | null;
  /** Decisions the user must make explicitly before import. */
  needs: { dateFormat: boolean; sign: boolean; postingDate: boolean };
}

/** Amount evidence is compared in a 3-decimal unit so 0-, 2- and 3-decimal currencies all parse. */
const evidenceAmount = (text: string, decimalSeparator: "." | ",") => {
  if (!text.trim()) return null;
  const parsed = parseDecimalAmount(cleanAmountText(text).text, "KWD", { decimalSeparator });
  return parsed.ok ? parsed.amountMinor : null;
};

/** Recommend a column mapping from the headers AND the values. The user reviews every part of it. */
export function suggestMapping(rows: string[][], options: SuggestOptions = {}): MappingSuggestion {
  const headerRow = detectHeaderRow(rows);
  const headers = rows[headerRow] ?? [];
  const data = dataRows(rows, headerRow, options.summaryRowIndices).filter((r) => !isSummaryRow(r, null, null));
  const columns = profileColumns(headers, data);
  const roles = suggestRoles(columns);
  const warnings: string[] = [];

  const dateCols = roles.flatMap((r, i) => (r === "date" || r === "posting_date" ? [columns[i]] : []));
  const candidates = dateCols.length ? dateCols.map((c) => c.dateFormats).reduce((a, b) => a.filter((f) => b.includes(f))) : [];
  const recommended = recommendDateFormat(candidates, options.country);

  const amountSamples = data.flatMap((r) => roles.flatMap((role, i) => (role === "amount" || role === "debit" || role === "credit" || role === "balance" ? [cleanAmountText(r[i] ?? "").text] : []))).filter(Boolean).slice(0, 300);
  const decimalSeparator: "." | "," = amountSamples.some((v) => /,\d{2}\)?$/.test(v)) && !amountSamples.some((v) => /\.\d{2}\)?$/.test(v)) ? "," : ".";

  const mapping = mappingFromRoles(roles, { headerRow, dateFormat: recommended?.format ?? "YYYY-MM-DD", positiveMeans: "money_in", decimalSeparator, postingDateIsTransactionDate: false }, columns);
  mapping.headers = normaliseHeaders(headers);

  let sign: SignInference | null = null;
  if (mapping.amountMode === "signed" && mapping.amountColumn !== null) {
    const at = (r: string[], c: number | null | undefined) => (c === null || c === undefined ? "" : (r[c] ?? ""));
    sign = inferSign(
      data.map((r) => ({
        amount: evidenceAmount(at(r, mapping.amountColumn), decimalSeparator),
        balance: evidenceAmount(at(r, mapping.balanceColumn), decimalSeparator),
        direction: directionOf(at(r, mapping.directionColumn)),
        bankType: at(r, mapping.bankTypeColumn),
        description: at(r, mapping.descriptionColumn),
      })),
      options.accountKind,
    );
    mapping.positiveMeans = sign.positiveMeans;
  }

  if (dateCols.length === 0) warnings.push("No column contains dates. Choose the transaction or posting date column.");
  else if (candidates.length === 0) warnings.push("The date columns do not share one supported date format. Check the date columns.");
  if (mapping.descriptionColumn === null) warnings.push("Choose the column that contains the description.");
  if (mapping.amountColumn === null && (mapping.debitColumn === null || mapping.creditColumn === null)) warnings.push("Choose the amount column(s).");

  return {
    mapping,
    headers,
    columns,
    roles,
    warnings,
    dateFormatCandidates: candidates,
    dateFormatReason: recommended?.reason ?? null,
    sign,
    needs: {
      dateFormat: candidates.length > 1,
      sign: sign !== null && !sign.certain,
      postingDate: mapping.dateColumn === null && mapping.postingDateColumn !== null,
    },
  };
}

/**
 * A saved mapping is reused only when the file has the same header structure
 * AND its values read cleanly with it (and agree with any hard sign evidence).
 */
export function checkSavedMapping(
  saved: ColumnMapping | undefined,
  rows: string[][],
  currency: string,
  options: SuggestOptions = {},
): { ok: true; mapping: ColumnMapping } | { ok: false; reason: string } {
  if (!saved) return { ok: false, reason: "No saved mapping for this account." };
  if (!saved.headers?.length) return { ok: false, reason: "The saved mapping was not confirmed against a header row." };
  const headerRow = detectHeaderRow(rows);
  const headers = normaliseHeaders(rows[headerRow] ?? []);
  if (headers.join("|") !== saved.headers.join("|")) return { ok: false, reason: "This file's columns differ from the saved mapping." };
  const mapping = { ...saved, headerRow };
  const result = applyMapping(rows, mapping, currency, { summaryRowIndices: options.summaryRowIndices });
  if (result.rows.length === 0 || result.errors.length > 0) return { ok: false, reason: "Some values do not read correctly with the saved mapping." };
  if (mapping.amountMode === "signed") {
    const fresh = suggestMapping(rows, options);
    if (fresh.sign?.certain && fresh.sign.positiveMeans !== mapping.positiveMeans) return { ok: false, reason: "The amounts in this file use the opposite sign convention." };
  }
  return { ok: true, mapping };
}

export interface DraftRow {
  /** 1-based data row number (header excluded). */
  rowRef: number;
  txnDate: string;
  postingDate: string | null;
  /** Value date, when the statement has one (evidence only; never the transaction date). */
  valueDate?: string | null;
  dateUncertain: boolean;
  description: string;
  merchant: string;
  amountMinor: number;
  currency: string;
  reference: string | null;
  balanceMinor: number | null;
  /** Which statement date became txnDate. */
  dateSource?: "transaction" | "posting";
  /** Bank-provided details, verbatim (for classification in Correction 3). */
  bankType?: string | null;
  bankCategory?: string | null;
  memo?: string | null;
  /** Historical workbooks: the user's own classification. */
  hint?: import("./types").ClassificationHint | null;
  /** Historical workbooks: the user's recorded personal share of a housing bill. */
  personalShareMinor?: number | null;
  /** Provenance: where in the document the row came from and how it was extracted. */
  sourceRef?: string | null;
  extractionMethod?: string | null;
}

const SUMMARY_WORDS = "grand\\s+total|sub-?\\s?totals?|totals?|sum|net\\s+total|opening\\s+balance|closing\\s+balance|balance\\s+(?:b\\/f|c\\/f|brought\\s+forward|carried\\s+forward)";
/** A cell that is only a totals label, e.g. "Total" or "Closing balance:". */
export const SUMMARY_LABEL = new RegExp(`^\\s*(?:${SUMMARY_WORDS})\\s*:?\\s*$`, "i");
const SUMMARY_PREFIX = new RegExp(`^\\s*(?:${SUMMARY_WORDS})\\b`, "i");

/** Totals, subtotals and balance lines are not transactions (a "TOTAL WINE" purchase with a date still is). */
export function isSummaryRow(cells: readonly string[], dateColumn: number | null, descriptionColumn: number | null): boolean {
  if (cells.some((c) => SUMMARY_LABEL.test(c ?? ""))) return true;
  if (dateColumn === null || descriptionColumn === null) return false;
  return !(cells[dateColumn] ?? "").trim() && SUMMARY_PREFIX.test(cells[descriptionColumn] ?? "");
}

export interface ApplyMappingOptions {
  /** Indices into `rows` known to be summary rows (e.g. cells with formulas in a workbook). */
  summaryRowIndices?: ReadonlySet<number>;
}

export interface RowError {
  rowRef: number;
  message: string;
}

export interface ApplyMappingResult {
  rows: DraftRow[];
  errors: RowError[];
  /** Data rows recognised as totals/summary lines — never imported as transactions. */
  summaryRows: number[];
  balanceCheck: "passed" | "failed" | "not_available";
  balanceMismatches: number[];
}

const indicatorKey = (v: string) => v.normalize("NFC").trim().toUpperCase();

/** A direction cell read with the user-confirmed indicator vocabulary when there is one, else the built-in DR/CR tokens. */
export function directionWith(mapping: Pick<ColumnMapping, "directionValues">, value: string): "out" | "in" | null {
  const vocab = mapping.directionValues;
  if (!vocab) return directionOf(value);
  const key = indicatorKey(value);
  if (vocab.out.some((v) => indicatorKey(v) === key)) return "out";
  if (vocab.in.some((v) => indicatorKey(v) === key)) return "in";
  return null;
}

/** Convert raw CSV rows to draft transactions using a confirmed mapping. */
export function applyMapping(rows: string[][], mapping: ColumnMapping, accountCurrency: string, options: ApplyMappingOptions = {}): ApplyMappingResult {
  const data = rows.slice(mapping.headerRow + 1);
  const drafts: DraftRow[] = [];
  const errors: RowError[] = [];
  const summaryRows: number[] = [];
  const amountOpts = { decimalSeparator: mapping.decimalSeparator };
  const firstDateColumn = mapping.dateColumn ?? mapping.postingDateColumn;

  data.forEach((cells, index) => {
    const rowRef = index + 1;
    const fail = (message: string) => errors.push({ rowRef, message });
    const cell = (col: number | null | undefined) => (col === null || col === undefined ? "" : (cells[col] ?? "").trim());
    if (cells.every((c) => !(c ?? "").trim())) return;

    const description = cell(mapping.descriptionColumn);
    const formulaRow = options.summaryRowIndices?.has(index + mapping.headerRow + 1) ?? false;
    if (formulaRow || isSummaryRow(cells, firstDateColumn, mapping.descriptionColumn)) {
      summaryRows.push(rowRef);
      return;
    }
    if (mapping.descriptionColumn === null) return fail("No description column is mapped.");
    if (!description) return fail("Description is empty.");

    const currency = (mapping.currencyColumn !== null ? cell(mapping.currencyColumn).toUpperCase() : "") || accountCurrency;
    if (!isCurrencyCode(currency)) return fail(`"${currency}" is not a recognised currency.`);

    const rawDate = cell(mapping.dateColumn);
    const rawPosting = cell(mapping.postingDateColumn);
    let txnDate: string | null = null;
    let postingDate: string | null = null;
    if (rawPosting) {
      const parsed = parseStatementDate(rawPosting, mapping.dateFormat);
      if (!parsed.ok) return fail(`Posting date: ${parsed.error}`);
      postingDate = parsed.isoDate;
    }
    if (rawDate) {
      const parsed = parseStatementDate(rawDate, mapping.dateFormat);
      if (!parsed.ok) return fail(`Date: ${parsed.error}`);
      txnDate = parsed.isoDate;
    }
    let valueDate: string | null = null;
    const rawValue = cell(mapping.valueDateColumn);
    if (rawValue) {
      const parsed = parseStatementDate(rawValue, mapping.dateFormat);
      if (!parsed.ok) return fail(`Value date: ${parsed.error}`);
      valueDate = parsed.isoDate;
    }
    const dateSource: DraftRow["dateSource"] = txnDate ? "transaction" : "posting";
    // Posting date only: usable as the transaction date only when the user confirmed it for this statement.
    const dateUncertain = !txnDate && !!postingDate && !mapping.postingDateIsTransactionDate;
    txnDate = txnDate ?? postingDate;
    if (!txnDate) return fail("No transaction or posting date.");

    const parse = (text: string) => {
      const { text: clean, marker } = cleanAmountText(text);
      const parsed = parseDecimalAmount(clean, currency, amountOpts);
      return parsed.ok ? { ok: true as const, amountMinor: parsed.amountMinor, marker } : parsed;
    };
    const direction = mapping.directionColumn != null ? directionWith(mapping, cell(mapping.directionColumn)) : null;
    if (mapping.directionColumn != null && cell(mapping.directionColumn) && !direction) return fail(`Direction "${cell(mapping.directionColumn)}" is not a recognised debit/credit value.`);

    let amountMinor: number;
    if (mapping.amountMode === "debit_credit") {
      // A zero in the other column ("0.00") counts as empty.
      const debitRaw = cell(mapping.debitColumn);
      const creditRaw = cell(mapping.creditColumn);
      const debit = debitRaw ? parse(debitRaw) : null;
      const credit = creditRaw ? parse(creditRaw) : null;
      if (debit && !debit.ok) return fail(debit.error);
      if (credit && !credit.ok) return fail(credit.error);
      const d = debit?.ok ? Math.abs(debit.amountMinor) : 0;
      const c = credit?.ok ? Math.abs(credit.amountMinor) : 0;
      if (d && c) return fail("Row has both a debit and a credit amount.");
      if (!d && !c) return fail("Row has no amount.");
      amountMinor = d ? -d : c;
    } else {
      const parsed = parse(cell(mapping.amountColumn));
      if (!parsed.ok) return fail(parsed.error);
      const dir = direction ?? parsed.marker;
      if (mapping.amountMode === "unsigned_direction") {
        if (!dir) return fail("No debit/credit direction for this amount.");
        if (parsed.amountMinor < 0) return fail("A negative amount in an unsigned amount column — check the amount layout.");
        amountMinor = dir === "out" ? -parsed.amountMinor : parsed.amountMinor;
      } else {
        amountMinor = mapping.positiveMeans === "money_in" ? parsed.amountMinor : -parsed.amountMinor;
        // Never silently reverse a direction: a contradicting debit/credit marker is an error to review.
        if (dir && amountMinor !== 0 && (amountMinor > 0) !== (dir === "in")) return fail(`The amount's sign contradicts its ${dir === "in" ? "credit" : "debit"} marker.`);
      }
    }
    if (amountMinor === 0) return fail("Amount is zero.");

    let balanceMinor: number | null = null;
    const rawBalance = cell(mapping.balanceColumn);
    if (rawBalance) {
      const parsed = parse(rawBalance);
      if (parsed.ok) balanceMinor = parsed.marker === "out" ? -Math.abs(parsed.amountMinor) : parsed.amountMinor;
    }

    drafts.push({
      rowRef,
      txnDate,
      postingDate,
      ...(valueDate ? { valueDate } : {}),
      dateUncertain,
      dateSource,
      description,
      merchant: normaliseMerchant(description),
      amountMinor,
      currency,
      reference: cell(mapping.referenceColumn) || null,
      balanceMinor,
      bankType: cell(mapping.bankTypeColumn) || null,
      bankCategory: cell(mapping.bankCategoryColumn) || null,
      memo: cell(mapping.memoColumn) || null,
    });
  });

  // Running-balance reconciliation when the statement provides balances (oldest-first or newest-first).
  const withBalance = drafts.filter((d) => d.balanceMinor !== null);
  let balanceCheck: ApplyMappingResult["balanceCheck"] = "not_available";
  let balanceMismatches: number[] = [];
  if (withBalance.length === drafts.length && drafts.length > 1) {
    const forward: number[] = [];
    const backward: number[] = [];
    for (let i = 1; i < drafts.length; i++) {
      if (drafts[i - 1].balanceMinor! + drafts[i].amountMinor !== drafts[i].balanceMinor) forward.push(drafts[i].rowRef);
      if (drafts[i].balanceMinor! + drafts[i - 1].amountMinor !== drafts[i - 1].balanceMinor) backward.push(drafts[i - 1].rowRef);
    }
    balanceMismatches = forward.length <= backward.length ? forward : backward;
    balanceCheck = balanceMismatches.length === 0 ? "passed" : "failed";
  }

  return { rows: drafts, errors, summaryRows, balanceCheck, balanceMismatches };
}
