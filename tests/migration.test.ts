/**
 * Historical workbook migration (library level), with two independently built synthetic workbooks.
 * Everything runs locally; no AI provider or network is involved.
 */
import { describe, expect, it } from "vitest";
import { FRACTIONAL_VALUES, SEPTEMBER_STATEMENT, classicTrackerWorkbook, customLedgerWorkbook, fractionalWorkbook } from "../scripts/generate-migration-fixtures";
import { applyHistoricalMapping, roundDecimalHalfUp, sheetRows } from "@/lib/finance/workbook";
import {
  applyAccountChoices,
  applyCategoryChoices,
  approveHistoricalMonths,
  approvedHistoricalRecords,
  classificationSources,
  confirmHistoricalHousing,
  dryRun,
  extractWrittenRules,
  historicalHousingRows,
  historicalMonths,
  importPlan,
  inspectWorkbook,
  learnPatterns,
  nextMonthAfterHistory,
  patternRuleDecision,
  planLabels,
  proposeCategories,
  suggestLabels,
  suggestLayouts,
  writtenRuleDecision,
  type MigrationPlan,
} from "@/lib/app/migration";
import { overviewModel } from "@/lib/app/overview";
import { parseCsvText } from "@/lib/finance/csv";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { applyDecisions, buildOfficialModel, confirmSourceGate, createWorkspace, ensureMonth, extractTabular, onboardingInput, updateInventory, type Workspace } from "@/lib/reconciliation";

const NOW = new Date("2026-09-02T10:00:00Z");

function freshProfile(currency: "USD" | "GBP", accounts: { id: string; alias: string }[], incomeSources: { id: string; name: string; keywords: string[] }[] = []): Workspace {
  return createWorkspace(onboardingInput.parse({
    profile: { id: "migrator", alias: "Migrator (synthetic)", country: currency === "GBP" ? "GB" : "AU", baseCurrency: currency, timezone: "UTC", sharedHousing: false, cashPolicy: "withdrawal_expense", sharedExpenseQuestionThreshold: null, housingExpenses: ["Rent"] },
    accounts: accounts.map((a) => ({ ...a, kind: "bank", currency, institution: null, last4: null, documentTypes: [], requiresStatements: true })),
    incomeSources: incomeSources.map((s) => ({ ...s, kind: "salary" })),
    categories: [],
    rules: [],
    userStatement: "Synthetic test profile.",
  }), "2026-09", NOW);
}

/** The steps a user takes in the wizard, with explicit choices. */
async function trackerPlan(ws0: Workspace, confirmFractions = true) {
  const bytes = await classicTrackerWorkbook();
  const grids = await readWorkbook(bytes);
  const inspection = inspectWorkbook(grids);
  const roles = Object.fromEntries(inspection.map((s) => [s.name, s.suggestedRole]));
  const layouts = suggestLayouts(grids, inspection, roles);
  for (const l of layouts) {
    if (l.mapping.signFromType) continue;
    l.signConfirmed = true;
    l.mapping.base.positiveMeans = l.sheets.includes("Income") ? "money_in" : "money_out";
  }
  const plan: MigrationPlan = { fileName: "classic-tracker.xlsx", fingerprint: await sha256HexBytes(bytes), roles, layouts, labels: { types: {}, categories: {}, accounts: {} }, defaultAccountId: "everyday", leftOut: [], confirmedAmounts: confirmFractions ? [{ sheet: "Jul 2026", row: 9, amount: "60.13", userStatement: "My half was 60.13." }, { sheet: "Aug 2026", row: 9, amount: "0.30", userStatement: "Parking was 0.30." }] : [] };
  plan.labels = suggestLabels(ws0, planLabels(grids, plan));
  plan.labels = suggestLabels(ws0, planLabels(grids, plan), plan.labels);
  const cats = applyCategoryChoices(ws0, proposeCategories(ws0, planLabels(grids, plan).categories, plan.labels), "Keep my categories.", NOW);
  const acc = applyAccountChoices(cats.ws, ["Visa card"], "Add my Visa card.", NOW);
  plan.labels = { ...plan.labels, categories: { ...plan.labels.categories, ...cats.categories }, accounts: { ...plan.labels.accounts, ...acc.accounts } };
  return { bytes, grids, inspection, plan, ws: acc.ws, created: cats.created };
}

