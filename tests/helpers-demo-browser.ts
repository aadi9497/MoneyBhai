/**
 * Builds the synthetic demo exactly as a user does in the browser (CSV with its
 * real SHA-256 fingerprint and confirmed posting dates, the wallet text read by
 * the deterministic line reader, sources confirmed, questions answered, each
 * open transaction classified by the user's choice) and approves it.
 */
import { createDemoWorkspace, emptyApp } from "@/lib/app/state";
import { readStatementLines } from "@/lib/app/line-reader";
import { DEMO_DATASETS } from "@/lib/ai";
import { parseCsvText } from "@/lib/finance/csv";
import { buildTxnViews } from "@/lib/finance/reconcile";
import { plainTextPages } from "@/lib/files/pdf";
import { sha256HexBytes } from "@/lib/files/xlsx";
import { fmtMonth } from "@/lib/format";
import { applyDecisions, approveMonthFromPreview, buildPreview, confirmSourceGate, decisionInput, extractInterpreted, extractTabular, housingQuestionApplies, recordClarifications, recordPreview, updateInventory, type Workspace } from "@/lib/reconciliation";

export const D = DEMO_DATASETS[0];
export const NOW = new Date("2026-08-05T10:00:00Z");
export type Choice = { type: "personal_expense" | "income" | "internal_transfer" | "money_sent" | "money_received" | "excluded"; categoryId?: string | null; incomeSourceId?: string | null };

/** One user's choices for the demo's open transactions (by description fragment). Test data only. */
export const USER_CHOICES: Record<string, Choice> = {
  "SAT MARKET STALL": { type: "income", incomeSourceId: "market-stall" },
  GLAZEWORKS: { type: "personal_expense", categoryId: "hobbies" },
  TIMBERYARD: { type: "personal_expense", categoryId: "hobbies" },
  "FERRY TOPUP": { type: "personal_expense", categoryId: "transport" },
  "Top up from bank": { type: "internal_transfer" },
  "TRANSFER TO WREN WALLET": { type: "internal_transfer" },
  "Yarn & Thread": { type: "personal_expense", categoryId: "shopping" },
  "CORNER CHEMIST": { type: "personal_expense", categoryId: "miscellaneous" },
  "Sunday Bakehouse": { type: "personal_expense", categoryId: "food" },
};

export async function browserDemo(choices: Record<string, Choice> = USER_CHOICES, opts: { approve?: boolean; confirmSources?: boolean; answer?: boolean } = {}): Promise<Workspace> {
  const { approve = true, confirmSources = true, answer = true } = opts;
  const app = createDemoWorkspace(emptyApp(), NOW);
  let ws = app.workspaces[app.activeId!];
  const month = D.month;
  const csvBytes = new TextEncoder().encode(D.csv.text);
  ws = extractTabular(ws, { fileName: D.csv.fileName, fingerprint: await sha256HexBytes(csvBytes), kind: "csv", sheet: null, rows: parseCsvText(D.csv.text).rows, searchableText: D.csv.text, accountId: D.csv.accountId, month, documentType: "CSV statement", usePostingDates: { value: true, userStatement: "Confirmed in MoneyBhai: use the posting dates." }, now: NOW }).ws;
  const pages = plainTextPages(D.text.text);
  ws = extractInterpreted(ws, { fileName: D.text.fileName, fingerprint: await sha256HexBytes(new TextEncoder().encode(D.text.text)), kind: "text", pages, interpretation: readStatementLines(pages, { dateFormat: "DD/MM/YYYY", currency: "AUD", unsigned: "money_out" }), accountId: D.text.accountId, month, now: NOW }).ws;
  if (!confirmSources) return ws;
  for (const a of [D.csv.accountId, D.text.accountId]) ws = updateInventory(ws, { month, accountId: a, action: "confirm_coverage", userStatement: "Covers the whole month.", now: NOW });
  ws = confirmSourceGate(ws, month, "I have added every statement.", NOW);
  if (!answer) return ws;
  ws = recordClarifications(ws, month, { answers: ws.months[month].clarifications.filter((c) => c.kind === "mandatory" && (c.id !== "mandatory:housing" || housingQuestionApplies(ws, month))).map((c) => ({ id: c.id, answer: "No.", finalPersonalHousing: c.id === "mandatory:housing" ? "0.00" : null })), add: [] }, NOW);
  const decisions = buildTxnViews(ws.engine)
    .filter((v) => v.effectiveType === "pending" || Object.keys(choices).some((k) => v.txn.description.includes(k)))
    .flatMap((v) => {
      const key = Object.keys(choices).find((k) => v.txn.description.includes(k));
      if (!key) return [];
      const c = choices[key];
      return [c.type === "excluded"
        ? { kind: "exclude", txnId: v.txn.id, reason: "Not mine.", userStatement: "Exclude it." }
        : { kind: "classify", txnId: v.txn.id, classification: { type: c.type, categoryId: c.categoryId ?? null, incomeSourceId: c.incomeSourceId ?? null }, scope: "this", confirmPermanent: false, note: null, userStatement: `It is ${c.type}.` }];
    });
  ws = applyDecisions(ws, decisions.map((x) => decisionInput.parse(x)), NOW).ws;
  if (!approve) return ws;
  const p = buildPreview(ws, month, NOW);
  if (!p.readyForApproval) throw new Error(`Demo not ready: ${JSON.stringify(p.gates)}`);
  return approveMonthFromPreview(recordPreview(ws, p), month, { previewHash: p.hash, userStatement: `Yes, I explicitly approve the complete ${fmtMonth(month)} preview as final.`, now: NOW });
}
