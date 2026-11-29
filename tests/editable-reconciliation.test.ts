/**
 * Reconciliation state, editing and approval defects (PR #7 acceptance findings), at library level.
 * Synthetic data only; no AI provider or network is involved.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HOUSING_STATEMENT, ambiguousWorkbook, classicTrackerWorkbook } from "../scripts/generate-migration-fixtures";
import { upgradeApp } from "@/lib/app/state";
import { applyAccountChoices, applyCategoryChoices, approveHistoricalMonths, historicalMonths, importPlan, inspectWorkbook, planLabels, proposeCategories, suggestLabels, suggestLayouts, type MigrationPlan } from "@/lib/app/migration";
import { parseCsvText } from "@/lib/finance/csv";
import { buildTxnViews } from "@/lib/finance/reconcile";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import {
  answerTreatments,
  applyDecisions,
  applyHousingAnswer,
  approvalBlockers,
  approveMonthFromPreview,
  buildPreview,
  clarificationsInput,
  confirmAnswerTreatment,
  confirmSourceGate,
  createWorkspace,
  decisionInput,
  extractTabular,
  generatedQuestions,
  housingModel,
  onboardingInput,
  readHousingText,
  recordClarifications,
  recordPreview,
  repairWorkspace,
  updateInventory,
  type Workspace,
} from "@/lib/reconciliation";

const NOW = new Date("2026-10-02T10:00:00Z");
const HOUSING = ["Rent", "Electricity", "WiFi", "Renters insurance"];

function profile(housingExpenses: string[] = ["Rent"]): Workspace {
  return createWorkspace(onboardingInput.parse({
    profile: { id: "tester", alias: "Tester (synthetic)", country: "US", baseCurrency: "USD", timezone: "UTC", sharedHousing: false, cashPolicy: "withdrawal_expense", sharedExpenseQuestionThreshold: null, housingExpenses },
    accounts: [{ id: "everyday", alias: "Everyday account", kind: "bank", currency: "USD", institution: null, last4: null, documentTypes: [], requiresStatements: true }],
    incomeSources: [{ id: "acme", name: "Acme salary", keywords: ["ACME"], kind: "salary" }],
    categories: [],
    rules: [],
    userStatement: "Synthetic test profile.",
  }), "2026-09", NOW);
}

const decide = (ws: Workspace, ...d: Record<string, unknown>[]) => applyDecisions(ws, d.map((x) => decisionInput.parse({ userStatement: "My decision (synthetic).", ...x })), NOW).ws;
const txn = (ws: Workspace, description: string, month?: string) => ws.engine.transactions.find((t) => t.description.startsWith(description) && (!month || t.txnDate.startsWith(month)))!;
const view = (ws: Workspace, id: string) => buildTxnViews(ws.engine).find((v) => v.txn.id === id)!;

/** The classic synthetic tracker imported as draft historical months (Jun–Aug 2026). */
async function history(ws0: Workspace = profile(), workbook: () => Promise<Uint8Array> = classicTrackerWorkbook) {
  const bytes = await workbook();
  const grids = await readWorkbook(bytes);
  const inspection = inspectWorkbook(grids);
  const roles = Object.fromEntries(inspection.map((s) => [s.name, s.suggestedRole]));
  const layouts = suggestLayouts(grids, inspection, roles);
  for (const l of layouts) {
    if (l.mapping.signFromType) continue;
    l.signConfirmed = true;
    l.mapping.base.positiveMeans = l.sheets.includes("Income") || l.sheets.includes("My ledger") ? "money_in" : "money_out";
  }
  const plan: MigrationPlan = { fileName: "classic-tracker.xlsx", fingerprint: await sha256HexBytes(bytes), roles, layouts, labels: { types: {}, categories: {}, accounts: {} }, defaultAccountId: "everyday", leftOut: [], confirmedAmounts: [] };
  plan.labels = suggestLabels(ws0, planLabels(grids, plan));
  const cats = applyCategoryChoices(ws0, proposeCategories(ws0, planLabels(grids, plan).categories, plan.labels), "Keep my categories.", NOW);
  const acc = applyAccountChoices(cats.ws, ["Visa card"], "Add my Visa card.", NOW);
  plan.labels = { ...plan.labels, categories: { ...plan.labels.categories, ...cats.categories }, accounts: { ...plan.labels.accounts, ...acc.accounts } };
  return importPlan(acc.ws, grids, plan, "These are my final records.", NOW).ws;
}

