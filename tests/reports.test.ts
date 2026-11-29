import { describe, expect, it } from "vitest";
import { overviewModel } from "@/lib/app/overview";
import { categoryMatrix, compareWithPrevious, drillEntries, monthFigures, summarise, totalsFromEntries, trend } from "@/lib/finance/analytics";
import { buildTxnViews, masterLedger } from "@/lib/finance/reconcile";
import { approveMonthFromPreview, buildOfficialModel, buildPreview, recordPreview } from "@/lib/reconciliation";
import { buildReportModel } from "@/lib/reports/model";
import { buildPdfReport, pdfAmount } from "@/lib/reports/pdf";
import { FIXED_NOW, importFixture } from "./helpers";
import { NOW, runScenario } from "./skill-helpers";
import { approvedDemoHistory } from "./workbook-helpers";

async function scenario() {
  let state = await approvedDemoHistory();
  state = (await importFixture(state, "demo/everyday-checking-2026-08.csv", "demo-checking")).state; // an open draft month
  const views = buildTxnViews(state);
  return { state, views };
}

describe("Dashboards derive from the ledger", () => {
  it("lifetime, yearly and monthly approved totals equal the master ledger", async () => {
    const { state, views } = await scenario();
    const approved = monthFigures(state, views, { includeDrafts: false });
    expect(approved.map((m) => m.month)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"]);
    const ledger = masterLedger(state);
    const life = summarise(approved, { kind: "lifetime" }, "USD");
    const fromLedger = totalsFromEntries(ledger, "USD");
    expect(life.basis).toBe("approved");
    expect(life.totals).toMatchObject({ incomeMinor: fromLedger.incomeMinor, expensesMinor: fromLedger.expensesMinor, netSavingsMinor: fromLedger.netSavingsMinor, investmentsMinor: fromLedger.investmentsMinor });
    expect(life.totals.expensesByCategory).toEqual(fromLedger.expensesByCategory);
    expect(summarise(approved, { kind: "year", year: "2026" }, "USD").totals.netSavingsMinor).toBe(fromLedger.netSavingsMinor);
    for (const m of approved) expect(totalsFromEntries(m.entries, "USD").expensesMinor).toBe(m.totals.expensesMinor);
    expect(trend(approved).at(-1)!.cumulativeSavingsMinor).toBe(fromLedger.netSavingsMinor);
    expect(categoryMatrix(approved, state.categories).grandTotalMinor).toBe(fromLedger.expensesMinor);
    // Rent counts at the personal share recorded in the workbook.
    expect(approved[0].totals.expensesByCategory.rent).toBe(120000 + 8210 + 3500);
  });

  it("drafts are included only on request and are labelled", async () => {
    const { state, views } = await scenario();
    const all = monthFigures(state, views, { includeDrafts: true });
    expect(all.at(-1)).toMatchObject({ month: "2026-08", basis: "draft" });
    expect(summarise(all, { kind: "lifetime" }, "USD").basis).toBe("mixed");
    expect(summarise(all, { kind: "month", month: "2026-08" }, "USD").basis).toBe("draft");
  });

  it("supports month-on-month comparison and drill-through to the entries behind a figure", async () => {
    const { state, views } = await scenario();
    const approved = monthFigures(state, views, { includeDrafts: false });
    const cmp = compareWithPrevious(approved, "2026-04")!;
    expect(cmp.previous!.month).toBe("2026-03");
    expect(cmp.deltas!.incomeMinor).toBe(cmp.current.totals.incomeMinor - cmp.previous!.totals.incomeMinor);
    const food = drillEntries(approved, { month: "2026-02", categoryId: "food" });
    expect(food.reduce((s, e) => s + e.expenseMinor, 0)).toBe(approved[1].totals.expensesByCategory.food);
    expect(drillEntries(approved, { measure: "income" }).reduce((s, e) => s + e.incomeMinor, 0)).toBe(summarise(approved, { kind: "lifetime" }, "USD").totals.incomeMinor);
  });
});

describe("Excel and PDF reports reconcile", () => {
  it("report model passes every validation check and excludes drafts", async () => {
    const { state, views } = await scenario();
    const model = buildReportModel(state, views, FIXED_NOW);
    expect(model.validation.length).toBeGreaterThan(20);
    expect(model.validation.filter((v) => !v.ok)).toEqual([]);
    expect(model.draftMonths).toEqual(["2026-08"]);
    expect(model.ledger.every((e) => e.month < "2026-08")).toBe(true);
  });

  it("the PDF report states the same figures as the Overview model, with no Money Owed sections", async () => {
    let ws = await runScenario("decided");
    const p = buildPreview(ws, "2026-09", NOW);
    ws = approveMonthFromPreview(recordPreview(ws, p), "2026-09", { previewHash: p.hash, userStatement: "Yes, I approve this preview as final.", now: NOW });
    const model = overviewModel(ws, { period: "lifetime" }, NOW);
    expect(model.validationOk).toBe(true);
    const official = buildOfficialModel(ws, NOW);
    expect(model.totals.expensesMinor).toBe(official.lifetime.expensesMinor);
    expect(model.totals.incomeMinor).toBe(official.lifetime.incomeMinor);
    const pdf = Buffer.from(await buildPdfReport({ profileName: "Synthetic", generatedAt: NOW.toISOString(), model, insights: model.insights.map((x) => ({ ...x, source: "Calculated by MoneyBhai (no AI)" })) })).toString("latin1");
    expect(pdf.startsWith("%PDF-")).toBe(true);
    for (const value of [model.totals.incomeMinor, model.totals.expensesMinor, model.totals.netSavingsMinor]) expect(pdf).toContain(`(${pdfAmount(value, "INR")})`);
    expect(pdf).toContain("checks passed");
    expect(pdf).not.toMatch(/Owed|Outstanding|Bills/);
    expect(pdfAmount(123456, "INR")).toMatch(/^INR\s1,234\.56$/);
  });
});
