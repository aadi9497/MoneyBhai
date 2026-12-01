/**
 * Statement structure: everything deterministic around an AI-proposed
 * statement schema (Phase 1B.1). No AI here — pure functions only.
 *
 *  1. `statementContext` — the minimal, sanitised structural sample of the
 *     ACTUAL file (preamble, header, first rows, last rows) that may be sent to
 *     a model. Dates and amounts keep their exact format; long digit runs
 *     (account, card, reference numbers), IBANs, e-mail and payment handles are
 *     masked.
 *  2. `verifyProposal` — checks a schema proposal against the WHOLE file:
 *     columns and headers exist, the date format reads every date, the number
 *     format reads every amount, the sign agrees with hard evidence, indicator
 *     values exist and cover the column, rows the model calls non-transactions
 *     really have no date or amount. It lists blockers and the confirmations the
 *     user must give. A proposal never decides an ambiguity the file cannot prove.
 *  3. `finaliseMapping` — turns a verified proposal plus the user's answers into
 *     a ColumnMapping that the existing `applyMapping` applies to every row.
 *  4. `reconcileNormalisation` — accounts for every source row (transactions,
 *     confirmed non-transaction rows, blank rows) and re-checks every amount
 *     against its source cell.
 */
import { parseStatementDate, STATEMENT_DATE_FORMATS, type StatementDateFormat } from "@/lib/dates";
import { isCurrencyCode, minorUnitExponent, parseDecimalAmount } from "@/lib/money";
import { cleanAmountText, detectDateFormats, directionOf, inferSign, type ColumnRole } from "./columns";
import { applyMapping, directionWith, suggestMapping, type ApplyMappingResult } from "./csv";
import type { ColumnMapping } from "./types";

// ---------------------------------------------------------------------------
// Proposal shape (the AI operation validates replies into this)
// ---------------------------------------------------------------------------

export const CANONICAL_ROLES = ["transaction_date", "posting_date", "value_date", "description", "memo", "amount", "debit", "credit", "direction", "balance", "currency", "reference", "bank_category", "bank_type", "ignore"] as const;
export type CanonicalRole = (typeof CANONICAL_ROLES)[number];
export const ROW_KINDS = ["preamble", "header", "transaction", "opening_balance", "closing_balance", "total", "note", "other_non_transaction"] as const;
export type RowKind = (typeof ROW_KINDS)[number];
export const AMBIGUITY_TOPICS = ["date_format", "sign_convention", "column_meaning", "currency", "number_format", "row_type", "posting_date", "other"] as const;

export interface StatementSchemaProposal {
  headerRowIndex: number;
  documentKind: "bank_account" | "credit_card" | "other" | "unknown";
  language: string;
  columns: { index: number; header: string; role: CanonicalRole; evidence: string }[];
  amount: { mode: "signed" | "debit_credit" | "amount_with_indicator"; positiveMeans: "money_in" | "money_out" | "uncertain" | "not_applicable"; indicatorValues: { moneyOut: string[]; moneyIn: string[] } | null; evidence: string };
  date: { format: StatementDateFormat | "unsupported" | "uncertain"; evidence: string };
  number: { decimalSeparator: "." | ","; thousandsSeparator: "," | "." | " " | "'" | "none"; evidence: string };
  currency: { source: "column" | "header" | "statement_text" | "account" | "unknown"; code: string | null; evidence: string };
  rows: { rowIndex: number; kind: RowKind; evidence: string }[];
  ambiguities: { topic: (typeof AMBIGUITY_TOPICS)[number]; question: string; columnIndex: number | null }[];
  confidence: "high" | "medium" | "low";
}

const ROLE_FIELD: Record<Exclude<CanonicalRole, "ignore">, keyof ColumnMapping> = {
  transaction_date: "dateColumn",
  posting_date: "postingDateColumn",
  value_date: "valueDateColumn",
  description: "descriptionColumn",
  memo: "memoColumn",
  amount: "amountColumn",
  debit: "debitColumn",
  credit: "creditColumn",
  direction: "directionColumn",
  balance: "balanceColumn",
  currency: "currencyColumn",
  reference: "referenceColumn",
  bank_category: "bankCategoryColumn",
  bank_type: "bankTypeColumn",
};
/** The UI's existing role vocabulary for each canonical role. */
export const CANONICAL_TO_COLUMN_ROLE: Record<CanonicalRole, ColumnRole> = {
  transaction_date: "date", posting_date: "posting_date", value_date: "ignore", description: "description", memo: "memo", amount: "amount", debit: "debit", credit: "credit",
  direction: "direction", balance: "balance", currency: "currency", reference: "reference", bank_category: "bank_category", bank_type: "bank_type", ignore: "ignore",
};

// ---------------------------------------------------------------------------
// 1. Minimal, sanitised structural context of the actual file
// ---------------------------------------------------------------------------

