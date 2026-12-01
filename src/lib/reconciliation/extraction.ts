/**
 * Document extraction for the reconciliation skill.
 *
 *  - CSV / XLSX: deterministic column analysis and mapping (reuses
 *    src/lib/finance/columns.ts and csv.ts). Nothing is positional and
 *    ambiguous dates or signs need an explicit, quoted user confirmation.
 *  - Text-based PDF and plain text: the text is extracted locally into
 *    numbered lines (src/lib/files/pdf.ts). An interpreter (an LLM) reads the
 *    lines and proposes rows; EVERY row must cite its page and line, and the
 *    cited line must literally contain the date, the amount and the
 *    description. Lines that look like transactions but were neither
 *    extracted nor explicitly ignored are rejected, and stated statement
 *    totals and balances are reconciled exactly.
 *
 * Only rows dated in the target month are imported; the others are kept as
 * evidence on the document record. Pure functions over the Workspace.
 */
import { monthKey, parseStatementDate, type StatementDateFormat } from "@/lib/dates";
import { confirmNoActivity, importStatement } from "@/lib/finance/actions";
import { ROLE_LABELS, cleanAmountText, directionOf } from "@/lib/finance/columns";
import { applyMapping, suggestMapping, type DraftRow, type MappingSuggestion } from "@/lib/finance/csv";
import { newId } from "@/lib/finance/ids";
import { normaliseMerchant } from "@/lib/finance/normalise";
import type { ColumnMapping, MonthKey } from "@/lib/finance/types";
import { parseDecimalAmount } from "@/lib/money";
import type { TextPage } from "@/lib/files/pdf";
import type { InterpretedDocument } from "./schemas";
import type { DocumentKind, ExtractionMethod, InventoryItem, SourceDocument, StatementTotalsCheck, Workspace } from "./types";
import { SkillError, ensureMonth, recordDecision } from "./workspace";

export function documentKind(fileName: string): DocumentKind {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (ext === "csv" || ext === "tsv") return "csv";
  if (ext === "xlsx") return "xlsx";
  if (ext === "pdf") return "pdf";
  if (ext === "txt" || ext === "md" || ext === "text") return "text";
  throw new SkillError(`Unsupported file type ".${ext}". Supported: CSV/TSV, XLSX, text-based PDF and plain text.`);
}