async function approvedTracker() {
  const t = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }], [{ id: "acme", name: "Acme salary", keywords: ["ACME"] }]));
  let ws = importPlan(t.ws, t.grids, t.plan, "These are my final records.", NOW).ws;
  const months = historicalMonths(ws, NOW).map((m) => m.month);
  ws = confirmHistoricalHousing(ws, historicalHousingRows(ws, months).map((h) => h.txnId), "The recorded rent was my own amount.", NOW);
  ws = approveHistoricalMonths(ws, months, "Yes, I approve these historical months as final.", NOW);
  return { ...t, ws };
}

describe("1–4. Inspection, discovery and mapping of different layouts", () => {
  it("classic tracker: roles, date ranges, categories; summary sheet and total rows are never transactions", async () => {
    const { inspection, grids, plan, ws } = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]));
    expect(Object.fromEntries(inspection.map((s) => [s.name, s.suggestedRole]))).toEqual({ Summary: "skip", "Jun 2026": "transactions", "Jul 2026": "transactions", "Aug 2026": "transactions", Income: "income", "Other Entries": "other_entries", Rules: "rules" });
    expect(inspection.find((s) => s.name === "Jun 2026")).toMatchObject({ headerRow: 2, dateRange: { from: "2026-06-01", to: "2026-06-25" }, summaryRows: 1 });
    const d = dryRun(ws, grids, plan);
    expect(d.errors).toEqual([]);
    expect(d.rows).toHaveLength(30); // 22 expense lines + 4 income + 4 other entries; Total rows and the Summary sheet excluded
    expect(d.summaryRows).toBeGreaterThanOrEqual(4);
    expect(d.rows.some((r) => /total/i.test(r.description))).toBe(false);
  });

  it("custom ledger: value-based table detection, debit/credit, bucket › sub-bucket, cards, income credits", async () => {
    const bytes = await customLedgerWorkbook();
    const grids = await readWorkbook(bytes);
    const inspection = inspectWorkbook(grids);
    expect(Object.fromEntries(inspection.map((s) => [s.name, s.suggestedRole]))).toEqual({ "Ledger 2025-26": "transactions", Notes: "rules", Totals: "skip" });
    const ws0 = freshProfile("GBP", [{ id: "current", alias: "Current" }]);
    const roles = Object.fromEntries(inspection.map((s) => [s.name, s.suggestedRole]));
    const [layout] = suggestLayouts(grids, inspection, roles);
    expect(layout.mapping.base.amountMode).toBe("debit_credit");
    expect([layout.mapping.categoryColumn, layout.subcategoryColumn, layout.mapping.accountColumn]).toEqual([2, 3, 6]);
    const plan: MigrationPlan = { fileName: "ledger.xlsx", fingerprint: await sha256HexBytes(bytes), roles, layouts: [layout], labels: { types: {}, categories: {}, accounts: {} }, defaultAccountId: "current", leftOut: [], confirmedAmounts: [] };
    plan.labels = suggestLabels(ws0, planLabels(grids, plan));
    plan.labels = suggestLabels(ws0, planLabels(grids, plan), plan.labels);
    expect(plan.labels.types).toMatchObject({ "Money in: Income › Salary": "income", "Money in: Pets › Food": "merchant_refund", "Money out: Kids › School": "personal_expense" });
    const labels = planLabels(grids, plan);
    expect([...labels.categories.keys()].sort()).toEqual(["Home › Garden", "Kids › Clothes", "Kids › School", "Pets › Food", "Pets › Vet"]);
    const cats = applyCategoryChoices(ws0, proposeCategories(ws0, labels.categories, plan.labels), "Keep my buckets.", NOW);
    expect(cats.created).toEqual(expect.arrayContaining(["Pets", "Pets › Food (Pets)", "Kids › School", "Home › Garden", "Pets › Vet"]));
    const acc = applyAccountChoices(cats.ws, ["Amex"], "Add Amex.", NOW);
    plan.labels = { ...plan.labels, categories: cats.categories, accounts: { ...plan.labels.accounts, ...acc.accounts } };
    let ws = importPlan(acc.ws, grids, plan, "My ledger.", NOW).ws;
    ws = approveHistoricalMonths(ws, ["2026-04", "2026-05"], "Yes, I approve April and May 2026 as final.", NOW);
    const o = overviewModel(ws, { period: "lifetime" });
    expect([o.totals.incomeMinor, o.totals.expensesMinor]).toEqual([640000, 75025]);
    const pets = ws.engine.categories.find((c) => c.name === "Pets")!;
    expect(o.categories.find((c) => c.id === pets.id)?.totalMinor).toBe(4200 - 500 + 3900 + 12000); // food − refund + food + vet, reported under Pets
    expect(new Set(ws.engine.transactions.map((t) => t.accountId))).toEqual(new Set(["current", "amex"]));
  });
});

