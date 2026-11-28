/**
 * Statement column analysis: works out what each column of an unfamiliar
 * statement means from its header AND its values, the date format and the
 * sign convention. Pure and deterministic. It only RECOMMENDS: anything that
 * cannot be established from evidence is flagged for explicit confirmation —
 * dates and directions are never silently guessed.
 */
import { parseStatementDate, STATEMENT_DATE_FORMATS, type StatementDateFormat } from "@/lib/dates";
import { isCurrencyCode } from "@/lib/money";
import type { ColumnMapping } from "./types";

export type ColumnRole =
  | "ignore"
  | "date"
  | "posting_date"
  | "description"
  | "amount"
  | "debit"
  | "credit"
  | "direction"
  | "bank_type"
  | "bank_category"
  | "memo"
  | "reference"
  | "balance"
  | "currency";

export const ROLE_LABELS: Record<ColumnRole, string> = {
  ignore: "Ignore",
  date: "Transaction date",
  posting_date: "Posting date",
  description: "Description",
  amount: "Amount",
  debit: "Debit (money out)",
  credit: "Credit (money in)",
  direction: "Direction (debit/credit)",
  bank_type: "Bank transaction type",
  bank_category: "Bank category",
  memo: "Memo / notes",
  reference: "Reference",
  balance: "Running balance",
  currency: "Currency",
};