export const monthBounds = (month: MonthKey) => {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, "0")}` };
};

const norm = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

// ---------------------------------------------------------------------------
// Tabular documents
// ---------------------------------------------------------------------------

export interface TabularAnalysis {
  suggestion: MappingSuggestion;
  columns: { index: number; header: string; role: string; samples: string[] }[];
  /** Questions that must be answered (by the user) before extraction. */
  questions: string[];
  preview: DraftRow[];
  rowErrors: { rowRef: number; message: string }[];
  rowCount: number;
  periodFromRows: { start: string; end: string } | null;
}

export function analyseTabular(rows: string[][], options: { country?: string; accountKind?: string; currency: string; summaryRowIndices?: ReadonlySet<number> }): TabularAnalysis {
  const suggestion = suggestMapping(rows, options);
  const questions: string[] = [...suggestion.warnings];
  if (suggestion.needs.dateFormat) questions.push(`The dates fit more than one format (${suggestion.dateFormatCandidates.join(", ")}). Which one does this statement use?${suggestion.dateFormatReason ? ` (${suggestion.dateFormatReason})` : ""}`);
  if (suggestion.needs.sign) questions.push(`The sign convention is not proven by balances, a direction column or bank types. ${suggestion.sign?.reason ?? ""} Is a positive amount money in or money out?`);
  if (suggestion.needs.postingDate) questions.push("Only posting dates exist. May they be used as transaction dates (each row will be marked as posting-date based)?");
  const mapped = applyMapping(rows, suggestion.mapping, options.currency, { summaryRowIndices: options.summaryRowIndices });
  const dates = mapped.rows.map((r) => r.txnDate).sort();
  return {
    suggestion,
    columns: suggestion.columns.map((c, i) => ({ index: c.index, header: c.header, role: ROLE_LABELS[suggestion.roles[i]] ?? suggestion.roles[i], samples: c.samples })),
    questions,
    preview: mapped.rows.slice(0, 12),
    rowErrors: mapped.errors,
    rowCount: mapped.rows.length,
    periodFromRows: dates.length ? { start: dates[0], end: dates.at(-1)! } : null,
  };
}

export interface Confirmation<T> {
  value: T;
  userStatement: string;
}

export interface TabularExtractionInput {
  fileName: string;
  fingerprint: string;
  kind: "csv" | "xlsx";
  sheet: string | null;
  rows: string[][];
  summaryRowIndices?: ReadonlySet<number>;
  /** The original file content as text (CSV) or flattened cells (XLSX), used to verify period evidence. */
  searchableText: string;
  accountId: string;
  month: MonthKey;
  documentType: string;
  /** Overrides to the suggested mapping (column indices, layout). */
  mappingOverride?: Partial<ColumnMapping>;
  dateFormat?: Confirmation<StatementDateFormat>;
  positiveMeans?: Confirmation<"money_in" | "money_out">;
  usePostingDates?: Confirmation<true>;
  /** Statement period printed in the file (evidence must appear in it) or confirmed by the user. */
  period?: { start: string; end: string; evidence?: string; userStatement?: string };
  acceptBalanceMismatch?: Confirmation<true>;
  /** The user accepted a column mapping proposed by AI (recorded in the audit trail with its source). */
  mappingConfirmation?: Confirmation<{ source: "ai_proposed"; provider: string; model: string | null }>;
  country?: string;
  now?: Date;
}

export interface ExtractionOutcome {
  ws: Workspace;
  document: SourceDocument | null;
  alreadyImported: boolean;
  messages: string[];
}

export function extractTabular(ws0: Workspace, input: TabularExtractionInput): ExtractionOutcome {
  const now = input.now ?? new Date();
  let ws = ensureMonth(ws0, input.month, now);
  const account = ws.engine.accounts.find((a) => a.id === input.accountId);
  if (!account) throw new SkillError(`Unknown account "${input.accountId}". Add it first (decision add_account).`);
  const suggestion = suggestMapping(input.rows, { country: input.country ?? ws.engine.profile.country, accountKind: account.kind, summaryRowIndices: input.summaryRowIndices });

  const problems: string[] = [];
  // A user-confirmed AI-proposed mapping was verified against every row by verifyProposal (its own header row,
  // date and sign evidence); the local analysis' questions do not apply to it, but its explicit confirmations must be present.
  const aiMapping = !!input.mappingConfirmation;
  if (aiMapping) {
    if (!input.dateFormat) problems.push("An AI-proposed mapping needs the confirmed date format.");
    if ((input.mappingOverride?.amountMode ?? suggestion.mapping.amountMode) === "signed" && !input.positiveMeans) problems.push("An AI-proposed mapping with signed amounts needs the confirmed sign convention.");
    if (input.mappingOverride?.dateColumn == null && input.mappingOverride?.postingDateColumn != null && !input.usePostingDates) problems.push("Only posting dates exist: ask the user before using them as transaction dates.");
  }
  if (!aiMapping && suggestion.needs.dateFormat && !input.dateFormat) problems.push(`Ambiguous date format (${suggestion.dateFormatCandidates.join(" or ")}): ask the user and pass the confirmed format.`);
  if (!aiMapping && suggestion.needs.sign && !input.positiveMeans && input.mappingOverride?.positiveMeans === undefined) problems.push("Unproven sign convention: ask the user whether a positive amount is money in or money out.");
  if (!aiMapping && suggestion.needs.postingDate && !input.usePostingDates) problems.push("Only posting dates exist: ask the user before using them as transaction dates.");
  if (!aiMapping && input.dateFormat && suggestion.dateFormatCandidates.length && !suggestion.dateFormatCandidates.includes(input.dateFormat.value)) {
    problems.push(`The confirmed date format ${input.dateFormat.value} does not fit the values (candidates: ${suggestion.dateFormatCandidates.join(", ")}).`);
  }
  if (problems.length) throw new SkillError(`Cannot extract ${input.fileName} yet:\n- ${problems.join("\n- ")}`);

  const mapping: ColumnMapping = {
    ...suggestion.mapping,
    ...input.mappingOverride,
    ...(input.dateFormat ? { dateFormat: input.dateFormat.value } : {}),
    ...(input.positiveMeans ? { positiveMeans: input.positiveMeans.value } : {}),
    ...(input.usePostingDates ? { postingDateIsTransactionDate: true } : {}),
  };
  const mapped = applyMapping(input.rows, mapping, account.currency, { summaryRowIndices: input.summaryRowIndices });
  if (mapped.errors.length) {
    throw new SkillError(`${mapped.errors.length} row(s) of ${input.fileName} could not be read exactly — nothing was imported. Fix the mapping or ask the user:\n${mapped.errors.slice(0, 15).map((e) => `- row ${e.rowRef}: ${e.message}`).join("\n")}`);
  }
  if (mapped.rows.length === 0) throw new SkillError(`${input.fileName} has no transaction rows with this mapping.`);
  if (mapped.balanceCheck === "failed" && !input.acceptBalanceMismatch) {
    throw new SkillError(`The running balance does not reconcile at data row(s) ${mapped.balanceMismatches.slice(0, 10).join(", ")}. Rows may be missing or a sign misread. Nothing was imported.`);
  }

  const line = (rowRef: number) => mapping.headerRow + 1 + rowRef;
  const rows: DraftRow[] = mapped.rows.map((r) => ({ ...r, sourceRef: `${input.sheet ? `sheet "${input.sheet}", ` : ""}line ${line(r.rowRef)}`, extractionMethod: "tabular_mapping" }));
  let periodEvidence: string | null = null;
  let periodSource: SourceDocument["periodSource"] = "derived_from_rows";
  if (input.period) {
    if (input.period.evidence) {
      if (!norm(input.searchableText).includes(norm(input.period.evidence))) throw new SkillError(`The period evidence “${input.period.evidence}” does not appear in ${input.fileName}.`);
      periodEvidence = input.period.evidence;
      periodSource = "statement_declared";
    } else if (input.period.userStatement) {
      periodEvidence = `User: “${input.period.userStatement}”`;
      periodSource = "user_confirmed";
    } else throw new SkillError("A statement period needs evidence from the file or the user's confirmation.");
  }

  const confirmations = [input.mappingConfirmation, input.dateFormat, input.positiveMeans, input.usePostingDates, input.acceptBalanceMismatch].filter(Boolean) as Confirmation<unknown>[];
  for (const c of confirmations) ws = recordDecision(ws, { month: input.month, kind: "extraction_confirmation", userStatement: c.userStatement, input: { file: input.fileName, value: c.value }, result: `Applied to ${input.fileName}` }, now);

  return importDocumentRows(ws, {
    fileName: input.fileName,
    fingerprint: input.fingerprint,
    kind: input.kind,
    sheet: input.sheet,
    accountId: input.accountId,
    month: input.month,
    documentType: input.documentType,
    rows,
    rowsRead: mapped.rows.length,
    extractionMethod: "tabular_mapping",
    period: input.period ? { start: input.period.start, end: input.period.end } : null,
    periodSource,
    periodEvidence,
    balanceCheck: mapped.balanceCheck,
    statementTotals: [],
    mapping,
    now,
  });
}

// ---------------------------------------------------------------------------
// Interpreted (PDF / text) documents
// ---------------------------------------------------------------------------

export const DATE_SCAN: Record<StatementDateFormat, RegExp> = {
  "YYYY-MM-DD": /\b\d{4}-\d{1,2}-\d{1,2}\b/g,
  "DD/MM/YYYY": /\b\d{1,2}\/\d{1,2}\/\d{4}\b/g,
  "MM/DD/YYYY": /\b\d{1,2}\/\d{1,2}\/\d{4}\b/g,
  "DD.MM.YYYY": /\b\d{1,2}\.\d{1,2}\.\d{4}\b/g,
  "DD-MM-YYYY": /\b\d{1,2}-\d{1,2}-\d{4}\b/g,
  "MM-DD-YYYY": /\b\d{1,2}-\d{1,2}-\d{4}\b/g,
  "YYYY/MM/DD": /\b\d{4}\/\d{1,2}\/\d{1,2}\b/g,
  "DD MMM YYYY": /\b\d{1,2}[\s\-/][A-Za-z]{3,9}[\s\-/,]+\d{4}\b/g,
};
const AMOUNT_SCAN = /\d[\d,.' ]*[.,]\d{2}\b/;

export function datesOnLine(text: string, format: StatementDateFormat): string[] {
  return [...text.matchAll(DATE_SCAN[format])].map((m) => parseStatementDate(m[0], format)).flatMap((r) => (r.ok ? [r.isoDate] : []));
}

export interface InterpretedValidation {
  rows: DraftRow[];
  errors: string[];
  statementTotals: StatementTotalsCheck[];
  period: { start: string; end: string; evidence: string } | null;
}

/** Deterministically check an interpreter's rows against the document's own lines. Never trusts the interpreter. */
export function validateInterpretedRows(pages: readonly TextPage[], doc: InterpretedDocument, accountCurrency: string): InterpretedValidation {
  const errors: string[] = [];
  const lineAt = (page: number, line: number) => pages.find((p) => p.page === page)?.lines.find((l) => l.line === line)?.text ?? null;
  const context = (page: number, line: number) => [0, 1, 2].map((d) => lineAt(page, line + d) ?? "").join(" ");
  const checkEvidence = (what: string, ev: { page: number; line: number; text: string }) => {
    const text = lineAt(ev.page, ev.line);
    if (text === null) errors.push(`${what}: page ${ev.page} line ${ev.line} does not exist.`);
    else if (!norm(text).includes(norm(ev.text))) errors.push(`${what}: “${ev.text}” is not on page ${ev.page} line ${ev.line} (“${text}”).`);
    return text;
  };
  if (doc.currency !== accountCurrency) errors.push(`The document currency ${doc.currency} differs from the account currency ${accountCurrency}. Use the matching account; rates are never invented.`);
  const opts = { decimalSeparator: doc.decimalSeparator };
  const parseAmount = (text: string) => {
    const cleaned = cleanAmountText(text);
    const parsed = parseDecimalAmount(cleaned.text, doc.currency, opts);
    return parsed.ok ? { minor: Math.abs(parsed.amountMinor), negative: parsed.amountMinor < 0, marker: cleaned.marker, error: null } : { minor: 0, negative: false, marker: null, error: parsed.error };
  };

  const rows: DraftRow[] = [];
  const cited = new Set<string>();
  doc.rows.forEach((r, i) => {
    const label = `Row ${i + 1} (page ${r.page}, line ${r.line})`;
    const key = `${r.page}:${r.line}`;
    if (cited.has(key)) errors.push(`${label}: another row already cites this line; each transaction must cite its own line.`);
    cited.add(key);
    const text = lineAt(r.page, r.line);
    if (text === null) return void errors.push(`${label}: the line does not exist.`);
    const n = norm(text);
    if (!n.includes(norm(r.dateText))) errors.push(`${label}: date “${r.dateText}” is not on the line “${text}”.`);
    if (!n.includes(norm(r.amountText))) errors.push(`${label}: amount “${r.amountText}” is not on the line “${text}”.`);
    if (r.postingDateText && !n.includes(norm(r.postingDateText))) errors.push(`${label}: posting date “${r.postingDateText}” is not on the line.`);
    if (!norm(context(r.page, r.line)).includes(norm(r.description))) errors.push(`${label}: description “${r.description}” is not on the line (or the two lines below it).`);
    const date = parseStatementDate(r.dateText, doc.dateFormat);
    if (!date.ok) return void errors.push(`${label}: ${date.error}`);
    let postingDate: string | null = null;
    if (r.postingDateText) {
      const p = parseStatementDate(r.postingDateText, doc.dateFormat);
      if (!p.ok) return void errors.push(`${label}: posting date ${p.error}`);
      postingDate = p.isoDate;
    }
    const amt = parseAmount(r.amountText);
    if (amt.error) return void errors.push(`${label}: ${amt.error}`);
    if (amt.minor === 0) return void errors.push(`${label}: zero amount.`);
    const marker = amt.marker ?? directionOf(r.bankType ?? "");
    if (marker && (marker === "out") !== (r.direction === "money_out")) errors.push(`${label}: the line marks this as ${marker === "out" ? "money out (DR)" : "money in (CR)"} but the row says ${r.direction}.`);
    const posting = r.dateKind === "posting";
    rows.push({
      rowRef: i + 1,
      txnDate: date.isoDate,
      postingDate: posting ? date.isoDate : postingDate,
      dateUncertain: posting,
      dateSource: posting ? "posting" : "transaction",
      description: r.description,
      merchant: normaliseMerchant(r.description),
      amountMinor: r.direction === "money_out" ? -amt.minor : amt.minor,
      currency: doc.currency,
      reference: r.reference,
      balanceMinor: null,
      bankType: r.bankType,
      sourceRef: `page ${r.page}, line ${r.line}`,
      extractionMethod: "llm_interpreted_evidence_validated",
    });
  });

  // Completeness: a line with a date and an amount must be a row or be explicitly ignored with a reason.
  const ignored = new Set(doc.ignoredLines.map((l) => `${l.page}:${l.line}`));
  for (const page of pages) {
    for (const l of page.lines) {
      const key = `${page.page}:${l.line}`;
      if (cited.has(key) || ignored.has(key)) continue;
      if (datesOnLine(l.text, doc.dateFormat).length > 0 && AMOUNT_SCAN.test(l.text)) errors.push(`Page ${page.page} line ${l.line} looks like a transaction but was neither extracted nor ignored: “${l.text}”.`);
    }
  }

  // Stated totals and balances must reconcile exactly with the extracted rows.
  const statementTotals: StatementTotalsCheck[] = [];
  const out = rows.filter((r) => r.amountMinor < 0).reduce((a, r) => a - r.amountMinor, 0);
  const inn = rows.filter((r) => r.amountMinor > 0).reduce((a, r) => a + r.amountMinor, 0);
  const stated = doc.statedTotals;
  const statedMinor = (what: string, v: { amount: string; evidence: { page: number; line: number; text: string } } | null) => {
    if (!v) return null;
    checkEvidence(what, v.evidence);
    if (!norm(v.evidence.text).includes(norm(v.amount))) errors.push(`${what}: the evidence text does not contain “${v.amount}”.`);
    const a = parseAmount(v.amount);
    if (a.error) {
      errors.push(`${what}: ${a.error}`);
      return null;
    }
    return a.negative || a.marker === "out" ? -a.minor : a.minor;
  };
  const totalOut = statedMinor("Total money out", stated.totalMoneyOut);
  const totalIn = statedMinor("Total money in", stated.totalMoneyIn);
  const opening = statedMinor("Opening balance", stated.openingBalance);
  const closing = statedMinor("Closing balance", stated.closingBalance);
  if (totalOut !== null) statementTotals.push({ check: "Stated total money out = extracted rows", statedMinor: Math.abs(totalOut), computedMinor: out, ok: Math.abs(totalOut) === out });
  if (totalIn !== null) statementTotals.push({ check: "Stated total money in = extracted rows", statedMinor: Math.abs(totalIn), computedMinor: inn, ok: Math.abs(totalIn) === inn });
  if (opening !== null && closing !== null) statementTotals.push({ check: "Opening balance + money in − money out = closing balance", statedMinor: closing, computedMinor: opening + inn - out, ok: opening + inn - out === closing });
  for (const t of statementTotals) if (!t.ok) errors.push(`${t.check}: stated ${t.statedMinor}, extracted ${t.computedMinor} (minor units). Rows are missing, extra or misread.`);

  let period: InterpretedValidation["period"] = null;
  if (doc.statementPeriod) {
    const text = checkEvidence("Statement period", doc.statementPeriod.evidence);
    if (text !== null) {
      const found = datesOnLine(text, doc.dateFormat);
      if (!found.includes(doc.statementPeriod.start) || !found.includes(doc.statementPeriod.end)) errors.push(`Statement period: ${doc.statementPeriod.start} – ${doc.statementPeriod.end} is not what page ${doc.statementPeriod.evidence.page} line ${doc.statementPeriod.evidence.line} says (“${text}”).`);
    }
    period = { start: doc.statementPeriod.start, end: doc.statementPeriod.end, evidence: `page ${doc.statementPeriod.evidence.page}, line ${doc.statementPeriod.evidence.line}: “${doc.statementPeriod.evidence.text}”` };
  }
  return { rows, errors, statementTotals, period };
}

export interface InterpretedExtractionInput {
  fileName: string;
  fingerprint: string;
  kind: "pdf" | "text";
  pages: readonly TextPage[];
  interpretation: InterpretedDocument;
  accountId: string;
  month: MonthKey;
  usePostingDates?: Confirmation<true>;
  now?: Date;
}

export function extractInterpreted(ws0: Workspace, input: InterpretedExtractionInput): ExtractionOutcome {
  const now = input.now ?? new Date();
  let ws = ensureMonth(ws0, input.month, now);
  const account = ws.engine.accounts.find((a) => a.id === input.accountId);
  if (!account) throw new SkillError(`Unknown account "${input.accountId}".`);
  if (input.pages.every((p) => p.lines.length === 0)) throw new SkillError(`${input.fileName} contains no extractable text (it may be scanned). OCR is not supported; ask the user for a text-based PDF, CSV or the figures.`);
  const v = validateInterpretedRows(input.pages, input.interpretation, account.currency);
  if (v.errors.length) throw new SkillError(`The interpreted rows of ${input.fileName} failed validation — nothing was imported:\n- ${v.errors.slice(0, 25).join("\n- ")}`);
  if (v.rows.length === 0) throw new SkillError(`No rows were interpreted from ${input.fileName}. If it truly has no activity, record no_activity with the user's confirmation.`);
  if (v.rows.some((r) => r.dateSource === "posting") && !input.usePostingDates) throw new SkillError("Some rows only have posting dates: ask the user before using them as transaction dates.");
  ws = {
    ...ws,
    interpretations: [...ws.interpretations, { id: newId("int", now), at: now.toISOString(), month: input.month, kind: "document_rows", by: input.interpretation.by, summary: `${input.fileName}: ${v.rows.length} rows interpreted and validated against their cited lines; ${input.interpretation.ignoredLines.length} lines ignored with reasons.` }],
  };
  if (input.usePostingDates) ws = recordDecision(ws, { month: input.month, kind: "extraction_confirmation", userStatement: input.usePostingDates.userStatement, input: { file: input.fileName, usePostingDates: true }, result: "Posting dates used as transaction dates (flagged per row)." }, now);
  return importDocumentRows(ws, {
    fileName: input.fileName,
    fingerprint: input.fingerprint,
    kind: input.kind,
    sheet: null,
    accountId: input.accountId,
    month: input.month,
    documentType: input.interpretation.documentType,
    rows: v.rows,
    rowsRead: v.rows.length,
    extractionMethod: "llm_interpreted_evidence_validated",
    period: v.period,
    periodSource: v.period ? "statement_declared" : "derived_from_rows",
    periodEvidence: v.period?.evidence ?? null,
    balanceCheck: v.statementTotals.some((t) => t.check.startsWith("Opening")) ? "passed" : "not_available",
    statementTotals: v.statementTotals,
    mapping: null,
    now,
  });
}