describe("5. Extra decimal places are rounded automatically, exactly and auditably", () => {
  it("rounds half-up (half away from zero for negatives) with exact decimal arithmetic", () => {
    const table: [string, string][] = [
      ["53.125", "53.13"], ["55.625", "55.63"], ["37.125", "37.13"], ["73.125", "73.13"], ["1012.075", "1012.08"], ["84.125", "84.13"],
      ["1.2799999999999994", "1.28"], ["0.5099999999999998", "0.51"], ["6.460000000000001", "6.46"], ["0.9800000000000004", "0.98"],
      ["-12.345", "-12.35"], ["-20.125", "-20.13"], ["-0.004", "0.00"], ["1000.5", "1001"],
    ];
    for (const [cell, expected] of table) expect(roundDecimalHalfUp(cell, cell === "1000.5" ? 0 : 2)?.amount, cell).toBe(expected);
    expect(roundDecimalHalfUp("53.125", 2)?.difference).toBe("0.005");
    expect(roundDecimalHalfUp("1.2799999999999994", 2)?.difference).toBe("0.0000000000000006");
    expect(roundDecimalHalfUp("6.460000000000001", 2)?.difference).toBe("-0.000000000000001");
    expect(roundDecimalHalfUp("12.34", 2)).toBeNull(); // already at precision
    expect(roundDecimalHalfUp("1.2e-7", 2)).toBeNull(); // not a plain decimal: never guessed
  });

  it("a workbook with every fractional value imports without confirmations; missing and invalid amounts still need the user", async () => {
    const bytes = await fractionalWorkbook();
    const grids = await readWorkbook(bytes);
    const inspection = inspectWorkbook(grids);
    const ws0 = freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]);
    const roles = Object.fromEntries(inspection.map((x) => [x.name, x.suggestedRole]));
    const [layout] = suggestLayouts(grids, inspection, roles);
    layout.signConfirmed = true;
    layout.mapping.base.positiveMeans = "money_out";
    const plan: MigrationPlan = { fileName: "fractional.xlsx", fingerprint: await sha256HexBytes(bytes), roles, layouts: [layout], labels: { types: {}, categories: {}, accounts: {} }, defaultAccountId: "everyday", leftOut: [], confirmedAmounts: [] };
    plan.labels = suggestLabels(ws0, planLabels(grids, plan));
    plan.labels = suggestLabels(ws0, planLabels(grids, plan), plan.labels);
    const cats = applyCategoryChoices(ws0, proposeCategories(ws0, planLabels(grids, plan).categories, plan.labels), "x", NOW);
    plan.labels = { ...plan.labels, categories: { ...plan.labels.categories, ...cats.categories } };
    const d = dryRun(cats.ws, grids, plan);
    expect(d.rounded.map((r) => [r.cellValue, r.amount])).toEqual(FRACTIONAL_VALUES.map(([, , , v]) => [String(v), roundDecimalHalfUp(String(v), 2)!.amount]));
    expect(d.fractional).toEqual([]); // nothing to confirm one by one
    expect(d.errors.map((e) => e.excelRow)).toEqual([13, 14]); // the missing and the invalid amount
    expect(() => importPlan(cats.ws, grids, plan, "x", NOW)).toThrow(/still need attention/);

    // The user leaves those two rows out and overrides one rounded amount (within one cent of the cell).
    const fixed: MigrationPlan = { ...plan, leftOut: [{ sheet: "Expenses", row: 13, reason: "no amount" }, { sheet: "Expenses", row: 14, reason: "not a number" }], confirmedAmounts: [{ sheet: "Expenses", row: 2, amount: "53.12", userStatement: "It was 53.12." }] };
    expect(dryRun(cats.ws, grids, { ...fixed, confirmedAmounts: [{ sheet: "Expenses", row: 2, amount: "60.00", userStatement: "x" }] }).errors.some((e) => /differs from the cell value/.test(e.message))).toBe(true);
    const ok = dryRun(cats.ws, grids, fixed);
    expect(ok.errors).toEqual([]);
    expect(ok.overridden).toEqual([{ sheet: "Expenses", row: 2, cellValue: "53.125", amount: "53.12" }]);
    let ws = importPlan(cats.ws, grids, fixed, "These are my records.", NOW).ws;
    ws = approveHistoricalMonths(ws, ["2026-06", "2026-07"], "Yes, I approve June and July 2026 as final.", NOW);
    const months = buildOfficialModel(ws).months;
    // June: 53.12 (override) + 55.63 + 37.13 + 73.13 + 1012.08; July: 84.13 + 1.28 + 0.51 + 6.46 + 0.98 − 12.35 (refund)
    expect(months.map((m) => [m.month, m.totals.expensesMinor])).toEqual([["2026-06", 123109], ["2026-07", 8101]]);
    const entries = months.flatMap((m) => m.entries);
    expect(entries.find((e) => e.description === "Furniture split")!.provenance).toMatch(/cell value 1012\.075 rounded half-up to 1012\.08 \(difference 0\.005\)/);
    expect(entries.find((e) => e.description === "Groceries refund split")).toMatchObject({ type: "merchant_refund", expenseMinor: -1235 });
    expect(entries.find((e) => e.description === "Hardware store")!.provenance).toMatch(/confirmed by the user as 53\.12/);
    const decision = ws.decisions.find((x) => x.kind === "history_import")!;
    expect((decision.input as { roundedAmounts: unknown[] }).roundedAmounts).toHaveLength(10);
  });

  it("the skill CLI's default is unchanged: without roundToCurrency, fractional amounts still need confirmation", async () => {
    const t = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]), false);
    const sheet = sheetRows(t.grids.find((g) => g.name === "Jul 2026")!);
    const layout = t.plan.layouts.find((l) => l.sheets.includes("Jul 2026"))!;
    const r = applyHistoricalMapping([sheet], { ...layout.mapping, typeColumn: null, categoryColumn: null }, { types: {}, categories: {}, accounts: {} }, { defaultAccountId: "everyday", accounts: t.ws.engine.accounts });
    expect(r.errors.some((e) => /not a whole number of USD minor units/.test(e.message))).toBe(true);
  });

  it("a stated workbook total that differs from the rows is shown, never balanced with an invented row", async () => {
    const t = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]));
    const left = { ...t.plan, leftOut: [{ sheet: "Jun 2026", row: 5, reason: "test" }] };
    const d = dryRun(t.ws, t.grids, left);
    expect(d.totalsChecks.find((c) => c.sheet === "Jun 2026")).toMatchObject({ ok: false });
    expect(d.rows).toHaveLength(29);
  });
});

