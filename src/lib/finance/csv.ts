/**
 * Local CSV statement parsing and column mapping. Runs in the browser — the
 * original file never leaves the device. Deterministic; never guesses dates or
 * amounts: anything it cannot read exactly is reported as a row error.
 */
import Papa from "papaparse";
import { parseStatementDate, STATEMENT_DATE_FORMATS, type StatementDateFormat } from "@/lib/dates";
import { isCurrencyCode, parseDecimalAmount } from "@/lib/money";
import { normaliseMerchant } from "./normalise";
import type { ColumnMapping } from "./types";

export const MAX_CSV_BYTES = 5 * 1024 * 1024;
export const MAX_CSV_ROWS = 20_000;

export interface ParsedCsv {
  rows: string[][];
  delimiter: string;
}

export function parseCsvText(text: string): ParsedCsv {
  if (text.length > MAX_CSV_BYTES) throw new Error("This file is larger than 5 MB. Split it into smaller statements.");
  const clean = text.replace(/^﻿/, "");
  const result = Papa.parse<string[]>(clean, { skipEmptyLines: "greedy" });
  const rows = result.data.map((row) => row.map((cell) => (cell ?? "").trim()));
  if (rows.length === 0) throw new Error("The file is empty.");
  if (rows.length > MAX_CSV_ROWS) throw new Error(`The file has more than ${MAX_CSV_ROWS} rows.`);
  return { rows, delimiter: result.meta.delimiter };
}

const HEADER_HINTS = /date|datum|description|beschreibung|details|narration|merchant|amount|betrag|debit|credit|balance|saldo|reference|currency|w[äa]hrung/i;

/** First row (within the first 10) that looks like a header line. */
export function detectHeaderRow(rows: string[][]): number {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const hits = rows[i].filter((cell) => HEADER_HINTS.test(cell)).length;
    if (hits >= 2) return i;
  }
  return 0;
}

const find = (headers: string[], pattern: RegExp, exclude?: RegExp) =>
  headers.findIndex((h) => pattern.test(h) && !(exclude && exclude.test(h)));

/**
 * Formats in which a given set of date strings is valid. More than one valid
 * format (e.g. 03/04/2026) means the date format is ambiguous and the user must choose.
 */
export function detectDateFormats(values: string[]): StatementDateFormat[] {
  const sample = values.filter(Boolean).slice(0, 500);
  if (sample.length === 0) return [];
  return STATEMENT_DATE_FORMATS.filter((format) => sample.every((v) => parseStatementDate(v, format).ok));
}

export interface MappingSuggestion {
  mapping: ColumnMapping;
  headers: string[];
  /** Human-readable problems that need the user's attention before importing. */
  warnings: string[];
  dateFormatCandidates: StatementDateFormat[];
}

/** Suggest a column mapping from the header names and the data. The user always reviews it. */
export function suggestMapping(rows: string[][]): MappingSuggestion {
  const headerRow = detectHeaderRow(rows);
  const headers = rows[headerRow] ?? [];
  const data = rows.slice(headerRow + 1);
  const warnings: string[] = [];

  const postingDateColumn = find(headers, /post|valuta|value date/i);
  let dateColumn = find(headers, /trans.*date|^date$|datum|txn date|^date\b/i, /post/i);
  if (dateColumn < 0) dateColumn = find(headers, /date/i, /post/i);
  const descriptionColumn = find(headers, /desc|details|narration|merchant|beschreibung|payee|particulars/i);
  const debitColumn = find(headers, /debit|withdrawal|paid out/i);
  const creditColumn = find(headers, /credit|deposit|paid in/i);
  const amountColumn = find(headers, /amount|betrag|value/i);
  const referenceColumn = find(headers, /ref/i);
  const balanceColumn = find(headers, /balance|saldo/i);
  const currencyColumn = find(headers, /currency|w[äa]hrung|ccy/i);

  const amountMode: ColumnMapping["amountMode"] = debitColumn >= 0 && creditColumn >= 0 ? "debit_credit" : "signed";
  if (dateColumn < 0) warnings.push("Choose the column that contains the transaction date.");
  if (descriptionColumn < 0) warnings.push("Choose the column that contains the description.");
  if (amountMode === "signed" && amountColumn < 0) warnings.push("Choose the amount column(s).");

  const dateFormatCandidates = dateColumn >= 0 ? detectDateFormats(data.map((r) => r[dateColumn] ?? "")) : [];
  if (dateColumn >= 0 && dateFormatCandidates.length === 0) warnings.push("The date column does not match a supported date format.");
  if (dateFormatCandidates.length > 1) {
    warnings.push(`Dates could be read as ${dateFormatCandidates.join(" or ")}. Confirm the correct format.`);
  }

  // Decimal separator: a semicolon-delimited file or values like "12,50" indicate decimal commas.
  const amountSamples = data
    .flatMap((r) => [amountColumn, debitColumn, creditColumn].filter((c) => c >= 0).map((c) => r[c] ?? ""))
    .filter(Boolean)
    .slice(0, 200);
  const decimalSeparator: "." | "," = amountSamples.some((v) => /,\d{2}$/.test(v)) && !amountSamples.some((v) => /\.\d{2}$/.test(v)) ? "," : ".";

  if (amountMode === "signed") {
    warnings.push("Check what a positive amount means for this account (money in or money out).");
  }

  return {
    headers,
    warnings,
    dateFormatCandidates,
    mapping: {
      headerRow,
      dateColumn: Math.max(dateColumn, 0),
      dateFormat: dateFormatCandidates[0] ?? "YYYY-MM-DD",
      postingDateColumn: postingDateColumn >= 0 ? postingDateColumn : null,
      descriptionColumn: Math.max(descriptionColumn, 0),
      amountMode,
      amountColumn: amountMode === "signed" && amountColumn >= 0 ? amountColumn : null,
      // Card exports usually show charges as positive numbers; bank exports show deposits as positive.
      positiveMeans: "money_in",
      debitColumn: amountMode === "debit_credit" ? debitColumn : null,
      creditColumn: amountMode === "debit_credit" ? creditColumn : null,
      referenceColumn: referenceColumn >= 0 ? referenceColumn : null,
      balanceColumn: balanceColumn >= 0 ? balanceColumn : null,
      currencyColumn: currencyColumn >= 0 ? currencyColumn : null,
      decimalSeparator,
    },
  };
}