// ---------------------------------------------------------------------------
// Shared import step and inventory update
// ---------------------------------------------------------------------------

interface ImportRowsInput {
  fileName: string;
  fingerprint: string;
  kind: DocumentKind;
  sheet: string | null;
  accountId: string;
  month: MonthKey;
  documentType: string;
  rows: DraftRow[];
  rowsRead: number;
  extractionMethod: ExtractionMethod;
  period: { start: string; end: string } | null;
  periodSource: SourceDocument["periodSource"];
  periodEvidence: string | null;
  balanceCheck: SourceDocument["balanceCheck"];
  statementTotals: StatementTotalsCheck[];
  mapping: ColumnMapping | null;
  now: Date;
}

function importDocumentRows(ws: Workspace, input: ImportRowsInput): ExtractionOutcome {
  const docId = `${input.fingerprint.slice(0, 16)}${input.sheet ? `#${input.sheet}` : ""}`;
  const fingerprint = `${input.fingerprint}${input.sheet ? `#${input.sheet}` : ""}`;
  if (ws.documents.some((d) => d.id === docId && d.accountId === input.accountId)) {
    return { ws, document: null, alreadyImported: true, messages: [`${input.fileName}${input.sheet ? ` › ${input.sheet}` : ""} was already extracted for this account — nothing changed.`] };
  }
  const inMonth = input.rows.filter((r) => monthKey(r.txnDate) === input.month);
  const outside = input.rows.filter((r) => monthKey(r.txnDate) !== input.month);
  const messages: string[] = [];
  let engine = ws.engine;
  let imported = 0;
  let skippedDuplicate = 0;
  let skippedLockedMonth = 0;
  if (inMonth.length) {
    const outcome = importStatement(engine, {
      accountId: input.accountId,
      fileName: input.fileName + (input.sheet ? ` › ${input.sheet}` : ""),
      fileFingerprint: fingerprint,
      rows: inMonth,
      balanceCheck: input.balanceCheck,
      mapping: input.mapping ?? undefined,
      origin: input.kind,
      now: input.now,
    });
    engine = outcome.state;
    imported = outcome.imported;
    skippedDuplicate = outcome.skippedDuplicate;
    skippedLockedMonth = outcome.skippedLockedMonth;
    if (outcome.alreadyImported) messages.push("This file was already imported for this account (same fingerprint).");
    if (skippedDuplicate) messages.push(`${skippedDuplicate} row(s) already exist from an overlapping document (same account, dates, amount, merchant and reference) and were not added again. Genuine identical purchases inside one document are kept.`);
    if (skippedLockedMonth) messages.push(`${skippedLockedMonth} row(s) belong to an approved month and were not added.`);
  } else messages.push(`No rows of this document are dated in ${input.month}.`);
  if (outside.length) messages.push(`${outside.length} row(s) are dated outside ${input.month} (by transaction date) and are kept as evidence only.`);

  const document: SourceDocument = {
    id: docId,
    fileName: input.fileName,
    fingerprint: input.fingerprint,
    kind: input.kind,
    documentType: input.documentType,
    accountId: input.accountId,
    month: input.month,
    sheet: input.sheet,
    periodStart: input.period?.start ?? input.rows.map((r) => r.txnDate).sort()[0] ?? null,
    periodEnd: input.period?.end ?? input.rows.map((r) => r.txnDate).sort().at(-1) ?? null,
    periodSource: input.periodSource,
    periodEvidence: input.periodEvidence,
    extractionMethod: input.extractionMethod,
    rowsRead: input.rowsRead,
    rowsInMonth: inMonth.length,
    imported,
    skippedDuplicate,
    skippedLockedMonth,
    rowErrors: [],
    balanceCheck: input.balanceCheck,
    statementTotals: input.statementTotals,
    outsideMonthRows: outside.map((r) => ({ rowRef: r.rowRef, sourceRef: r.sourceRef ?? `row ${r.rowRef}`, txnDate: r.txnDate, description: r.description, amountMinor: r.amountMinor, currency: r.currency })),
    mapping: input.mapping,
    addedAt: input.now.toISOString(),
  };
  let next: Workspace = { ...ws, engine, documents: [...ws.documents, document], updatedAt: input.now.toISOString() };
  const session = next.months[input.month];
  if (session?.sourceGate) {
    // A document arriving after the user confirmed their sources reopens the source gate; the mandatory questions are then asked again.
    next = { ...next, months: { ...next.months, [input.month]: { ...session, sourceGate: null } } };
    messages.push("This document arrived after the user confirmed all sources: ask them to confirm sources again, then ask the mandatory questions again.");
  }
  return { ws: refreshInventory(next, input.month, input.accountId), document, alreadyImported: false, messages };
}