describe("6–8. Imported history: income, expenses, refunds, Other Entries; approval populates the ledger", () => {
  it("monthly figures follow the workbook exactly; history months are distinguishable; drafts need explicit approval", async () => {
    const t = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]));
    const out = importPlan(t.ws, t.grids, t.plan, "These are my final records.", NOW);
    expect(out.imported).toBe(30);
    expect(buildOfficialModel(out.ws).months).toHaveLength(0); // nothing official yet
    expect(out.months.every((m) => out.ws.months[m].kind === "historical_workbook")).toBe(true);
    expect(out.ws.months["2026-09"].kind).not.toBe("historical_workbook");
    expect(() => approveHistoricalMonths(out.ws, ["2026-06"], "Yes, I approve June 2026 as final.", NOW)).toThrow(/open items/); // housing amount first
    const ws1 = confirmHistoricalHousing(out.ws, historicalHousingRows(out.ws, out.months).map((h) => h.txnId), "Recorded rent was mine.", NOW);
    expect(() => approveHistoricalMonths(ws1, ["2026-06"], "ok but wait", NOW)).toThrow(/not an explicit, unconditional approval/);
    const ws = approveHistoricalMonths(ws1, out.months, "Yes, I approve these historical months as final.", NOW);
    const months = buildOfficialModel(ws).months;
    const by = (m: string) => months.find((x) => x.month === m)!.totals;
    expect([by("2026-06").incomeMinor, by("2026-06").expensesMinor]).toEqual([500000, 172999]); // includes the −20.00 refund
    expect([by("2026-07").incomeMinor, by("2026-07").expensesMinor]).toEqual([530000, 174992]); // 60.13 confirmed
    expect(by("2026-08").expensesMinor).toBe(166644);
    expect(by("2026-08").investmentsMinor).toBe(40000);
    const totals = overviewModel(ws, { period: "lifetime" }).totals;
    expect([totals.otherEntriesSentMinor ?? totals.otherSentMinor, totals.otherEntriesReceivedMinor ?? totals.otherReceivedMinor]).toEqual([5000, 3000]);
    const refund = months.flatMap((m) => m.entries).find((e) => e.description === "Kmart refund")!;
    expect(refund).toMatchObject({ type: "merchant_refund", expenseMinor: -2000 });
    expect(refund.provenance).toMatch(/Jun 2026/);
  });
});