function september(ws0: Workspace = profile(HOUSING)) {
  let ws = extractTabular(ws0, { fileName: "housing-account-2026-09.csv", fingerprint: "d".repeat(64), kind: "csv", sheet: null, rows: parseCsvText(HOUSING_STATEMENT).rows, searchableText: HOUSING_STATEMENT, accountId: "everyday", month: "2026-09", documentType: "CSV statement", dateFormat: { value: "DD/MM/YYYY", userStatement: "Dates are day first." }, now: NOW }).ws;
  ws = updateInventory(ws, { month: "2026-09", accountId: "everyday", action: "confirm_coverage", userStatement: "It covers the whole month.", now: NOW });
  ws = confirmSourceGate(ws, "2026-09", "Every source is in.", NOW);
  ws = decide(ws, { kind: "classify", txnId: txn(ws, "COLES").id, classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null } });
  const others = ws.months["2026-09"].clarifications.filter((c) => c.id !== "mandatory:housing").map((c) => ({ id: c.id, answer: "No.", finalPersonalHousing: null }));
  return recordClarifications(ws, "2026-09", clarificationsInput.parse({ answers: others }), NOW);
}

describe("Historical months: the actual blockers, each resolvable", () => {
  it("a confirmed personal amount of 0.00 is a decision, not an unresolved row (was: month never approvable, 0 items listed)", async () => {
    let ws = await history();
    const rent = txn(ws, "Rent - Oak St", "2026-07");
    ws = decide(ws, { kind: "housing_share", txnId: rent.id, personalShare: "0.00" });
    const p = buildPreview(ws, "2026-07", NOW);
    expect(p.unresolved).toHaveLength(0);
    expect(p.personalShares.find((x) => x.txnId === rent.id)).toMatchObject({ personalMinor: 0, kind: "housing" });
    expect(approvalBlockers(ws, "2026-07", p)).toEqual([]);
    expect(p.readyForApproval).toBe(true);
  });

  it("an account added after the import is listed for an explicit confirmation (was: an unresolvable 'not in the inventory' blocker)", async () => {
    let ws = await history();
    ws = decide(ws, { kind: "add_account", account: { id: "new-card", alias: "New card", kind: "credit_card", currency: "USD", institution: null, last4: null, documentTypes: [], requiresStatements: true, note: null } });
    const before = approvalBlockers(ws, "2026-06", buildPreview(ws, "2026-06", NOW));
    expect(before.find((b) => b.id === "source:new-card")).toMatchObject({ kind: "source", action: { step: "sources", accountId: "new-card" } });
    ws = updateInventory(ws, { month: "2026-06", accountId: "new-card", action: "covered_by_history", userStatement: "My workbook already covers it.", now: NOW });
    const after = approvalBlockers(ws, "2026-06", buildPreview(ws, "2026-06", NOW));
    expect(after.some((b) => b.kind === "source")).toBe(false);
    expect(buildPreview(ws, "2026-06", NOW).gates.clarifications.generated.some((q) => q.kind === "coverage")).toBe(false);
  });

  it("records saved by the earlier version are repaired on load, keeping every record", async () => {
    let ws = await history();
    ws = decide(ws, { kind: "add_account", account: { id: "new-card", alias: "New card", kind: "credit_card", currency: "USD", institution: null, last4: null, documentTypes: [], requiresStatements: true, note: null } });
    // Simulate the old saved state: the account missing from the historical months' inventory.
    const old: Workspace = { ...ws, months: Object.fromEntries(Object.entries(ws.months).map(([m, s]) => { const inventory = { ...s.inventory }; if (s.kind === "historical_workbook") delete inventory["new-card"]; return [m, { ...s, inventory }]; })) };
    expect(buildPreview(old, "2026-06", NOW).gates.sources.problems).toContain("New card: not in the inventory.");
    const app = upgradeApp({ schemaVersion: 2, activeId: "tester", workspaces: { tester: old }, demoIds: [] });
    const repaired = app.workspaces.tester;
    expect(repaired.months["2026-06"].inventory["new-card"].status).toBe("expected");
    expect(repaired.engine).toBe(old.engine); // transactions, decisions and closures untouched
    expect(repaired.decisions).toBe(old.decisions);
    expect(repairWorkspace(repaired)).toBe(repaired); // idempotent
  });

  it("a permanent rule chosen for a workbook-classified row also applies to that row (was: silently outranked by the workbook label)", async () => {
    let ws = await history();
    const kmart = txn(ws, "Kmart", "2026-06");
    expect(view(ws, kmart.id).classification.source).toBe("workbook");
    ws = decide(ws, { kind: "classify", txnId: kmart.id, classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null }, scope: "permanent", confirmPermanent: true });
    expect(view(ws, kmart.id).classification).toMatchObject({ categoryId: "household", source: "correction" });
    expect(ws.engine.rules.some((r) => r.conditions.merchantEquals === kmart.merchant)).toBe(true);
  });

  it("a workbook row with a type but no category takes the category from the user's rule or a known merchant (was: rules could never apply)", async () => {
    let ws = await history(profile(), ambiguousWorkbook);
    const [jun, jul] = [txn(ws, "MYSTERY SHOP 42", "2026-06"), txn(ws, "MYSTERY SHOP 42", "2026-07")];
    expect(view(ws, jul.id).classification).toMatchObject({ source: "workbook", categoryId: null });
    expect(view(ws, txn(ws, "RENT OAK ST", "2026-06").id).classification).toMatchObject({ categoryId: "rent", source: "merchant_rule" });
    ws = decide(ws, { kind: "classify", txnId: jun.id, classification: { type: "personal_expense", categoryId: "shopping", incomeSourceId: null }, scope: "permanent", confirmPermanent: true });
    expect(view(ws, jul.id).classification).toMatchObject({ categoryId: "shopping", source: "user_rule" });
    // A one-off decision on July's row outranks that rule.
    ws = decide(ws, { kind: "classify", txnId: jul.id, classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null } });
    expect(view(ws, jul.id).classification).toMatchObject({ categoryId: "household", source: "correction" });
    expect(view(ws, jun.id).classification.categoryId).toBe("shopping");
  });

  it("manual decisions survive recalculation and month switching, and outrank learned and generic rules", async () => {
    let ws = await history();
    const ids = buildTxnViews(ws.engine).map((v) => v.txn.id);
    const coles = txn(ws, "Coles groceries", "2026-06");
    const uber = txn(ws, "Uber trip", "2026-07");
    ws = decide(ws, { kind: "add_rule", rule: { text: "Coles is Shopping (learned)", userStatement: "x", structured: { name: "Learned Coles", conditions: { descriptionContains: "COLES", direction: "money_out" }, action: { type: "personal_expense", categoryId: "shopping", incomeSourceId: null }, priority: 500, effectiveFrom: "2000-01", tier: "learned" } } });
    ws = decide(ws, { kind: "classify", txnId: coles.id, classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null } }, { kind: "classify", txnId: uber.id, classification: { type: "personal_expense", categoryId: "miscellaneous", incomeSourceId: null } });
    // Work on another month, then come back: nothing is lost and IDs are stable.
    ws = decide(ws, { kind: "housing_share", txnId: txn(ws, "Rent - Oak St", "2026-08").id, personalShare: "1500.00" });
    expect(buildTxnViews(ws.engine).map((v) => v.txn.id)).toEqual(ids);
    expect(view(ws, coles.id).classification).toMatchObject({ categoryId: "household", source: "correction" });
    expect(view(ws, uber.id).classification).toMatchObject({ categoryId: "miscellaneous", source: "correction" });
    expect(buildPreview(ws, "2026-06", NOW).expensesByCategory.find((c) => c.categoryId === "household")?.rows.some((r) => r.txnId === coles.id)).toBe(true);
  });

  it("correctly resolved months can be approved; approved months stay unchanged while other months are edited", async () => {
    let ws = await history();
    for (const m of ["2026-06", "2026-07", "2026-08"]) ws = decide(ws, { kind: "housing_share", txnId: txn(ws, "Rent - Oak St", m).id, personalShare: "1500.00" });
    expect(historicalMonths(ws, NOW).every((m) => m.ready && m.blockers.length === 0)).toBe(true);
    ws = approveHistoricalMonths(ws, ["2026-06"], "Yes, I approve June 2026 as final.", NOW);
    const snapshot = JSON.stringify(ws.engine.closures["2026-06"]);
    ws = decide(ws, { kind: "classify", txnId: txn(ws, "Pet food", "2026-07").id, classification: { type: "personal_expense", categoryId: "miscellaneous", incomeSourceId: null } });
    expect(() => decide(ws, { kind: "classify", txnId: txn(ws, "Kmart", "2026-06").id, classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null } })).toThrow(/approved/);
    expect(JSON.stringify(ws.engine.closures["2026-06"])).toBe(snapshot);
  });

  it("'Was this shared?' and other review decisions can be answered and undone", async () => {
    let ws = await history();
    ws = decide(ws, { kind: "update_policy", sharedExpenseQuestionThreshold: "50.00" });
    const coles = txn(ws, "Coles groceries", "2026-06");
    ws = decide(ws, { kind: "classify", txnId: coles.id, classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null } });
    expect(generatedQuestions(ws, "2026-06").some((q) => q.id === `shared_suggestion:${coles.id}`)).toBe(true);
    ws = decide(ws, { kind: "not_shared", txnId: coles.id });
    expect(generatedQuestions(ws, "2026-06").some((q) => q.id === `shared_suggestion:${coles.id}`)).toBe(false);
    ws = decide(ws, { kind: "undo_resolution", txnId: coles.id, resolution: "not_shared" });
    expect(generatedQuestions(ws, "2026-06").some((q) => q.id === `shared_suggestion:${coles.id}`)).toBe(true);
  });
});