const MAX_CELL = 120;
const AMOUNT_LIKE = /^[(+-]?\s*(?:[$€£₹¥]|[A-Z]{3}\s)?\s*[(+-]?\d[\d.,'   ]*\)?\s*-?\s*(?:DR|CR|Dr|Cr)?\.?\s*(?:[$€£₹¥]|\s[A-Z]{3})?$/;
const isDateCell = (v: string) => STATEMENT_DATE_FORMATS.some((f) => parseStatementDate(v, f).ok);

/**
 * One cell as it may leave the device. Dates and amounts are kept exactly (their format is the structure
 * being identified). Everything that identifies an account, card, reference or person's handle is removed
 * completely — no digits are kept: IBANs → [iban], e-mail → [email], payment handles → [handle], masked
 * account suffixes (…4821, XXXX4821, ending 4821) → [account], mixed letter/digit references → [ref],
 * any other run of 5+ digits → [number]. Ungrouped integers of 5+ digits are treated as numbers, not
 * amounts (references look like that; grouped amounts such as 12,600 keep their structure). Idempotent.
 */
export function sanitizeCell(raw: string): string {
  const v = (raw ?? "").trim().slice(0, MAX_CELL);
  if (!v) return "";
  if (isDateCell(v)) return v;
  if (AMOUNT_LIKE.test(v)) {
    const hasDecimals = /[.,]\d{1,3}\)?\s*-?\s*(?:DR|CR|Dr|Cr)?\.?\s*(?:[$€£₹¥]|\s[A-Z]{3})?$/.test(v);
    const grouped = /\d[,.'\u00a0\u202f ]\d{2,3}(?!\d)/.test(v);
    const digits = v.replace(/\D/g, "").length;
    if (hasDecimals || grouped || digits <= 4) return v;
  }
  return v
    .replace(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){10,30}\b/g, "[iban]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b[\w.-]{2,}@[A-Za-z][\w-]{1,}\b/g, "[handle]")
    .replace(/\b(?:ending(?:\s+in)?|a\/c(?:\s*no\.?)?|acct\.?(?:\s*no\.?)?|account\s*(?:no\.?|number))\s*[:#]?\s*[Xx*]*\d{3,}\b/gi, "[account]")
    .replace(/(?:\.{2,}|…|[Xx*#]{2,})\s?\d{2,6}\b/g, "[account]")
    .replace(/\b(?=[A-Za-z0-9]*\d{5})(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{6,}\b/g, "[ref]")
    .replace(/(?<![\d.,])\d[\d -]{3,}\d(?![\d.,]*\d)/g, (m) => (m.replace(/\D/g, "").length < 5 ? m : "[number]"));
}

export const sanitizeRow = (cells: readonly string[]) => cells.map(sanitizeCell);

/**
 * A row as it may be sent. Rows above the header (statement preamble: holder, address, account details) keep
 * only their first cell (the label) plus dates, amounts and currency codes; any other text becomes “[text]”,
 * because names and addresses cannot be detected reliably. Table rows are sanitised cell by cell.
 */
export function contextRow(cells: readonly string[], index: number, headerRow: number): string[] {
  const clean = sanitizeRow(cells);
  if (index >= headerRow) return clean;
  const first = clean.findIndex((c) => c !== "");
  return clean.map((c, i) => (i === first || !c || isDateCell(c) || /^[A-Z]{3}$/.test(c) || (AMOUNT_LIKE.test(c) && c.replace(/\D/g, "").length <= 7) ? c : "[text]"));
}

export interface StatementContext {
  /** Number of rows in the file and its widest row. */
  totalRows: number;
  width: number;
  /** Sanitised rows with their 0-based position in the file. */
  rows: { index: number; cells: string[] }[];
  account: { kind: string; currency: string };
  /** What MoneyBhai's own (deterministic) analysis found, as hints. */
  deterministic: { headerRow: number; roles: ColumnRole[]; dateFormatCandidates: StatementDateFormat[]; decimalSeparator: "." | ","; sufficient: boolean };
}

/** Which rows are sampled: up to 6 rows of preamble, the header, the first 10 data rows and the last 4 rows. */
export function contextRowIndices(totalRows: number, headerRow: number): number[] {
  const picked = new Set<number>();
  for (let i = Math.max(0, headerRow - 6); i <= headerRow; i++) picked.add(i);
  for (let i = headerRow + 1; i < Math.min(totalRows, headerRow + 11); i++) picked.add(i);
  for (let i = Math.max(headerRow + 1, totalRows - 4); i < totalRows; i++) picked.add(i);
  return [...picked].filter((i) => i >= 0 && i < totalRows).sort((a, b) => a - b);
}

export function statementContext(
  rows: string[][],
  options: { account: { kind: string; currency: string }; deterministic: { headerRow: number; roles: ColumnRole[]; dateFormatCandidates: StatementDateFormat[]; decimalSeparator: "." | ","; sufficient: boolean } },
): StatementContext {
  const width = Math.min(40, Math.max(0, ...rows.map((r) => r.length)));
  return {
    totalRows: rows.length,
    width,
    rows: contextRowIndices(rows.length, options.deterministic.headerRow).map((index) => ({ index, cells: contextRow((rows[index] ?? []).slice(0, 40), index, options.deterministic.headerRow) })),
    account: options.account,
    deterministic: options.deterministic,
  };
}

/**
 * The complete model input for a file, built only from the file's rows and the chosen account's kind and
 * currency. The browser and the server run this same function: the server rebuilds the input from its own
 * copy of an approved synthetic fixture and accepts a request only if the browser's input is identical.
 */
export function buildStatementContext(rows: string[][], account: { kind: string; currency: string }, summaryRowIndices?: ReadonlySet<number>): StatementContext {
  const s = suggestMapping(rows, { accountKind: account.kind, summaryRowIndices });
  const local = applyMapping(rows, s.mapping, account.currency, { summaryRowIndices });
  return statementContext(rows, {
    account: { kind: account.kind, currency: account.currency },
    deterministic: { headerRow: s.mapping.headerRow, roles: s.roles, dateFormatCandidates: s.dateFormatCandidates, decimalSeparator: s.mapping.decimalSeparator, sufficient: deterministicSufficient(s, local) },
  });
}

// ---------------------------------------------------------------------------
// 2. Verification against the whole file
// ---------------------------------------------------------------------------

export type ConfirmationTopic = "date_format" | "date_role" | "sign" | "posting_date" | "indicator_values" | "exclusions" | "row_type" | "currency" | "number_format" | "ai_question";

export interface RequiredConfirmation {
  id: string;
  topic: ConfirmationTopic;
  question: string;
  /** Why the file alone does not settle it. */
  why: string;
  options: { value: string; label: string }[];
  /** What the AI proposed, if anything (never pre-selected). */
  proposed: string | null;
}

export interface ProposalCheck {
  label: string;
  ok: boolean;
  detail: string;
}

export interface ExcludedRow {
  /** 0-based index in the file. */
  rowIndex: number;
  /** 1-based data row number (header excluded), as applyMapping reports it. */
  rowRef: number;
  text: string;
  reason: string;
}

export interface ProposalVerification {
  /** The proposal as a mapping (date format and sign are placeholders until confirmed). */
  mapping: ColumnMapping;
  /** Problems that make the proposal unusable as it stands. */
  blockers: string[];
  checks: ProposalCheck[];
  confirmations: RequiredConfirmation[];
  /** Rows that are not transactions (no date or no amount); excluding them needs the user's confirmation. */
  exclusions: ExcludedRow[];
  /** AI claims rejected by the file (kept for transparency). */
  rejectedClaims: string[];
  dateFormatCandidates: StatementDateFormat[];
}

const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
const DATE_ROLES: CanonicalRole[] = ["transaction_date", "posting_date", "value_date"];
const AMOUNT_ROLES: CanonicalRole[] = ["amount", "debit", "credit", "balance"];

/** The proposal's column roles as a mapping. Date format and sign come from the proposal only as placeholders. */
export function proposalToMapping(p: StatementSchemaProposal): ColumnMapping {
  const base: ColumnMapping = {
    headerRow: p.headerRowIndex,
    dateColumn: null,
    dateFormat: (STATEMENT_DATE_FORMATS as readonly string[]).includes(p.date.format) ? (p.date.format as StatementDateFormat) : "YYYY-MM-DD",
    postingDateColumn: null,
    valueDateColumn: null,
    postingDateIsTransactionDate: false,
    descriptionColumn: null,
    amountMode: p.amount.mode === "debit_credit" ? "debit_credit" : p.amount.mode === "amount_with_indicator" ? "unsigned_direction" : "signed",
    amountColumn: null,
    positiveMeans: p.amount.positiveMeans === "money_out" ? "money_out" : "money_in",
    debitColumn: null,
    creditColumn: null,
    directionColumn: null,
    directionValues: p.amount.indicatorValues ? { out: p.amount.indicatorValues.moneyOut, in: p.amount.indicatorValues.moneyIn } : null,
    bankTypeColumn: null,
    bankCategoryColumn: null,
    memoColumn: null,
    referenceColumn: null,
    balanceColumn: null,
    currencyColumn: null,
    decimalSeparator: p.number.decimalSeparator,
  };
  for (const c of p.columns) if (c.role !== "ignore") (base as unknown as Record<string, number | null>)[ROLE_FIELD[c.role]] = c.index;
  return base;
}

/**
 * Whether a cell is a well-formed number with this decimal separator: digit groups must be real
 * thousands groups (1,234,567 · 1.234.567 · 1 234 567 · 1'234'567) or Indian groups (1,23,45,678),
 * so “4.85” is never read as 485 and “3,20” never as 320.
 */
export function plausibleAmount(text: string, decimalSeparator: "." | ","): boolean {
  const t = cleanAmountText(text).text.replace(/^[(+-]+|[)-]+$/g, "").trim();
  if (!t) return false;
  const [whole, fraction, ...rest] = t.split(decimalSeparator);
  if (rest.length || (fraction !== undefined && !/^\d{1,3}$/.test(fraction))) return false;
  const grouping = decimalSeparator === "." ? /[,\s'\u00a0\u202f]/ : /[.\s'\u00a0\u202f]/;
  if (!grouping.test(whole)) return /^\d+$/.test(whole);
  const g = whole.split(grouping);
  const western = /^\d{1,3}$/.test(g[0]) && g.slice(1).every((x) => /^\d{3}$/.test(x));
  const indian = g.length >= 3 && /^\d{1,2}$/.test(g[0]) && g.slice(1, -1).every((x) => /^\d{2}$/.test(x)) && /^\d{3}$/.test(g.at(-1)!);
  return western || indian;
}

/** True when the cell holds a well-formed amount that parses with this decimal separator and currency. */
const parsesAmount = (text: string, decimalSeparator: "." | ",", currency: string) => {
  const t = cleanAmountText(text).text;
  return !!t && plausibleAmount(text, decimalSeparator) && parseDecimalAmount(t, currency, { decimalSeparator }).ok;
};

export function verifyProposal(
  rows: string[][],
  p: StatementSchemaProposal,
  ctx: { accountCurrency: string; accountKind?: string; summaryRowIndices?: ReadonlySet<number> },
): ProposalVerification {
  const blockers: string[] = [];
  const checks: ProposalCheck[] = [];
  const confirmations: RequiredConfirmation[] = [];
  const rejectedClaims: string[] = [];
  const mapping = proposalToMapping(p);
  const width = Math.max(0, ...rows.map((r) => r.length));
  const header = rows[p.headerRowIndex] ?? [];
  const check = (label: string, ok: boolean, detail: string) => {
    checks.push({ label, ok, detail });
    if (!ok) blockers.push(`${label}: ${detail}`);
  };

  // Structure: indices, headers, unique roles, required roles.
  check("Header row", p.headerRowIndex >= 0 && p.headerRowIndex < rows.length - 1, `row ${p.headerRowIndex + 1} of ${rows.length}`);
  const badIndex = p.columns.filter((c) => c.index < 0 || c.index >= width);
  check("Columns exist", badIndex.length === 0, badIndex.length ? `column(s) ${badIndex.map((c) => c.index).join(", ")} do not exist (the file has ${width})` : `${p.columns.length} column(s) mapped`);
  const wrongHeader = p.columns.filter((c) => c.index < width && norm(header[c.index] ?? "") !== norm(c.header));
  check("Column headers match the file", wrongHeader.length === 0, wrongHeader.length ? wrongHeader.map((c) => `column ${c.index} is “${header[c.index] ?? ""}”, not “${c.header}”`).join("; ") : "every mapped header is the file's own text");
  const used = p.columns.filter((c) => c.role !== "ignore");
  const dupRole = used.find((c, i) => used.findIndex((d) => d.role === c.role) !== i);
  const dupIndex = used.find((c, i) => used.findIndex((d) => d.index === c.index) !== i);
  check("Each role used once", !dupRole && !dupIndex, dupRole ? `role ${dupRole.role} is given twice` : dupIndex ? `column ${dupIndex.index} has two roles` : "no conflicts");
  const has = (role: CanonicalRole) => used.some((c) => c.role === role);
  const needed: CanonicalRole[] = ["description", ...(p.amount.mode === "debit_credit" ? (["debit", "credit"] as const) : p.amount.mode === "amount_with_indicator" ? (["amount", "direction"] as const) : (["amount"] as const))];
  const missing = needed.filter((r) => !has(r));
  if (!has("transaction_date") && !has("posting_date")) missing.unshift("transaction_date");
  check("Required fields present", missing.length === 0, missing.length ? `missing ${missing.join(", ")} for ${p.amount.mode} amounts` : `date, description and ${p.amount.mode} amounts`);

  const structuralOk = blockers.length === 0;
  const dataIdx = rows.map((_, i) => i).filter((i) => i > p.headerRowIndex && !ctx.summaryRowIndices?.has(i) && rows[i].some((c) => (c ?? "").trim()));
  const at = (i: number, role: CanonicalRole) => {
    const c = used.find((x) => x.role === role);
    return c ? (rows[i][c.index] ?? "").trim() : "";
  };
  const amountRoles = used.filter((c) => AMOUNT_ROLES.includes(c.role) && c.role !== "balance");

  // Currency: never invented. A currency column must hold ISO codes; a stated code must be evidenced and match the account.
  const currency = ctx.accountCurrency;
  if (structuralOk && has("currency")) {
    const codes = [...new Set(dataIdx.map((i) => at(i, "currency").toUpperCase()).filter(Boolean))];
    check("Currency column", codes.every(isCurrencyCode), codes.length ? `values ${codes.join(", ")}` : "empty");
  } else if (p.currency.code && p.currency.code !== ctx.accountCurrency) {
    const evidenced = rows.slice(0, p.headerRowIndex + 1).flat().concat(header).some((c) => (c ?? "").toUpperCase().includes(p.currency.code!));
    if (evidenced) blockers.push(`Currency: the statement says ${p.currency.code}, but the chosen account is in ${ctx.accountCurrency}. Choose the right account.`);
    else rejectedClaims.push(`The AI proposed currency ${p.currency.code}, which does not appear in the file; the account currency ${ctx.accountCurrency} is used.`);
  } else if (!p.currency.code) {
    checks.push({ label: "Currency", ok: true, detail: `not stated in the file; amounts are recorded in ${ctx.accountCurrency}, the currency of the account you chose for this file` });
  } else {
    checks.push({ label: "Currency", ok: true, detail: `${p.currency.code} (${p.currency.source}), the account's currency` });
  }

  // Number format: every amount must read with the proposed separator; the other separator must not also fit differently.
  if (structuralOk) {
    const cells = dataIdx.flatMap((i) => amountRoles.map((c) => (rows[i][c.index] ?? "").trim())).filter(Boolean);
    const cur = has("currency") ? "KWD" : currency;
    const fitsProposed = cells.filter((v) => parsesAmount(v, p.number.decimalSeparator, cur)).length;
    const other = p.number.decimalSeparator === "." ? "," : ".";
    const fitsOther = cells.filter((v) => parsesAmount(v, other, cur)).length;
    if (p.number.thousandsSeparator === p.number.decimalSeparator) blockers.push("Number format: the thousands and decimal separators cannot be the same.");
    // Rows that fail are judged below (they may be non-transaction rows); here: the format must fit the large majority.
    const proposedOk = cells.length === 0 || fitsProposed >= Math.ceil(cells.length * 0.9);
    check("Number format reads the amounts", proposedOk, `${fitsProposed}/${cells.length} amount cells read with “${p.number.decimalSeparator}” as the decimal separator`);
    const differs = cells.some((v) => {
      const a = parseDecimalAmount(cleanAmountText(v).text, cur, { decimalSeparator: p.number.decimalSeparator });
      const b = parseDecimalAmount(cleanAmountText(v).text, cur, { decimalSeparator: other });
      return a.ok && b.ok && plausibleAmount(v, other) && a.amountMinor !== b.amountMinor;
    });
    if (proposedOk && fitsOther === cells.length && differs) {
      confirmations.push({ id: "number_format", topic: "number_format", question: `Is “${p.number.decimalSeparator}” the decimal separator in this statement?`, why: `Every amount also reads with “${other}” as the decimal separator, giving different values.`, options: [{ value: p.number.decimalSeparator, label: `Yes — “${p.number.decimalSeparator}” is the decimal separator` }, { value: other, label: `No — “${other}” is the decimal separator` }], proposed: p.number.decimalSeparator });
    }
  }

  // Date format: decided by the whole file; the proposal is only a suggestion.
  let dateFormatCandidates: StatementDateFormat[] = [];
  if (structuralOk) {
    const values = dataIdx.flatMap((i) => DATE_ROLES.map((r) => at(i, r))).filter((v) => v && isDateCell(v));
    dateFormatCandidates = values.length ? detectDateFormats(values) : [];
    const proposed = p.date.format;
    if (!dateFormatCandidates.length) blockers.push("Date format: no supported date format reads the dates in this file. MoneyBhai supports " + STATEMENT_DATE_FORMATS.join(", ") + ".");
    else if (proposed !== "uncertain" && proposed !== "unsupported" && !dateFormatCandidates.includes(proposed)) {
      rejectedClaims.push(`The AI proposed the date format ${proposed}, which does not read every date in the file.`);
      if (dateFormatCandidates.length === 1) checks.push({ label: "Date format", ok: true, detail: `only ${dateFormatCandidates[0]} reads every date (the AI's ${proposed} was rejected)` });
    } else if (dateFormatCandidates.length === 1) checks.push({ label: "Date format", ok: true, detail: `only ${dateFormatCandidates[0]} reads every date` });
    if (dateFormatCandidates.length === 1) mapping.dateFormat = dateFormatCandidates[0];
    if (dateFormatCandidates.length > 1) {
      confirmations.push({
        id: "date_format", topic: "date_format", question: "Which date format does this statement use?",
        why: `Every date fits ${dateFormatCandidates.join(" and ")} — the file cannot prove which one is meant.`,
        options: dateFormatCandidates.map((f) => ({ value: f, label: f })), proposed: dateFormatCandidates.includes(proposed as StatementDateFormat) ? proposed : null,
      });
    }
    // Several dates per row (transaction, posting, value): which one is the transaction date decides the
    // month — never on the model's word alone when they differ.
    if (has("transaction_date")) {
      const txn = used.find((c) => c.role === "transaction_date")!;
      const others = used.filter((c) => c.role === "posting_date" || c.role === "value_date");
      const differing = others.map((o) => ({ o, rows: dataIdx.filter((i) => at(i, "transaction_date") && at(i, o.role) && at(i, "transaction_date") !== at(i, o.role)) })).filter((d) => d.rows.length);
      if (differing.length) {
        const { o, rows: diff } = differing[0];
        confirmations.push({
          id: "date_role", topic: "date_role", question: "Which column holds the date the transaction happened?",
          why: `“${txn.header}” and “${o.header}” differ on ${diff.length} row(s) (e.g. row ${diff[0] + 1}: ${at(diff[0], "transaction_date")} vs ${at(diff[0], o.role)}). The transaction date decides which month a transaction belongs to; posting and value dates are kept as evidence.`,
          options: [
            { value: "as_proposed", label: `“${txn.header}” (AI's choice)` },
            ...differing.map((d) => ({ value: `col:${d.o.index}`, label: `“${d.o.header}” (AI called it the ${d.o.role.replace("_", " ")})` })),
          ],
          proposed: "as_proposed",
        });
      }
    }
    if (has("posting_date") && !has("transaction_date")) {
      confirmations.push({ id: "posting_date", topic: "posting_date", question: "This file has only posting dates. Use them as the transaction dates?", why: "A posting date can differ from the day you paid; each row stays marked as posting-date based.", options: [{ value: "yes", label: "Yes — use the posting dates" }], proposed: null });
    }
  }

  // Indicator values: must exist in the column and cover every value in it.
  if (structuralOk && (p.amount.mode === "amount_with_indicator" || has("direction"))) {
    const values = [...new Set(dataIdx.map((i) => at(i, "direction")).filter(Boolean))];
    const vocab = p.amount.indicatorValues;
    const present = new Set(values.map((v) => norm(v)));
    const invented = vocab ? [...vocab.moneyOut, ...vocab.moneyIn].filter((v) => !present.has(norm(v))) : [];
    if (invented.length) {
      rejectedClaims.push(`The AI listed indicator value(s) not in the file: ${invented.join(", ")}.`);
      if (vocab) mapping.directionValues = { out: vocab.moneyOut.filter((v) => present.has(norm(v))), in: vocab.moneyIn.filter((v) => present.has(norm(v))) };
    }
    const stillUncovered = values.filter((v) => directionWith(mapping, v) === null);
    check("Indicator values covered", stillUncovered.length === 0, stillUncovered.length ? `no money-in/out meaning for ${stillUncovered.map((v) => `“${v}”`).join(", ")}` : `${values.join(", ")}`);
    const builtIn = values.every((v) => directionOf(v) !== null) && values.every((v) => directionOf(v) === directionWith(mapping, v));
    if (!stillUncovered.length && !builtIn && mapping.directionValues) {
      const outs = values.filter((v) => directionWith(mapping, v) === "out");
      const ins = values.filter((v) => directionWith(mapping, v) === "in");
      confirmations.push({ id: "indicator_values", topic: "indicator_values", question: `Treat ${outs.map((v) => `“${v}”`).join(", ") || "—"} as money out and ${ins.map((v) => `“${v}”`).join(", ") || "—"} as money in?`, why: "These indicator words are not standard debit/credit markers, so their meaning needs your confirmation.", options: [{ value: "yes", label: "Yes — that is what they mean" }], proposed: "yes" });
    }
  }

  // Sign of a signed amount column: hard evidence from the whole file overrides the proposal.
  if (structuralOk && p.amount.mode === "signed") {
    const cur = has("currency") ? "KWD" : currency;
    const num = (v: string) => {
      const t = cleanAmountText(v).text;
      const r = t ? parseDecimalAmount(t, cur, { decimalSeparator: p.number.decimalSeparator }) : null;
      return r?.ok ? r.amountMinor : null;
    };
    const sign = inferSign(
      dataIdx.map((i) => ({ amount: num(at(i, "amount")), balance: num(at(i, "balance")), direction: has("direction") ? directionWith(mapping, at(i, "direction")) : null, bankType: at(i, "bank_type"), description: at(i, "description") })),
      ctx.accountKind,
    );
    const proposed = p.amount.positiveMeans === "money_in" || p.amount.positiveMeans === "money_out" ? p.amount.positiveMeans : null;
    if (sign.certain) {
      mapping.positiveMeans = sign.positiveMeans;
      if (proposed && proposed !== sign.positiveMeans) rejectedClaims.push(`The AI proposed that a positive amount is ${proposed.replace("_", " ")}, but ${sign.reason.toLowerCase()} shows it is ${sign.positiveMeans.replace("_", " ")}.`);
      checks.push({ label: "Sign convention", ok: true, detail: `${sign.positiveMeans === "money_in" ? "positive = money in" : "positive = money out"} — ${sign.reason}` });
    } else {
      confirmations.push({
        id: "sign", topic: "sign", question: "Is a positive amount money in or money out?",
        why: `${sign.reason} Bank accounts and credit cards use opposite conventions, so this needs your confirmation.`,
        options: [{ value: "money_in", label: "Positive = money in (e.g. a bank account)" }, { value: "money_out", label: "Positive = money out (e.g. card charges)" }], proposed,
      });
    }
  }

  // Rows: apply the mapping to every row; failing rows are excluded only if they have no date or no amount.
  const exclusions: ExcludedRow[] = [];
  if (structuralOk) {
    // While the date format is still to be confirmed, any format that reads every date serves for this structural trial.
    const trialFormat = dateFormatCandidates.includes(mapping.dateFormat) ? mapping.dateFormat : (dateFormatCandidates[0] ?? mapping.dateFormat);
    const trial = applyMapping(rows, { ...mapping, dateFormat: trialFormat }, currency, { summaryRowIndices: ctx.summaryRowIndices });
    const aiKinds = new Map(p.rows.map((r) => [r.rowIndex, r]));
    const rowIndexOf = (rowRef: number) => p.headerRowIndex + rowRef;
    const dateCells = (i: number) => DATE_ROLES.map((r) => at(i, r)).filter(Boolean);
    const amountCells = (i: number) => amountRoles.map((c) => (rows[i][c.index] ?? "").trim()).filter(Boolean);
    const unreadable: string[] = [];
    for (const e of trial.errors) {
      const i = rowIndexOf(e.rowRef);
      const noDate = dateCells(i).every((v) => !isDateCell(v));
      const noAmount = amountCells(i).every((v) => !parsesAmount(v, mapping.decimalSeparator, has("currency") ? "KWD" : currency));
      const ai = aiKinds.get(i);
      if (noDate || noAmount) {
        exclusions.push({ rowIndex: i, rowRef: e.rowRef, text: (rows[i] ?? []).filter(Boolean).join(" | ").slice(0, 160), reason: `${noDate ? "no date" : "no amount"}${ai && ai.kind !== "transaction" ? ` · AI: ${ai.kind.replace(/_/g, " ")}` : ""}` });
      } else unreadable.push(`row ${i + 1}: ${e.message}`);
    }
    check("Every transaction row reads", unreadable.length === 0, unreadable.length ? unreadable.slice(0, 5).join("; ") : `${trial.rows.length} transaction row(s) read; ${trial.summaryRows.length} summary row(s) recognised`);
    // A row with a valid date and amount is never dropped on the model's word: the user decides.
    for (const r of p.rows) {
      if (r.kind === "transaction" || r.kind === "header" || r.kind === "preamble") continue;
      const rowRef = r.rowIndex - p.headerRowIndex;
      if (!trial.rows.some((d) => d.rowRef === rowRef)) continue;
      confirmations.push({
        id: `row_${r.rowIndex}`, topic: "row_type",
        question: `Row ${r.rowIndex + 1} (“${(rows[r.rowIndex] ?? []).filter(Boolean).join(" | ").slice(0, 100)}”): is it a transaction?`,
        why: `The AI says it is a ${r.kind.replace(/_/g, " ")} (${r.evidence.slice(0, 120)}), but it has a valid date and amount.`,
        options: [{ value: "keep", label: "Yes — keep it as a transaction" }, { value: "exclude", label: "No — leave it out" }], proposed: null,
      });
    }
    if (exclusions.length) {
      confirmations.push({
        id: "exclusions", topic: "exclusions",
        question: `Leave out ${exclusions.length} row(s) that are not transactions (balances, totals, notes)?`,
        why: "They have no date or no amount, so they cannot be transactions. They stay in the original file and are listed in the reconciliation.",
        options: [{ value: "yes", label: "Yes — they are not transactions" }], proposed: "yes",
      });
    }
  }

  // The model's own open questions are shown to the user and must be acknowledged.
  p.ambiguities.forEach((a, n) => {
    // A question MoneyBhai already asks deterministically is not asked twice.
    const covers: Partial<Record<(typeof AMBIGUITY_TOPICS)[number], ConfirmationTopic[]>> = { date_format: ["date_format"], sign_convention: ["sign"], posting_date: ["posting_date", "date_role"], number_format: ["number_format"], row_type: ["row_type", "exclusions"] };
    if ((covers[a.topic] ?? []).some((t) => confirmations.some((c) => c.topic === t))) return;
    confirmations.push({ id: `ai_question_${n}`, topic: "ai_question", question: a.question, why: `Raised by the AI about ${a.topic.replace(/_/g, " ")}${a.columnIndex !== null ? ` (column ${a.columnIndex + 1})` : ""}. Check the mapping; change it manually if it is wrong.`, options: [{ value: "checked", label: "I have checked this" }], proposed: null });
  });

  return { mapping, blockers, checks, confirmations, exclusions, rejectedClaims, dateFormatCandidates };
}

// ---------------------------------------------------------------------------
// 3. The user's answers → the mapping the deterministic engine applies
// ---------------------------------------------------------------------------

export interface FinalisedMapping {
  mapping: ColumnMapping;
  /** Rows to leave out (0-based file indices), confirmed by the user. */
  excludedRowIndices: number[];
  dateFormat: StatementDateFormat;
  positiveMeans: "money_in" | "money_out";
  usePostingDates: boolean;
}

export function finaliseMapping(v: ProposalVerification, answers: Readonly<Record<string, string>>): { ok: true; value: FinalisedMapping } | { ok: false; missing: string[] } {
  if (v.blockers.length) return { ok: false, missing: v.blockers };
  const missing = v.confirmations.filter((c) => !answers[c.id] || !c.options.some((o) => o.value === answers[c.id])).map((c) => c.question);
  if (missing.length) return { ok: false, missing };
  const mapping: ColumnMapping = { ...v.mapping };
  if (answers.date_format) mapping.dateFormat = answers.date_format as StatementDateFormat;
  if (answers.sign) mapping.positiveMeans = answers.sign as "money_in" | "money_out";
  if (answers.number_format) mapping.decimalSeparator = answers.number_format as "." | ",";
  if (answers.posting_date === "yes") mapping.postingDateIsTransactionDate = true;
  if (answers.date_role?.startsWith("col:")) {
    // The chosen column becomes the transaction date; the AI's transaction-date column takes its former role.
    const chosen = Number(answers.date_role.slice(4));
    const field = mapping.postingDateColumn === chosen ? "postingDateColumn" : mapping.valueDateColumn === chosen ? "valueDateColumn" : null;
    if (field) [mapping.dateColumn, mapping[field]] = [chosen, mapping.dateColumn];
  }
  const excluded = [
    ...(answers.exclusions === "yes" ? v.exclusions.map((e) => e.rowIndex) : []),
    ...v.confirmations.filter((c) => c.topic === "row_type" && answers[c.id] === "exclude").map((c) => Number(c.id.slice(4))),
  ];
  return { ok: true, value: { mapping, excludedRowIndices: [...new Set(excluded)].sort((a, b) => a - b), dateFormat: mapping.dateFormat, positiveMeans: mapping.positiveMeans, usePostingDates: !!mapping.postingDateIsTransactionDate } };
}

// ---------------------------------------------------------------------------
// 4. Reconciliation of the normalised records against the source
// ---------------------------------------------------------------------------

export interface NormalisationReconciliation {
  /** Rows after the header. */
  sourceRows: number;
  transactions: number;
  /** Summary rows plus rows the user confirmed are not transactions. */
  nonTransactionRows: number;
  blankRows: number;
  unreadableRows: number;
  /** sourceRows === transactions + nonTransactionRows + blankRows + unreadableRows */
  everyRowAccountedFor: boolean;
  /** Every amount equals its source cell's digits (independent re-read). */
  amountsMatchSource: boolean;
  amountMismatches: number[];
  moneyInMinor: number;
  moneyOutMinor: number;
  currency: string;
  balanceCheck: ApplyMappingResult["balanceCheck"];
  result: ApplyMappingResult;
}

/** Digits of the source cell, scaled to minor units, must equal the normalised amount's absolute value. */
function sourceMatches(cellText: string, minor: number, decimalSeparator: "." | ",", currency: string): boolean {
  const t = cleanAmountText(cellText).text.replace(/[\s  '()+-]/g, "");
  const [whole, fraction = ""] = t.split(decimalSeparator).length === 2 ? t.split(decimalSeparator) : [t, ""];
  const digits = whole.replace(/\D/g, "") + fraction;
  const scale = minorUnitExponent(currency) - fraction.length;
  if (scale < 0 || !digits) return false;
  return BigInt(digits) * 10n ** BigInt(scale) === BigInt(Math.abs(minor));
}

export function reconcileNormalisation(rows: string[][], mapping: ColumnMapping, accountCurrency: string, summaryRowIndices: ReadonlySet<number>): NormalisationReconciliation {
  const result = applyMapping(rows, mapping, accountCurrency, { summaryRowIndices });
  const data = rows.slice(mapping.headerRow + 1);
  const blankRows = data.filter((r) => r.every((c) => !(c ?? "").trim())).length;
  const amountMismatches: number[] = [];
  for (const d of result.rows) {
    const cells = data[d.rowRef - 1] ?? [];
    const cell = (i: number | null | undefined) => (i === null || i === undefined ? "" : (cells[i] ?? "").trim());
    const text = mapping.amountMode === "debit_credit" ? cell(d.amountMinor < 0 ? mapping.debitColumn : mapping.creditColumn) : cell(mapping.amountColumn);
    if (!sourceMatches(text, d.amountMinor, mapping.decimalSeparator, d.currency)) amountMismatches.push(d.rowRef);
  }
  const moneyIn = result.rows.filter((r) => r.amountMinor > 0).reduce((s, r) => s + r.amountMinor, 0);
  const moneyOut = result.rows.filter((r) => r.amountMinor < 0).reduce((s, r) => s - r.amountMinor, 0);
  return {
    sourceRows: data.length,
    transactions: result.rows.length,
    nonTransactionRows: result.summaryRows.length,
    blankRows,
    unreadableRows: result.errors.length,
    everyRowAccountedFor: data.length === result.rows.length + result.summaryRows.length + blankRows + result.errors.length,
    amountsMatchSource: amountMismatches.length === 0,
    amountMismatches,
    moneyInMinor: moneyIn,
    moneyOutMinor: moneyOut,
    currency: result.rows[0]?.currency ?? accountCurrency,
    balanceCheck: result.balanceCheck,
    result,
  };
}

/** Whether MoneyBhai's own analysis already reads the file without open questions. */
export function deterministicSufficient(s: { warnings: string[]; needs: { dateFormat: boolean; sign: boolean; postingDate: boolean } }, preview: ApplyMappingResult): boolean {
  return s.warnings.length === 0 && !s.needs.dateFormat && !s.needs.sign && !s.needs.postingDate && preview.errors.length === 0 && preview.rows.length > 0;
}

export { CANONICAL_ROLES as SCHEMA_ROLES };
