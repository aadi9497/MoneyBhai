/**
 * Drives the reconciliation skill's library functions over the synthetic
 * fixtures exactly as scripts/moneybhai-skill.ts does (minus file I/O of the
 * workspace), so tests can stop at any gate.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsvText } from "@/lib/finance/csv";
import { sheetRows, suggestHistoricalMapping, suggestLabelMaps } from "@/lib/finance/workbook";
import { TYPE_LABELS } from "@/lib/format";
import { pdfTextPages, plainTextPages } from "@/lib/files/pdf";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { parseDecimalAmount } from "@/lib/money";
import {
  applyDecisions,
  applySuggestions,
  approveMonthFromPreview,
  buildPreview,
  clarificationsInput,
  confirmSourceGate,
  createWorkspace,
  decisionsInput,
  extractInterpreted,
  extractTabular,
  importGenericHistory,
  interpretedDocument,
  onboardingInput,
  recordClarifications,
  recordPreview,
  suggestionsInput,
  type Workspace,
} from "@/lib/reconciliation";

export const SKILL_FIXTURES = join(process.cwd(), "fixtures", "reconciliation-skill");
export const DOCS = join(SKILL_FIXTURES, "documents");
export const SCENARIO = join(SKILL_FIXTURES, "scenario");
export const NOW = new Date("2026-10-05T10:00:00Z");

export const json = (path: string): unknown => JSON.parse(readFileSync(join(SKILL_FIXTURES, path), "utf8"));
export const bytesOf = (name: string) => new Uint8Array(readFileSync(join(DOCS, name)));
export const expected = json("expected.json") as Record<string, Record<string, unknown>>;
/** Decimal string → minor units (2-decimal currency). */
export const minor = (s: string) => {
  const r = parseDecimalAmount(s, "INR");
  if (!r.ok) throw new Error(r.error);
  return r.amountMinor;
};

export async function csvDoc(name: string) {
  const bytes = bytesOf(name);
  const text = new TextDecoder().decode(bytes);
  return { name, text, rows: parseCsvText(text).rows, fingerprint: await sha256HexBytes(bytes) };
}

export async function xlsxDoc(name: string) {
  const bytes = bytesOf(name);
  const grids = await readWorkbook(bytes);
  return { name, grids, sheets: grids.map(sheetRows), fingerprint: await sha256HexBytes(bytes) };
}

export async function pdfDoc(name: string) {
  const bytes = bytesOf(name);
  return { name, pages: await pdfTextPages(bytes), fingerprint: await sha256HexBytes(bytes) };
}

export function textDoc(name: string) {
  return { name, pages: plainTextPages(readFileSync(join(DOCS, name), "utf8")) };
}

export type Stage = "onboarded" | "history" | "extracted" | "suggested" | "clarified" | "decided";

export async function runScenario(until: Stage = "decided"): Promise<Workspace> {
  let ws = createWorkspace(onboardingInput.parse(json("scenario/onboarding.json")), "2026-09", NOW);
  if (until === "onboarded") return ws;

  const history = await xlsxDoc("expense-tracker-2026-jul-aug.xlsx");
  const sheets = history.sheets.filter((s) => s.rows.length > 1);
  const mapping = suggestHistoricalMapping(sheets[0].rows);
  const labels = suggestLabelMaps(sheets, mapping, { categories: ws.engine.categories, accounts: ws.engine.accounts, typeLabels: TYPE_LABELS });
  ws = importGenericHistory(ws, { fileName: history.name, fingerprint: history.fingerprint, sheets, mapping, labels, defaultAccountId: "lotus-savings", userStatement: "Yes, that mapping is right: these are my July and August records, already final.", now: NOW }).ws;
  // Imported months are drafts until the user approves each preview explicitly.
  for (const month of ["2026-07", "2026-08"]) {
    const p = buildPreview(ws, month, NOW);
    ws = approveMonthFromPreview(recordPreview(ws, p), month, { previewHash: p.hash, userStatement: `Yes, I approve ${month} as final.`, now: NOW });
  }
  if (until === "history") return ws;

  for (const [file, start, evidence] of [
    ["lotus-bank-savings-2026-09.csv", "2026-09-01", "Statement Period,01/09/2026 to 30/09/2026"],
    ["lotus-bank-savings-2026-09-15-to-30.csv", "2026-09-15", "Statement Period,15/09/2026 to 30/09/2026"],
  ] as const) {
    const doc = await csvDoc(file);
    ws = extractTabular(ws, { fileName: doc.name, fingerprint: doc.fingerprint, kind: "csv", sheet: null, rows: doc.rows, searchableText: doc.text, accountId: "lotus-savings", month: "2026-09", documentType: "bank statement", period: { start, end: "2026-09-30", evidence }, now: NOW }).ws;
  }
  const card = await xlsxDoc("orbit-credit-card-2026-09.xlsx");
  const sheet = card.sheets[0];
  ws = extractTabular(ws, { fileName: card.name, fingerprint: card.fingerprint, kind: "xlsx", sheet: sheet.name, rows: sheet.rows, summaryRowIndices: sheet.summaryRowIndices, searchableText: sheet.rows.map((r) => r.join(" ")).join("\n"), accountId: "orbit-card", month: "2026-09", documentType: "credit card statement", period: { start: "2026-09-01", end: "2026-09-30", evidence: "Statement Period: 01/09/2026 - 30/09/2026" }, now: NOW }).ws;
  const pdf = await pdfDoc("wanderlust-travel-card-2026-09.pdf");
  ws = extractInterpreted(ws, { fileName: pdf.name, fingerprint: pdf.fingerprint, kind: "pdf", pages: pdf.pages, interpretation: interpretedDocument.parse(json("scenario/interpretation-wanderlust-2026-09.json")), accountId: "wanderlust-usd", month: "2026-09", now: NOW }).ws;
  if (until === "extracted") return ws;

  ws = applySuggestions(ws, suggestionsInput.parse(json("scenario/suggestions.json")), NOW).ws;
  if (until === "suggested") return ws;

  ws = confirmSourceGate(ws, "2026-09", "No, those three statements are everything for September. No new accounts.", NOW);
  ws = recordClarifications(ws, "2026-09", clarificationsInput.parse(json("scenario/clarifications.json")), NOW);
  ws = recordClarifications(ws, "2026-09", clarificationsInput.parse(json("scenario/clarifications-2.json")), NOW);
  if (until === "clarified") return ws;

  return applyDecisions(ws, decisionsInput.parse(json("scenario/decisions.json")).decisions, NOW).ws;
}