describe("September housing: confirmed personal amounts reconciled against the records", () => {
  it("reads the user's own words into structured, editable amounts", () => {
    const r = readHousingText("Rent: USD 1022.00, Electricity: USD 58.00, WiFi: USD 25.00, Renters insurance: USD 8.25, Total: USD 1113.25", HOUSING, "USD");
    expect(r.items.map((i) => [i.name, i.amount])).toEqual([["Rent", "1022.00"], ["Electricity", "58.00"], ["WiFi", "25.00"], ["Renters insurance", "8.25"]]);
    expect(r).toMatchObject({ statedTotal: "1113.25", total: "1113.25", warnings: [] });
    expect(readHousingText("rent 1022 and electricity 58 (total 1100)", HOUSING, "USD").warnings[0]).toMatch(/not the sum/);
    expect(readHousingText("Rent 10.123", HOUSING, "USD").items).toHaveLength(0);
  });

  it("the old total-only answer left Rent at zero with no way forward; linked amounts count exactly once", () => {
    let ws = september();
    const landlord = txn(ws, "ZELLE TO OAK ST LANDLORD");
    // The user's earlier decision: a payment to a person.
    ws = decide(ws, { kind: "classify", txnId: landlord.id, classification: { type: "money_sent", categoryId: null, incomeSourceId: null } });
    const legacy = recordClarifications(ws, "2026-09", clarificationsInput.parse({ answers: [{ id: "mandatory:housing", answer: "Rent 1022, electricity 58, wifi 25, insurance 8.25", finalPersonalHousing: "1113.25" }] }), NOW);
    const failed = buildPreview(legacy, "2026-09", NOW).validation.find((v) => v.check.startsWith("Housing counted"))!;
    expect(failed.ok).toBe(false);
    expect(approvalBlockers(legacy, "2026-09").find((b) => b.id.startsWith("check:Housing"))).toMatchObject({ expected: "1113.25 USD", action: { step: "questions", questionId: "mandatory:housing" } });

    // The structured answer: each amount linked to its payment; insurance is on no statement, so a manual entry is added.
    const electric = txn(ws, "CITY POWER ELECTRIC");
    const wifi = txn(ws, "ZELLE TO SAM WIFI");
    ws = applyHousingAnswer(legacy, "2026-09", {
      answer: "Rent 1022, electricity 58, wifi 25, insurance 8.25",
      items: [
        { name: "Rent", amount: "1022.00", links: [{ txnId: landlord.id, amount: "1022.00" }] },
        { name: "Electricity", amount: "58.00", links: [{ txnId: electric.id, amount: "58.00" }] },
        { name: "WiFi", amount: "25.00", links: [{ txnId: wifi.id, amount: "25.00" }] },
        { name: "Renters insurance", amount: "8.25", links: [{ manual: { accountId: "everyday", date: "2026-09-20", notDuplicateConfirmed: false }, amount: "8.25" }] },
      ],
      userStatement: "These are my final personal housing amounts.",
    }, NOW);
    const p = buildPreview(ws, "2026-09", NOW);
    const hm = housingModel(ws, "2026-09");
    expect(hm).toMatchObject({ confirmedTotalMinor: 111325, countedTotalMinor: 111325, recordedStatementMinor: 218500, recordedManualMinor: 825, adjustmentMinor: 218500 + 825 - 111325, ok: true });
    expect(hm.items.every((i) => i.status === "applied")).toBe(true);
    expect(p.categoryTotals.find((c) => c.categoryId === "rent")!.totalMinor).toBe(111325);
    expect(p.validation.find((v) => v.check.startsWith("Housing counted"))!.ok).toBe(true);
    expect(p.totals.expensesMinor).toBe(111325 + 7640); // housing once + groceries; nothing added on top
    expect(view(ws, landlord.id)).toMatchObject({ effectiveType: "personal_expense", housingShareMinor: 102200 });
    expect(ws.engine.transactions.filter((t) => t.origin === "manual")).toHaveLength(1);
    expect(approvalBlockers(ws, "2026-09", p)).toEqual([]);
    expect(answerTreatments(ws, "2026-09").find((t) => t.id === "mandatory:housing")!.status).toBe("applied");
  });

  it("an existing manual entry is linked, never duplicated; an unlinked housing payment is still asked about", () => {
    let ws = september();
    ws = decide(ws, { kind: "manual_entry", accountId: "everyday", date: "2026-09-20", description: "Renters insurance", direction: "money_out", amount: "8.25", classification: { type: "personal_expense", categoryId: "rent", incomeSourceId: null }, evidence: "insurer email" });
    const manual = ws.engine.transactions.find((t) => t.origin === "manual")!;
    expect(() => applyHousingAnswer(ws, "2026-09", { answer: "insurance 8.25", items: [{ name: "Renters insurance", amount: "8.25", links: [{ manual: { accountId: "everyday", date: "2026-09-20" }, amount: "8.25" }] }], userStatement: "x" }, NOW)).toThrow(/same amount already exists/);
    ws = applyHousingAnswer(ws, "2026-09", { answer: "insurance 8.25", items: [{ name: "Renters insurance", amount: "8.25", links: [{ txnId: manual.id, amount: "8.25" }] }], userStatement: "x" }, NOW);
    expect(ws.engine.transactions.filter((t) => t.origin === "manual")).toHaveLength(1);
    // The electricity bill is housing (Rent category) but not linked: asked, not silently counted on top.
    const qs = generatedQuestions(ws, "2026-09");
    expect(qs.some((q) => q.kind === "housing_confirm" && q.txnIds.includes(txn(ws, "CITY POWER").id))).toBe(true);
  });

  it("housing answers stay editable before approval; unlinking restores the earlier treatment", () => {
    let ws = september();
    const landlord = txn(ws, "ZELLE TO OAK ST LANDLORD");
    const electric = txn(ws, "CITY POWER ELECTRIC");
    const input = (electricity: string, links = true) => ({ answer: `Rent 1022, electricity ${electricity}`, items: [{ name: "Rent", amount: "1022.00", links: [{ txnId: landlord.id, amount: "1022.00" }] }, { name: "Electricity", amount: electricity, links: links ? [{ txnId: electric.id, amount: electricity }] : [] }], userStatement: "x" });
    ws = applyHousingAnswer(ws, "2026-09", input("58.00"), NOW);
    ws = applyHousingAnswer(ws, "2026-09", input("60.00"), NOW);
    expect(view(ws, electric.id).housingShareMinor).toBe(6000);
    expect(ws.months["2026-09"].clarifications.find((c) => c.id === "mandatory:housing")).toMatchObject({ finalPersonalHousingMinor: 108200, answer: "Rent 1022, electricity 60.00" });
    // Unlink the electricity: its housing amount is removed and it is asked about again; the amount still needs a payment.
    ws = applyHousingAnswer(ws, "2026-09", input("60.00", false), NOW);
    expect(view(ws, electric.id).housingShareMinor).toBeNull();
    expect(housingModel(ws, "2026-09").items[1].status).toBe("needs_transaction");
    expect(generatedQuestions(ws, "2026-09").some((q) => q.kind === "housing_item")).toBe(true);
    // Unlink the rent payment as well: the classification MoneyBhai applied for the link is withdrawn.
    ws = applyHousingAnswer(ws, "2026-09", { answer: "none", items: [], userStatement: "x" }, NOW);
    expect(view(ws, landlord.id)).toMatchObject({ effectiveType: "pending", housingShareMinor: null });
  });

  it("refuses inconsistent amounts with the reason, changing nothing", () => {
    const ws = september();
    const landlord = txn(ws, "ZELLE TO OAK ST LANDLORD");
    expect(() => applyHousingAnswer(ws, "2026-09", { answer: "x", items: [{ name: "Rent", amount: "1022.00", links: [{ txnId: landlord.id, amount: "1000.00" }, { txnId: txn(ws, "CITY POWER").id, amount: "20.00" }] }], userStatement: "x" }, NOW)).toThrow(/add up to 1020.00/);
    expect(() => applyHousingAnswer(ws, "2026-09", { answer: "x", items: [{ name: "Rent", amount: "3000.00", links: [{ txnId: landlord.id, amount: "3000.00" }] }], userStatement: "x" }, NOW)).toThrow(/more than the bill/);
  });
});