/** Recompute an account's inventory item from its documents (declared or user-confirmed periods only prove coverage). */
export function refreshInventory(ws: Workspace, month: MonthKey, accountId: string): Workspace {
  const s = ws.months[month];
  if (!s) return ws;
  const prev: InventoryItem = s.inventory[accountId] ?? { accountId, status: "expected", documentIds: [], coverageStart: null, coverageEnd: null, note: null, userStatement: null };
  if (prev.status === "no_activity" || prev.status === "missing") {
    // An explicit user statement stands until documents arrive.
    const docsNow = ws.documents.filter((d) => d.accountId === accountId && d.month === month);
    if (docsNow.length === 0) return ws;
  }
  const docs = ws.documents.filter((d) => d.accountId === accountId && d.month === month);
  const { start, end } = monthBounds(month);
  const proven = docs.filter((d) => d.periodSource !== "derived_from_rows" && d.periodStart && d.periodEnd).map((d) => ({ s: d.periodStart!, e: d.periodEnd! })).sort((a, b) => a.s.localeCompare(b.s));
  // Union of proven periods, checking for gaps inside the month.
  let covered = start;
  let gap: string | null = null;
  for (const p of proven) {
    if (p.e < covered) continue;
    if (p.s > covered) {
      gap = `${covered} – ${p.s}`;
      break;
    }
    const nextDay = new Date(Date.parse(`${p.e}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    if (nextDay > covered) covered = nextDay;
  }
  const fullyCovered = !gap && covered > end;
  const allDates = docs.flatMap((d) => [d.periodStart, d.periodEnd]).filter((x): x is string => Boolean(x)).sort();
  let status: InventoryItem["status"] = docs.length === 0 ? prev.status : fullyCovered ? "complete" : proven.length ? "incomplete" : "received";
  let note = docs.length === 0 ? prev.note : fullyCovered ? "Statement period(s) cover the whole month." : proven.length ? `Proven coverage has a gap: ${gap ?? `${covered} – ${end}`}.` : "Coverage is not proven: the document does not state its period. Confirm with the user that it covers the whole month.";
  if (prev.userStatement && (prev.status === "complete" || prev.status === "incomplete") && !fullyCovered && docs.length && prev.documentIds.length === docs.length) {
    status = prev.status;
    note = prev.note;
  }
  const item: InventoryItem = { ...prev, status, documentIds: docs.map((d) => d.id), coverageStart: allDates[0] ?? null, coverageEnd: allDates.at(-1) ?? null, note, userStatement: status === prev.status ? prev.userStatement : null };
  return { ...ws, months: { ...ws.months, [month]: { ...s, inventory: { ...s.inventory, [accountId]: item } } } };
}

export interface InventoryUpdate {
  month: MonthKey;
  accountId: string;
  /** covered_by_history: an imported historical month — the user confirms their workbook already covers this account. */
  action: "confirm_coverage" | "accept_gap" | "missing" | "no_activity" | "reopen" | "covered_by_history";
  userStatement: string;
  now?: Date;
}

/** User statements about an account's documents for the month. */
export function updateInventory(ws0: Workspace, u: InventoryUpdate): Workspace {
  const now = u.now ?? new Date();
  const ws = ensureMonth(ws0, u.month, now);
  const s = ws.months[u.month];
  const item = s.inventory[u.accountId];
  if (!item) throw new SkillError(`Account "${u.accountId}" is not in the ${u.month} inventory.`);
  if (!u.userStatement.trim()) throw new SkillError("Quote the user's statement.");
  let patch: Partial<InventoryItem>;
  switch (u.action) {
    case "confirm_coverage":
      if (item.documentIds.length === 0) throw new SkillError("No document has been received for this account.");
      patch = { status: "complete", note: "The user confirmed the received document(s) cover the whole month.", userStatement: u.userStatement };
      break;
    case "accept_gap":
      if (item.status !== "incomplete" && item.status !== "received") throw new SkillError("There is no coverage gap to accept.");
      patch = { status: "complete", note: `The user confirmed there was no activity in the uncovered part of the month. Previous note: ${item.note ?? ""}`, userStatement: u.userStatement };
      break;
    case "missing":
      patch = { status: "missing", note: "The user cannot supply this statement. The month cannot be approved while it is missing.", userStatement: u.userStatement };
      break;
    case "no_activity":
      if (item.documentIds.some((id) => ws.documents.find((d) => d.id === id)?.rowsInMonth)) throw new SkillError("This account has transactions this month; it cannot be marked as no activity.");
      patch = { status: "no_activity", note: "The user explicitly confirmed no activity this month.", userStatement: u.userStatement };
      break;
    case "reopen":
      patch = { status: item.documentIds.length ? "received" : "expected", userStatement: null, note: "Reset by the user." };
      break;
    case "covered_by_history":
      if (s.kind !== "historical_workbook") throw new SkillError("Only an imported historical month can be covered by the historical workbook.");
      patch = { status: "complete", note: "The user confirmed their historical workbook already covers this account for the month.", userStatement: u.userStatement };
      break;
  }
  let engine = u.action === "no_activity" ? confirmNoActivity(ws.engine, u.month, u.accountId) : ws.engine;
  if (u.action === "covered_by_history") engine = { ...engine, resolutions: { ...engine.resolutions, coverage: { ...engine.resolutions.coverage, [`${u.month}|${u.accountId}`]: "historical_workbook" } } };
  const next = { ...ws, engine, months: { ...ws.months, [u.month]: { ...s, inventory: { ...s.inventory, [u.accountId]: { ...item, ...patch } } } } };
  return recordDecision(next, { month: u.month, kind: `inventory_${u.action}`, userStatement: u.userStatement, input: { accountId: u.accountId }, result: `${u.accountId}: ${patch.status}` }, now);
}

export function confirmSourceGate(ws: Workspace, month: MonthKey, userStatement: string, now: Date = new Date()): Workspace {
  if (!userStatement.trim()) throw new SkillError("Quote the user's confirmation that every source has been supplied.");
  const s = ws.months[month];
  if (!s) throw new SkillError(`No session for ${month}.`);
  const next = { ...ws, months: { ...ws.months, [month]: { ...s, sourceGate: { confirmedAt: now.toISOString(), userStatement } } } };
  return recordDecision(next, { month, kind: "source_gate", userStatement, input: null, result: "User confirmed all sources for the month were supplied." }, now);
}