export interface ColumnProfile {
  index: number;
  header: string;
  /** Up to five distinct non-empty sample values. */
  samples: string[];
  filled: number;
  /** Date formats every non-empty value satisfies ([] = not a date column). */
  dateFormats: StatementDateFormat[];
  isAmount: boolean;
  hasNegative: boolean;
  isDirection: boolean;
  isCurrency: boolean;
  distinct: number;
  avgLength: number;
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

const DEBIT_TOKENS = new Set(["DEBIT", "DR", "D", "DB", "DBT", "WITHDRAWAL", "OUT", "SOLL", "S", "PAID OUT", "MONEY OUT"]);
const CREDIT_TOKENS = new Set(["CREDIT", "CR", "C", "CRD", "DEPOSIT", "IN", "HABEN", "H", "PAID IN", "MONEY IN"]);

/** "DEBIT" → out, "Cr." → in, anything else → null. */
export function directionOf(value: string): "out" | "in" | null {
  const v = value.toUpperCase().replace(/[^A-Z ]/g, "").trim();
  if (DEBIT_TOKENS.has(v)) return "out";
  if (CREDIT_TOKENS.has(v)) return "in";
  return null;
}

/**
 * Remove currency symbols/codes and a trailing DR/CR marker from an amount cell.
 * The marker is returned separately; the digits are never changed.
 */
export function cleanAmountText(text: string): { text: string; marker: "out" | "in" | null } {
  let t = text.trim();
  let marker: "out" | "in" | null = null;
  const suffix = /\s*\b(DR|CR|DEBIT|CREDIT)\.?$/i.exec(t);
  if (suffix) {
    marker = directionOf(suffix[1]);
    t = t.slice(0, suffix.index).trim();
  }
  t = t.replace(/^([-+(]?)\s*(?:[$€£₹¥]|[A-Z]{3}\s)\s*/i, "$1").replace(/\s*(?:[$€£₹¥]|\s[A-Z]{3})$/i, "").trim();
  // Trailing minus ("54.20-") → leading minus.
  if (/^[^-].*\d-$/.test(t)) t = `-${t.slice(0, -1)}`;
  return { text: t, marker };
}

const NUMBER = /^\(?[-+]?\(?\d[\d,.'  ]*\)?-?$/;
const looksLikeDate = (v: string) => STATEMENT_DATE_FORMATS.some((f) => parseStatementDate(v, f).ok);

export function profileColumns(headers: string[], data: string[][]): ColumnProfile[] {
  const width = Math.max(headers.length, ...data.map((r) => r.length));
  return Array.from({ length: width }, (_, index) => {
    const values = data.map((r) => (r[index] ?? "").trim()).filter(Boolean);
    const distinctValues = [...new Set(values)];
    const cleaned = values.map((v) => cleanAmountText(v).text);
    const dateFormats = values.length ? detectDateFormats(values) : [];
    const numeric = values.length > 0 && dateFormats.length === 0 && cleaned.every((v) => NUMBER.test(v) && !looksLikeDate(v));
    const decimals = cleaned.filter((v) => /[.,]\d{1,3}\)?$/.test(v)).length;
    const header = (headers[index] ?? "").trim();
    return {
      index,
      header,
      samples: distinctValues.slice(0, 5),
      filled: values.length,
      dateFormats,
      // Pure digit columns (cheque numbers, IDs) count as amounts only when some values have decimals or the header says so.
      isAmount: numeric && (decimals > 0 || HEADERS.amount.test(header) || HEADERS.debit.test(header) || HEADERS.credit.test(header)),
      hasNegative: cleaned.some((v) => v.startsWith("-") || v.startsWith("(") || v.endsWith("-")),
      isDirection: values.length > 0 && distinctValues.length <= 6 && values.every((v) => directionOf(v) !== null),
      isCurrency: values.length > 0 && values.every((v) => isCurrencyCode(v.toUpperCase())),
      distinct: distinctValues.length,
      avgLength: values.length ? values.reduce((a, v) => a + v.length, 0) / values.length : 0,
    };
  });
}

/**
 * Formats in which a given set of date strings is valid. More than one valid
 * format (e.g. 03/04/2026) means the date format is ambiguous and the user must choose.
 */
export function detectDateFormats(values: string[]): StatementDateFormat[] {
  const sample = values.filter(Boolean).slice(0, 500);
  if (sample.length === 0) return [];
  return STATEMENT_DATE_FORMATS.filter((format) => sample.every((v) => parseStatementDate(v, format).ok));
}

// ---------------------------------------------------------------------------
// Headers
// ---------------------------------------------------------------------------

const HEADERS = {
  txnDate: /^(trans(action)?\.?\s*date|txn\.?\s*date|tran\.?\s*date|date|activity\s*date|purchase\s*date|datum|fecha|data|date\s*of\s*transaction|transaction)$/i,
  postDate: /post|book|buchung|value\s*date|valuta|settle|cleared/i,
  description: /desc|narration|particulars|details|payee|merchant|beschreibung|verwendungszweck|counterparty|name|transaction|remarks?|libell|concepto|empf/i,
  bankType: /^(type|transaction\s*type|txn\s*type|tran\s*type|trans\.?\s*type|kind|mode|code|buchungstext|channel)$/i,
  category: /categor/i,
  memo: /memo|note|remark|extended|additional/i,
  reference: /ref|check|cheque|slip|transaction\s*id|txn\s*id|confirmation|receipt|serial|document|number|#/i,
  balance: /balance|saldo|running|closing/i,
  currency: /^(currency|ccy|curr|w[äa]hrung|moneda)$/i,
  amount: /amount|betrag|value|amt|sum|importe|montant|total/i,
  debit: /debit|withdraw|paid\s*out|money\s*out|outflow|spent|^dr\b|\bdr\s*amount|ausgang|soll|charges?\b/i,
  credit: /credit|deposit|paid\s*in|money\s*in|inflow|received|^cr\b|\bcr\s*amount|eingang|haben/i,
};

const HEADER_HINTS = /date|datum|desc|details|narration|particulars|merchant|payee|amount|betrag|debit|credit|withdraw|deposit|paid|balance|saldo|ref|currency|w[äa]hrung|type|categor|memo|post|txn|valuta|buchung|verwendungszweck|value/i;

/**
 * The header row: among the first 30 rows, the row with most header-like cells
 * that is followed by a row containing a date. Metadata lines above it (account
 * name, statement period…) are skipped.
 */
export function detectHeaderRow(rows: string[][]): number {
  let best = -1;
  let bestScore = 1;
  for (let i = 0; i < Math.min(rows.length - 1, 30); i++) {
    const cells = rows[i].filter((c) => c.trim());
    if (cells.length < 2 || cells.some((c) => looksLikeDate(c) || NUMBER.test(c))) continue;
    const hits = cells.filter((c) => HEADER_HINTS.test(c)).length;
    const next = rows.slice(i + 1, i + 4).some((r) => r.some((c) => c && looksLikeDate(c)));
    const score = hits + (next ? 2 : 0) + (cells.length >= 3 ? 0.5 : 0);
    if (hits >= 2 && score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best < 0 ? 0 : best;
}

export const normaliseHeaders = (headers: readonly string[]) => {
  const out = headers.map((h) => h.trim().toLowerCase().replace(/\s+/g, " "));
  while (out.length && out.at(-1) === "") out.pop();
  return out;
};

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

/** Data rows below the header (non-empty, not summary rows). */
export function dataRows(rows: string[][], headerRow: number, summaryRowIndices?: ReadonlySet<number>): string[][] {
  return rows.slice(headerRow + 1).filter((r, i) => !summaryRowIndices?.has(i + headerRow + 1) && r.filter((c) => c.trim()).length >= 2);
}

/** Recommended role for every column, from headers and values. */
export function suggestRoles(profiles: ColumnProfile[]): ColumnRole[] {
  const roles: ColumnRole[] = profiles.map(() => "ignore");
  const free = (p: ColumnProfile) => roles[p.index] === "ignore" && p.filled > 0;
  const take = (p: ColumnProfile | undefined, role: ColumnRole) => {
    if (p) roles[p.index] = role;
    return p;
  };

  // 1. Direction indicators (DEBIT/CREDIT, DR/CR) — never dates, descriptions or types.
  for (const p of profiles) if (p.isDirection) roles[p.index] = "direction";
  // 2. Dates — only columns whose VALUES are dates.
  const dates = profiles.filter((p) => free(p) && p.dateFormats.length > 0);
  const txn = dates.find((p) => HEADERS.txnDate.test(p.header) && !HEADERS.postDate.test(p.header)) ?? dates.find((p) => !HEADERS.postDate.test(p.header));
  take(txn, "date");
  take(dates.find((p) => p !== txn && free(p) && HEADERS.postDate.test(p.header)) ?? dates.find((p) => p !== txn && free(p)), "posting_date");
  // 3. Header-identified metadata columns.
  for (const p of profiles.filter(free)) {
    if (p.isCurrency || HEADERS.currency.test(p.header)) take(p, "currency");
    else if (HEADERS.balance.test(p.header) && p.isAmount) take(p, "balance");
    else if (HEADERS.category.test(p.header)) take(p, "bank_category");
    else if (HEADERS.bankType.test(p.header)) take(p, "bank_type");
    else if (HEADERS.memo.test(p.header) && !p.isAmount) take(p, "memo");
    else if (HEADERS.reference.test(p.header) && !HEADERS.amount.test(p.header) && !/desc/i.test(p.header)) take(p, "reference");
  }
  // 4. Amounts.
  const amounts = profiles.filter((p) => free(p) && p.isAmount);
  // A debit or credit column may be entirely empty in a short statement.
  const amountish = (p: ColumnProfile) => roles[p.index] === "ignore" && (p.isAmount || p.filled === 0);
  const debit = profiles.find((p) => amountish(p) && HEADERS.debit.test(p.header));
  const credit = profiles.find((p) => p !== debit && amountish(p) && HEADERS.credit.test(p.header));
  if (debit && credit && debit.filled + credit.filled > 0) {
    take(debit, "debit");
    take(credit, "credit");
  } else {
    take(amounts.find((p) => HEADERS.amount.test(p.header)) ?? (amounts.length === 1 ? amounts[0] : undefined), "amount");
  }
  // 5. Description: the most descriptive remaining text column.
  const text = profiles.filter((p) => free(p) && !p.isAmount && p.dateFormats.length === 0);
  const score = (p: ColumnProfile) =>
    (/^description$/i.test(p.header) ? 12 : 0) +
    (HEADERS.description.test(p.header) ? 6 : 0) +
    (p.filled ? (p.distinct / p.filled) * 4 : 0) +
    Math.min(p.avgLength, 40) / 8 -
    (p.distinct <= 3 && p.filled > 5 ? 8 : 0);
  take([...text].sort((a, b) => score(b) - score(a) || a.index - b.index)[0], "description");
  return roles;
}

// ---------------------------------------------------------------------------
// Sign convention
// ---------------------------------------------------------------------------

export interface SignInference {
  positiveMeans: "money_in" | "money_out";
  /** certain = established from balances, a direction column or the bank's own transaction types. */
  certain: boolean;
  reason: string;
}

const OUT_WORDS = /\b(SALE|PURCHASE|POS|DEBIT[ _]?CARD|ACH[ _]DEBIT|WITHDRAWAL|ATM|FEE|CHARGE|CHECK[ _]PAID|BILL ?PAY|DEBIT)\b/;
const IN_WORDS = /\b(PAYMENT|RETURN|REFUND|ACH[ _]CREDIT|DEPOSIT|CREDIT|SALARY|PAYROLL|INTEREST PAID|DIRECT DEP)\b/;

/** Which reading of the sign makes consecutive running balances reconcile (either row order). */
export function balanceEvidence(amounts: (number | null)[], balances: (number | null)[]): "money_in" | "money_out" | null {
  const score = (sign: 1 | -1) => {
    let fwd = 0;
    let rev = 0;
    let pairs = 0;
    for (let i = 1; i < amounts.length; i++) {
      const [a0, a1, b0, b1] = [amounts[i - 1], amounts[i], balances[i - 1], balances[i]];
      if (a0 === null || a1 === null || b0 === null || b1 === null) continue;
      pairs++;
      if (b0 + sign * a1 === b1) fwd++;
      if (b1 + sign * a0 === b0) rev++;
    }
    return pairs >= 2 ? Math.max(fwd, rev) / pairs : 0;
  };
  const asIn = score(1);
  const asOut = score(-1);
  if (asIn >= 0.9 && asIn > asOut) return "money_in";
  if (asOut >= 0.9 && asOut > asIn) return "money_out";
  return null;
}

/**
 * Infer what a positive signed amount means. Returns certain=true only from
 * hard evidence (running balance, direction column, unanimous bank types);
 * otherwise a recommendation that the user must confirm.
 */
export function inferSign(
  rows: { amount: number | null; balance: number | null; direction: "in" | "out" | null; bankType: string; description: string }[],
  accountKind?: string,
): SignInference {
  const amounts = rows.map((r) => r.amount);
  const fromBalance = balanceEvidence(amounts, rows.map((r) => r.balance));
  if (fromBalance) return { positiveMeans: fromBalance, certain: true, reason: "The running balance reconciles only with this reading." };

  const vote = (pick: (r: (typeof rows)[number]) => "in" | "out" | null) => {
    let asIn = 0;
    let asOut = 0;
    let n = 0;
    for (const r of rows) {
      const dir = pick(r);
      if (!dir || !r.amount) continue;
      n++;
      if ((r.amount > 0) === (dir === "in")) asIn++;
      else asOut++;
    }
    return { asIn, asOut, n };
  };
  const direction = vote((r) => r.direction);
  if (direction.n >= 1 && (direction.asIn === direction.n || direction.asOut === direction.n)) {
    return { positiveMeans: direction.asIn === direction.n ? "money_in" : "money_out", certain: true, reason: "Matches the statement's debit/credit column on every row." };
  }
  const typed = (r: (typeof rows)[number]) => {
    const t = r.bankType.toUpperCase();
    const out = OUT_WORDS.test(t);
    const inn = IN_WORDS.test(t);
    return out === inn ? null : out ? "out" : "in";
  };
  const types = vote(typed);
  if (types.n >= 3 && (types.asIn === types.n || types.asOut === types.n)) {
    return { positiveMeans: types.asIn === types.n ? "money_in" : "money_out", certain: true, reason: "Matches the bank's transaction types (sale, payment, return…) on every row." };
  }
  const words = vote((r) => {
    const d = r.description.toUpperCase();
    const out = OUT_WORDS.test(d);
    const inn = IN_WORDS.test(d);
    return out === inn ? null : out ? "out" : "in";
  });
  if (words.n >= 1 && words.asIn !== words.asOut) {
    return { positiveMeans: words.asIn > words.asOut ? "money_in" : "money_out", certain: false, reason: "Suggested from descriptions such as payments and refunds — please confirm." };
  }
  const hasNegative = amounts.some((a) => a !== null && a < 0);
  if (!hasNegative && accountKind === "credit_card") return { positiveMeans: "money_out", certain: false, reason: "All amounts are positive; card statements usually show charges as positive — please confirm." };
  return {
    positiveMeans: "money_in",
    certain: false,
    reason: hasNegative ? "Negative amounts are usually money out, but nothing in the file proves it — please confirm." : "All amounts are positive and there is no direction column — please confirm what they mean.",
  };
}

// ---------------------------------------------------------------------------
// Roles ⇄ mapping
// ---------------------------------------------------------------------------

export function mappingFromRoles(roles: ColumnRole[], base: Pick<ColumnMapping, "headerRow" | "dateFormat" | "positiveMeans" | "decimalSeparator" | "postingDateIsTransactionDate">, profiles: ColumnProfile[]): ColumnMapping {
  const col = (role: ColumnRole) => {
    const i = roles.indexOf(role);
    return i >= 0 ? i : null;
  };
  const amountColumn = col("amount");
  const directionColumn = col("direction");
  const debitColumn = col("debit");
  const creditColumn = col("credit");
  const unsigned = amountColumn !== null && !profiles[amountColumn]?.hasNegative;
  const amountMode: ColumnMapping["amountMode"] =
    debitColumn !== null && creditColumn !== null ? "debit_credit" : amountColumn !== null && directionColumn !== null && unsigned ? "unsigned_direction" : "signed";
  return {
    ...base,
    dateColumn: col("date"),
    postingDateColumn: col("posting_date"),
    descriptionColumn: col("description"),
    amountMode,
    amountColumn,
    debitColumn,
    creditColumn,
    directionColumn,
    bankTypeColumn: col("bank_type"),
    bankCategoryColumn: col("bank_category"),
    memoColumn: col("memo"),
    referenceColumn: col("reference"),
    balanceColumn: col("balance"),
    currencyColumn: col("currency"),
  };
}

export function rolesFromMapping(mapping: ColumnMapping, width: number): ColumnRole[] {
  const roles: ColumnRole[] = Array.from({ length: width }, () => "ignore");
  const set = (i: number | null | undefined, role: ColumnRole) => {
    if (i !== null && i !== undefined && i >= 0 && i < width) roles[i] = role;
  };
  set(mapping.dateColumn, "date");
  set(mapping.postingDateColumn, "posting_date");
  set(mapping.descriptionColumn, "description");
  if (mapping.amountMode === "debit_credit") {
    set(mapping.debitColumn, "debit");
    set(mapping.creditColumn, "credit");
  } else set(mapping.amountColumn, "amount");
  set(mapping.directionColumn, "direction");
  set(mapping.bankTypeColumn, "bank_type");
  set(mapping.bankCategoryColumn, "bank_category");
  set(mapping.memoColumn, "memo");
  set(mapping.referenceColumn, "reference");
  set(mapping.balanceColumn, "balance");
  set(mapping.currencyColumn, "currency");
  return roles;
}

/** US-style month-first dates are a recommendation only; ambiguity always needs the user's choice. */
const MONTH_FIRST_COUNTRIES = new Set(["US", "PH", "FM", "MH", "PW", "BZ"]);

export function recommendDateFormat(candidates: StatementDateFormat[], country?: string): { format: StatementDateFormat; reason: string } | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return { format: candidates[0], reason: "Only one date format fits every date in the file." };
  const monthFirst = country && MONTH_FIRST_COUNTRIES.has(country.toUpperCase());
  const preferred = candidates.find((f) => (monthFirst ? f.startsWith("MM") : f.startsWith("DD"))) ?? candidates[0];
  return { format: preferred, reason: `Every date fits ${candidates.join(" and ")}. ${preferred} is suggested${country ? ` for ${country.toUpperCase()}` : ""} — confirm which one your bank uses.` };
}