export interface DraftRow {
  /** 1-based data row number (header excluded). */
  rowRef: number;
  txnDate: string;
  postingDate: string | null;
  dateUncertain: boolean;
  description: string;
  merchant: string;
  amountMinor: number;
  currency: string;
  reference: string | null;
  balanceMinor: number | null;
  /** Historical workbooks: the user's own classification. */
  hint?: import("./types").ClassificationHint | null;
  /** Historical workbooks: the user's recorded personal share of a housing bill. */
  personalShareMinor?: number | null;
}

const SUMMARY_WORDS = "grand\\s+total|sub-?\\s?totals?|totals?|sum|net\\s+total|opening\\s+balance|closing\\s+balance|balance\\s+(?:b\\/f|c\\/f|brought\\s+forward|carried\\s+forward)";
/** A cell that is only a totals label, e.g. "Total" or "Closing balance:". */
export const SUMMARY_LABEL = new RegExp(`^\\s*(?:${SUMMARY_WORDS})\\s*:?\\s*$`, "i");
const SUMMARY_PREFIX = new RegExp(`^\\s*(?:${SUMMARY_WORDS})\\b`, "i");

/** Totals, subtotals and balance lines are not transactions (a "TOTAL WINE" purchase with a date still is). */
export function isSummaryRow(cells: readonly string[], dateColumn: number, descriptionColumn: number): boolean {
  if (cells.some((c) => SUMMARY_LABEL.test(c ?? ""))) return true;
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

/** Convert raw CSV rows to draft transactions using a confirmed mapping. */
export function applyMapping(rows: string[][], mapping: ColumnMapping, accountCurrency: string, options: ApplyMappingOptions = {}): ApplyMappingResult {
  const data = rows.slice(mapping.headerRow + 1);
  const drafts: DraftRow[] = [];
  const errors: RowError[] = [];
  const summaryRows: number[] = [];
  const amountOpts = { decimalSeparator: mapping.decimalSeparator };

  data.forEach((cells, index) => {
    const rowRef = index + 1;
    const fail = (message: string) => errors.push({ rowRef, message });
    const cell = (col: number | null) => (col === null ? "" : (cells[col] ?? "").trim());

    const description = cell(mapping.descriptionColumn);
    const formulaRow = options.summaryRowIndices?.has(index + mapping.headerRow + 1) ?? false;
    if (formulaRow || isSummaryRow(cells, mapping.dateColumn, mapping.descriptionColumn)) {
      summaryRows.push(rowRef);
      return;
    }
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
    const dateUncertain = !txnDate && !!postingDate;
    txnDate = txnDate ?? postingDate;
    if (!txnDate) return fail("No transaction or posting date.");

    let amountMinor: number;
    if (mapping.amountMode === "debit_credit") {
      const debit = cell(mapping.debitColumn);
      const credit = cell(mapping.creditColumn);
      if (debit && credit) return fail("Row has both a debit and a credit amount.");
      if (!debit && !credit) return fail("Row has no amount.");
      const parsed = parseDecimalAmount(debit || credit, currency, amountOpts);
      if (!parsed.ok) return fail(parsed.error);
      const magnitude = Math.abs(parsed.amountMinor);
      amountMinor = debit ? -magnitude : magnitude;
    } else {
      const parsed = parseDecimalAmount(cell(mapping.amountColumn), currency, amountOpts);
      if (!parsed.ok) return fail(parsed.error);
      amountMinor = mapping.positiveMeans === "money_in" ? parsed.amountMinor : -parsed.amountMinor;
    }
    if (amountMinor === 0) return fail("Amount is zero.");

    let balanceMinor: number | null = null;
    const rawBalance = cell(mapping.balanceColumn);
    if (rawBalance) {
      const parsed = parseDecimalAmount(rawBalance, currency, amountOpts);
      if (parsed.ok) balanceMinor = parsed.amountMinor;
    }

    drafts.push({
      rowRef,
      txnDate,
      postingDate,
      dateUncertain,
      description,
      merchant: normaliseMerchant(description),
      amountMinor,
      currency,
      reference: cell(mapping.referenceColumn) || null,
      balanceMinor,
    });
  });

  // Running-balance reconciliation when the statement provides balances.
  const withBalance = drafts.filter((d) => d.balanceMinor !== null);
  let balanceCheck: ApplyMappingResult["balanceCheck"] = "not_available";
  const balanceMismatches: number[] = [];
  if (withBalance.length === drafts.length && drafts.length > 1) {
    for (let i = 1; i < drafts.length; i++) {
      if (drafts[i - 1].balanceMinor! + drafts[i].amountMinor !== drafts[i].balanceMinor) balanceMismatches.push(drafts[i].rowRef);
    }
    balanceCheck = balanceMismatches.length === 0 ? "passed" : "failed";
  }

  return { rows: drafts, errors, summaryRows, balanceCheck, balanceMismatches };
}