describe("7. Rules: suggested from history, never activated without approval", () => {
  it("conservative patterns with support, consistency, conflicts and examples; nothing from one-offs, transfers, people or housing", async () => {
    const { ws } = await approvedTracker();
    expect(ws.engine.rules).toHaveLength(0); // nothing activated by learning
    const p = learnPatterns(approvedHistoricalRecords(ws));
    expect(p.map((x) => [x.pattern, x.type, x.support, x.consistency])).toEqual([
      ["COLES", "personal_expense", 4, 100],
      ["ACME", "income", 3, 100],
      ["CAFE MILANO", "personal_expense", 3, 100],
      ["NETFLIX", "personal_expense", 3, 100],
      ["UBER", "personal_expense", 3, 100],
      ["PET FOOD", "personal_expense", 2, 100],
    ]);
    const learned = new Set(p.map((x) => x.pattern));
    for (const never of ["KMART", "PRIYA", "SAM", "TRANSFER", "VANGUARD", "RENT OAK ST", "FREELANCE", "PARKING"]) expect(learned.has(never)).toBe(false);
    expect(p[0].examples).toEqual(["Coles groceries"]);
  });

  it("a conflicting history lowers consistency and is not proposed", () => {
    const records = [
      ...Array.from({ length: 3 }, () => ({ description: "Bigshop Online", type: "personal_expense" as const, categoryId: "shopping", amountMinor: -1000 })),
      ...Array.from({ length: 2 }, () => ({ description: "Bigshop Online", type: "personal_expense" as const, categoryId: "household", amountMinor: -1000 })),
    ];
    expect(learnPatterns(records)).toEqual([]);
    const ok = learnPatterns([...records, ...Array.from({ length: 8 }, () => records[0])]);
    expect(ok[0]).toMatchObject({ pattern: "BIGSHOP", consistency: 85, conflicts: [{ categoryId: "household", count: 2 }] });
  });

  it("written rules: a plain 'X is Category' becomes structured; anything conditional stays guidance in the user's words", async () => {
    const t = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]));
    const rules = extractWrittenRules(t.grids, ["Rules"], t.ws, t.plan.labels.categories);
    expect(rules.map((r) => [r.text, r.structured?.pattern ?? null])).toEqual([
      ["Coles = Groceries", "COLES"],
      ["Uber -> Transport", "UBER"],
      ["Netflix is Subscriptions", "NETFLIX"],
      ["Anything from the farmers market is Groceries unless I say otherwise", null],
    ]);
    const d = writtenRuleDecision(rules[3], { text: rules[3].text, structured: null }, "2026-09", t.ws.engine.categories);
    expect(d).toMatchObject({ kind: "add_rule", rule: { structured: null } });
  });
});