describe("Answers, edits, previews and blockers", () => {
  it("an edited answer replaces the old one everywhere; 'answered' is not 'applied' until confirmed", () => {
    let ws = september(profile([]));
    ws = recordClarifications(ws, "2026-09", clarificationsInput.parse({ answers: [{ id: "mandatory:manual_items", answer: "Yes — 40.00 cash at the market." }] }), NOW);
    expect(ws.engine.resolutions.questions["2026-09"].missing?.answer).toBe("yes_handled");
    const t = answerTreatments(ws, "2026-09").find((x) => x.id === "mandatory:manual_items")!;
    expect(t).toMatchObject({ status: "needs_confirmation", records: [] });
    expect(approvalBlockers(ws, "2026-09").some((b) => b.id === "treatment:mandatory:manual_items")).toBe(true);
    ws = decide(ws, { kind: "manual_entry", accountId: "everyday", date: "2026-09-12", description: "Market (cash)", direction: "money_out", amount: "40.00", classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null }, evidence: "my answer" });
    expect(answerTreatments(ws, "2026-09").find((x) => x.id === "mandatory:manual_items")!.records[0]).toMatch(/Market \(cash\)/);
    ws = confirmAnswerTreatment(ws, "2026-09", "mandatory:manual_items", "applied", "Yes, that is applied.", NOW);
    expect(approvalBlockers(ws, "2026-09").some((b) => b.kind === "answer_not_applied")).toBe(false);
    // Editing the answer to "No" updates the engine's month-end check and needs no confirmation.
    ws = recordClarifications(ws, "2026-09", clarificationsInput.parse({ answers: [{ id: "mandatory:manual_items", answer: "No." }] }), NOW);
    expect(ws.engine.resolutions.questions["2026-09"].missing?.answer).toBe("no");
    expect(ws.months["2026-09"].clarifications.find((c) => c.id === "mandatory:manual_items")!.treatment).toBeNull();
  });

  it("manual entries, housing amounts and duplicates can be edited or undone; the preview hash changes so an outdated approval is refused", () => {
    let ws = september();
    const landlord = txn(ws, "ZELLE TO OAK ST LANDLORD");
    ws = applyHousingAnswer(ws, "2026-09", { answer: "rent 1022, insurance 8.25", items: [{ name: "Rent", amount: "1022.00", links: [{ txnId: landlord.id, amount: "1022.00" }] }, { name: "Renters insurance", amount: "8.25", links: [{ manual: { accountId: "everyday", date: "2026-09-20" }, amount: "8.25" }] }], userStatement: "x" }, NOW);
    const manual = ws.engine.transactions.find((t) => t.origin === "manual")!;
    ws = decide(ws, { kind: "classify", txnId: txn(ws, "CITY POWER").id, classification: { type: "excluded", categoryId: null, incomeSourceId: null } }, { kind: "classify", txnId: txn(ws, "ZELLE TO SAM").id, classification: { type: "excluded", categoryId: null, incomeSourceId: null } });
    const before = buildPreview(ws, "2026-09", NOW);
    expect(before.readyForApproval).toBe(true);
    // Edit the manual entry after reaching Preview: same ID, its housing amount is kept and checked against the new amount.
    expect(() => decide(ws, { kind: "edit_manual_entry", txnId: manual.id, amount: "5.00" })).toThrow(/housing amount/);
    ws = decide(ws, { kind: "edit_manual_entry", txnId: manual.id, description: "Renters insurance (Lemonade)", date: "2026-09-21", note: "policy renewal" });
    expect(ws.engine.transactions.find((t) => t.id === manual.id)).toMatchObject({ description: "Renters insurance (Lemonade)", txnDate: "2026-09-21", note: "policy renewal", amountMinor: -825 });
    const after = buildPreview(ws, "2026-09", NOW);
    expect(after.hash).not.toBe(before.hash);
    expect(() => approveMonthFromPreview(recordPreview(ws, before), "2026-09", { previewHash: before.hash, userStatement: "Approve.", now: NOW })).toThrow();
    // Undo an exclusion and a housing amount: the questions come back, nothing else changes.
    ws = decide(ws, { kind: "clear_correction", txnId: txn(ws, "CITY POWER").id });
    expect(generatedQuestions(ws, "2026-09").some((q) => q.txnIds.includes(txn(ws, "CITY POWER").id))).toBe(true);
    ws = decide(ws, { kind: "remove_housing_share", txnId: landlord.id });
    expect(housingModel(ws, "2026-09").items[0].status).toBe("not_applied");
    expect(view(ws, manual.id).housingShareMinor).toBe(825);
  });
});

