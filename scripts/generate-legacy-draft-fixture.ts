/**
 * Regression fixture: browser state saved by an EARLIER version of the migration feature.
 * fixtures/synthetic/migration/legacy-historical-drafts.app.json was produced by running this script at commit
 * d38fc3d (`npx tsx scripts/generate-legacy-draft-fixture.ts <out.json>` in a checkout of that commit), and is
 * kept frozen so tests load exactly what that version stored. Synthetic data only.
 * It contains an approved month (Sep 2025) and two draft months whose open items include a missing category,
 * housing amounts, a "same payment in two sheets?" pair and a possible duplicate.
 */
import { writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { applyAccountChoices, applyCategoryChoices, approveHistoricalMonths, importPlan, inspectWorkbook, planLabels, proposeCategories, suggestLabels, suggestLayouts, type MigrationPlan } from "@/lib/app/migration";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { applyDecisions, createWorkspace, decisionInput, generatedQuestions, onboardingInput } from "@/lib/reconciliation";

const NOW = new Date("2026-09-20T10:00:00Z");
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
async function main() {
  const wb = new ExcelJS.Workbook();
  wb.created = wb.modified = NOW;
  for (const [name, rows] of [
    ["Sep 2025", [["2025-09-02", "Coles groceries", "Groceries", 61.2], ["2025-09-15", "Cafe Milano", "Dining", 12]]],
    ["Oct 2025", [["2025-10-01", "Rent - Oak St", "Rent", 1500], ["2025-10-04", "Coles groceries", "Groceries", 82.4], ["2025-10-09", "Corner store", "", 23.15], ["2025-10-12", "Coles groceries", "Groceries", 40]]],
    ["Nov 2025", [["2025-11-01", "Rent - Oak St", "Rent", 1500], ["2025-11-03", "Cafe Milano", "Dining", 4.5], ["2025-11-04", "Cafe Milano", "Dining", 4.5], ["2025-11-18", "Hardware 1/3 share", "Household", 33.333]]],
  ] as const) {
    const s = wb.addWorksheet(name);
    s.addRow(["Date", "Description", "Category", "Amount"]);
    for (const [date, desc, cat, amt] of rows) s.addRow([d(date), desc, cat, amt]);
  }
  const other = wb.addWorksheet("Other Entries");
  other.addRow(["Date", "Description", "Type", "Amount"]);
  other.addRow([d("2025-10-11"), "Sent to Sam", "Sent", 40]);
  const bytes = new Uint8Array(await wb.xlsx.writeBuffer());

  let ws = createWorkspace(onboardingInput.parse({ profile: { id: "legacy", alias: "Legacy (synthetic)", country: "US", baseCurrency: "USD", timezone: "UTC", sharedHousing: false, cashPolicy: "withdrawal_expense", sharedExpenseQuestionThreshold: null, housingExpenses: ["Rent"] }, accounts: [{ id: "everyday-account", alias: "Everyday account", kind: "bank", currency: "USD", institution: null, last4: null, documentTypes: [], requiresStatements: true }], incomeSources: [], categories: [], rules: [], userStatement: "Synthetic." }), "2026-09", NOW);
  const grids = await readWorkbook(bytes);
  const inspection = inspectWorkbook(grids);
  const roles = Object.fromEntries(inspection.map((s) => [s.name, s.suggestedRole]));
  const layouts = suggestLayouts(grids, inspection, roles);
  for (const l of layouts) { if (l.mapping.signFromType) continue; l.signConfirmed = true; l.mapping.base.positiveMeans = "money_out"; }
  const plan: MigrationPlan = { fileName: "legacy.xlsx", fingerprint: await sha256HexBytes(bytes), roles, layouts, labels: { types: {}, categories: {}, accounts: {} }, defaultAccountId: "everyday-account", leftOut: [], confirmedAmounts: [] };
  plan.labels = suggestLabels(ws, planLabels(grids, plan));
  const cats = applyCategoryChoices(ws, proposeCategories(ws, planLabels(grids, plan).categories, plan.labels), "Keep.", NOW);
  ws = applyAccountChoices(cats.ws, [], "x", NOW).ws;
  plan.labels = { ...plan.labels, categories: { ...plan.labels.categories, ...cats.categories } };
  ws = importPlan(ws, grids, plan, "These are my final records.", NOW).ws;
  ws = approveHistoricalMonths(ws, ["2025-09"], "Yes, I approve September 2025 as final.", NOW);
  const saved = JSON.stringify({ schemaVersion: 2, activeId: "legacy", workspaces: { legacy: ws }, demoIds: [] }, null, 1);
  for (const m of ["2025-10", "2025-11"]) console.log(m, generatedQuestions(ws, m).map((q) => `${q.kind} ${q.txnIds.map((id) => ws.engine.transactions.find((t) => t.id === id)?.description).join("+")}`));
  // The user's reported action, old version: Decide → category → Save on every listed transaction.
  for (const m of ["2025-10", "2025-11"]) for (const q of generatedQuestions(ws, m)) {
    const t = ws.engine.transactions.find((x) => x.id === q.txnIds[0])!;
    if (t.amountMinor < 0) ws = applyDecisions(ws, [decisionInput.parse({ kind: "classify", txnId: t.id, classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null }, userStatement: "Chosen in MoneyBhai" })], NOW).ws;
  }
  for (const m of ["2025-10", "2025-11"]) console.log("after", m, generatedQuestions(ws, m).map((q) => `${q.kind} ${q.txnIds.map((id) => ws.engine.transactions.find((t) => t.id === id)?.description).join("+")}`));
  writeFileSync(process.argv[2], saved);
}
void main();