describe("9–11. The next month uses the imported context; amounts are confirmed afresh", () => {
  it("approved rules classify the new statement; housing is asked again; history is preserved", async () => {
    let { ws } = await approvedTracker();
    expect(nextMonthAfterHistory(ws)).toBe("2026-09");
    const patterns = learnPatterns(approvedHistoricalRecords(ws));
    ws = applyDecisions(ws, patterns.map((p) => patternRuleDecision(p, p.type === "income" ? "acme" : null, "2026-09", ws.engine.categories)), NOW).ws;
    ws = ensureMonth(ws, "2026-09", NOW);
    ws = extractTabular(ws, { fileName: "sept.csv", fingerprint: "c".repeat(64), kind: "csv", sheet: null, rows: parseCsvText(SEPTEMBER_STATEMENT).rows, searchableText: SEPTEMBER_STATEMENT, accountId: "everyday", month: "2026-09", documentType: "CSV statement", dateFormat: { value: "DD/MM/YYYY", userStatement: "Dates are day first." }, now: NOW }).ws;
    ws = updateInventory(ws, { month: "2026-09", accountId: "everyday", action: "confirm_coverage", userStatement: "Whole month.", now: NOW });
    ws = confirmSourceGate(ws, "2026-09", "All sources in.", NOW);
    const s = classificationSources(ws, "2026-09");
    expect(s.total).toBe(8);
    expect(s.learnedPattern).toBe(5); // COLES, NETFLIX, UBER, CAFE MILANO, ACME
    expect(s.needsYou).toBeGreaterThanOrEqual(2); // PETBARN, HARBOUR HARDWARE (+ rent's personal amount)
    expect(ws.months["2026-09"].clarifications.some((c) => c.id === "mandatory:housing")).toBe(true);
    // History is still official and unchanged.
    expect(buildOfficialModel(ws).months.map((m) => m.month)).toEqual(["2026-06", "2026-07", "2026-08"]);
  });
});

describe("12–15. Originals unchanged, duplicates and overlaps, category-only, isolation", () => {
  it("the uploaded bytes are never modified", async () => {
    const t = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]));
    const copy = new Uint8Array(t.bytes);
    importPlan(t.ws, t.grids, t.plan, "x", NOW);
    expect(Buffer.from(t.bytes).equals(Buffer.from(copy))).toBe(true);
  });

  it("re-importing adds nothing; approved months are never overwritten; a statement-based month is protected", async () => {
    const t = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]));
    const first = importPlan(t.ws, t.grids, t.plan, "x", NOW);
    const again = importPlan(first.ws, t.grids, t.plan, "x", NOW);
    expect(again.imported).toBe(0);
    expect(again.ws.engine.transactions).toHaveLength(first.ws.engine.transactions.length);
    const { ws: approved } = await approvedTracker();
    const d = dryRun(approved, t.grids, t.plan);
    expect(d.approvedOverlap).toEqual(["2026-06", "2026-07", "2026-08"]);
    const after = importPlan(approved, t.grids, t.plan, "x", NOW);
    expect(after.imported).toBe(0);
    expect(buildOfficialModel(after.ws).months.map((m) => m.totals)).toEqual(buildOfficialModel(approved).months.map((m) => m.totals));
    const withStatements = ensureMonth(t.ws, "2026-07", NOW);
    expect(dryRun(withStatements, t.grids, t.plan).statementOverlap).toEqual(["2026-07"]);
    expect(() => importPlan(withStatements, t.grids, t.plan, "x", NOW)).toThrow(/statement-based reconciliation/);
  });

  it("category-only migration creates categories but no financial records", async () => {
    const t = await trackerPlan(freshProfile("USD", [{ id: "everyday", alias: "Everyday account" }]));
    expect(t.created.length).toBeGreaterThan(0);
    expect(t.ws.engine.transactions).toHaveLength(0);
    expect(Object.keys(t.ws.months)).toEqual(["2026-09"]);
  });
});