describe("Historical drafts saved by an earlier version (frozen fixture from commit d38fc3d)", () => {
  const legacy = () => upgradeApp(JSON.parse(readFileSync("fixtures/synthetic/migration/legacy-historical-drafts.app.json", "utf8"))).workspaces.legacy;
  const kinds = (ws: Workspace, m: string) => generatedQuestions(ws, m).map((q) => q.kind).sort();

  it("Decide → category → Save takes precedence, persists, and every remaining item is resolvable; the month becomes approvable", () => {
    let ws = legacy();
    const approvedBefore = JSON.stringify(ws.engine.closures["2025-09"]);
    const ids = ws.engine.transactions.map((t) => t.id);
    expect(kinds(ws, "2025-10")).toEqual(["category", "cross_document_duplicate", "housing_confirm"]);
    const corner = txn(ws, "Corner store");
    expect(view(ws, corner.id).classification).toMatchObject({ source: "workbook", categoryId: null });
    ws = decide(ws, { kind: "classify", txnId: corner.id, classification: { type: "personal_expense", categoryId: "household", incomeSourceId: null } });
    // The manual classification wins over the workbook row, the item leaves the list and the totals update.
    expect(view(ws, corner.id).classification).toMatchObject({ source: "correction", categoryId: "household" });
    expect(kinds(ws, "2025-10")).toEqual(["cross_document_duplicate", "housing_confirm"]);
    expect(buildPreview(ws, "2025-10", NOW).categoryTotals.find((c) => c.categoryId === "household")!.totalMinor).toBe(2315);
    // Persisted: a save and reload (JSON round trip) keeps it; IDs never change.
    ws = upgradeApp({ schemaVersion: 2, activeId: "legacy", workspaces: { legacy: JSON.parse(JSON.stringify(ws)) }, demoIds: [] }).workspaces.legacy;
    expect(view(ws, corner.id).classification.categoryId).toBe("household");
    expect(ws.engine.transactions.map((t) => t.id)).toEqual(ids);
    // The root cause: a classification can never answer "same payment in two sheets?" or "possible duplicate".
    const xdup = generatedQuestions(ws, "2025-10").find((q) => q.kind === "cross_document_duplicate")!;
    for (const id of xdup.txnIds) ws = decide(ws, { kind: "classify", txnId: id, classification: { type: "personal_expense", categoryId: "food", incomeSourceId: null } });
    expect(kinds(ws, "2025-10")).toContain("cross_document_duplicate");
    ws = decide(ws, { kind: "clear_correction", txnId: xdup.txnIds[0] }, { kind: "clear_correction", txnId: xdup.txnIds[1] });
    // Answered with the decision it actually needs:
    ws = decide(ws, { kind: "duplicate", txnId: xdup.id.slice("xdup:".length), decision: "keep" }, { kind: "housing_share", txnId: txn(ws, "Rent - Oak St", "2025-10").id, personalShare: "1500.00" });
    expect(kinds(ws, "2025-10")).toEqual([]);
    const cafe = generatedQuestions(ws, "2025-11").find((q) => q.kind === "duplicate")!;
    ws = decide(ws, { kind: "duplicate", txnId: cafe.txnIds[0], decision: "keep" }, { kind: "housing_share", txnId: txn(ws, "Rent - Oak St", "2025-11").id, personalShare: "1500.00" });
    expect(historicalMonths(ws, NOW).filter((m) => !m.approved).every((m) => m.ready && m.blockers.length === 0)).toBe(true);
    ws = approveHistoricalMonths(ws, ["2025-10", "2025-11"], "Yes, I approve October and November 2025 as final.", NOW);
    expect(JSON.stringify(ws.engine.closures["2025-09"])).toBe(approvedBefore);
    expect(ws.engine.closures["2025-10"].state).toBe("approved");
  });
});
