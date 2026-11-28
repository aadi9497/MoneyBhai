import { describe, expect, it } from "vitest";
import { readWorkbook } from "@/lib/files/xlsx";
import { categoryMatrix, compareWithPrevious, drillEntries, monthFigures, summarise, totalsFromEntries, trend } from "@/lib/finance/analytics";
import { buildTxnViews, masterLedger } from "@/lib/finance/reconcile";
import { cellText, sheetRows, suggestHistoricalMapping } from "@/lib/finance/workbook";
import { parseDecimalAmount } from "@/lib/money";
import { buildExcelWorkbook } from "@/lib/reports/excel";
import { buildReportModel } from "@/lib/reports/model";
import { buildPdfReport, pdfAmount } from "@/lib/reports/pdf";
import { FIXED_NOW, importFixture } from "./helpers";
import { approvedDemoHistory } from "./workbook-helpers";

const minor = (v: unknown) => {
  const r = parseDecimalAmount(cellText(v as number), "USD");
  if (!r.ok) throw new Error(r.error);
  return r.amountMinor;
};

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

  it("the exported workbook has every sheet and its totals equal the ledger", async () => {
    const { state, views } = await scenario();
    const model = buildReportModel(state, views, FIXED_NOW);
    const grids = await readWorkbook(await buildExcelWorkbook(model));
    expect(grids.map((g) => g.name)).toEqual([
      "Summary", "Category Matrix", "Master Data", "Income", "Other Entries", "Outstanding Money", "Bills & Obligations", "Assumptions & Rules",
      ...model.months.map((m) => `Expenses ${m.month}`),
    ]);
    const sheet = (name: string) => sheetRows(grids.find((g) => g.name === name)!);
    const md = sheet("Master Data");
    const header = md.rows[0];
    const col = (h: string) => header.indexOf(h);
    const data = md.rows.slice(1).filter((_, i) => !md.summaryRowIndices.has(i + 1));
    expect(data).toHaveLength(masterLedger(state).length);
    const sum = (rows: string[][], c: number) => rows.reduce((s, r) => s + (r[c] ? minor(r[c]) : 0), 0);
    expect(sum(data, col("Expense"))).toBe(model.lifetime.expensesMinor);
    expect(sum(data, col("Income"))).toBe(model.lifetime.incomeMinor);
    expect(sum(data, col("Investment"))).toBe(model.lifetime.investmentsMinor);
    const totalRow = md.rows[md.rows.length - 1];
    expect(totalRow[0]).toBe("Total");
    expect(minor(totalRow[col("Expense")])).toBe(model.lifetime.expensesMinor);
    // Monthly expense sheets
    for (const m of model.expensesByMonth) {
      const s = sheet(`Expenses ${m.month}`);
      const rows = s.rows.slice(1, 1 + m.rows.length);
      expect(sum(rows, 5)).toBe(m.totalMinor);
      expect(minor(s.rows[1 + m.rows.length][5])).toBe(m.totalMinor);
    }
    // Summary KPIs
    const summary = sheet("Summary").rows;
    const kpi = (label: string) => minor(summary.find((r) => r[0] === label)![1]);
    expect(kpi("Income")).toBe(model.lifetime.incomeMinor);
    expect(kpi("Expenses")).toBe(model.lifetime.expensesMinor);
    expect(kpi("Net savings")).toBe(model.lifetime.netSavingsMinor);
    expect(sheet("Assumptions & Rules").rows.filter((r) => r[3] === "FAIL")).toEqual([]);
    // The exported Master Data can itself be mapped as a historical workbook.
    expect(suggestHistoricalMapping(md.rows).typeColumn).toBe(col("Type"));
  });

  it("the PDF report states the same lifetime figures", async () => {
    const { state, views } = await scenario();
    const model = buildReportModel(state, views, FIXED_NOW);
    const pdf = Buffer.from(await buildPdfReport(model)).toString("latin1");
    expect(pdf.startsWith("%PDF-")).toBe(true);
    for (const value of [model.lifetime.incomeMinor, model.lifetime.expensesMinor, model.lifetime.netSavingsMinor, model.lifetime.investmentsMinor]) {
      expect(pdf).toContain(`(${pdfAmount(value, "USD")})`);
    }
    expect(pdf).toContain(`checks passed`);
    expect(pdfAmount(123456, "INR")).toBe("INR 1,234.56");
  });
});
