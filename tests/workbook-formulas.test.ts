/**
 * Historical workbooks whose transaction rows contain formulas (a serial-number
 * column such as =A14+1, amounts computed as =120.25/2) — synthetic data only.
 */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { readWorkbook } from "@/lib/files/xlsx";
import { importHistoricalWorkbook } from "@/lib/finance/actions";
import { demoProfileState } from "@/lib/finance/state";
import { applyHistoricalMapping, isAggregatingFormula, sheetRows, suggestHistoricalMapping, type ConfirmedAmount, type HistoricalMapping, type LabelMaps } from "@/lib/finance/workbook";
import { historicalSourceRef } from "@/lib/reconciliation/history";
import { FIXED_NOW } from "./helpers";

/** A month sheet in a typical user layout: category summary above, itemised rows below with a formula Sr.No column. */
async function userLayoutWorkbook(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sep 2026");
  ws.getCell("A1").value = "Category";
  ws.getCell("B1").value = "Amount (USD)";
  ws.getCell("A2").value = "Food";
  ws.getCell("B2").value = { formula: "SUMIF($C$6:$C$100,A2,$E$6:$E$100)", result: 12.5 };
  ws.getCell("A3").value = "Total Spend";
  ws.getCell("B3").value = { formula: "SUM(B2:B2)", result: 12.5 };
  ws.getRow(5).values = ["Sr.No", "Date", "Category", "Expense detail", "Amount (USD)", "Source"];
  const rows: [string, string, string, number | { formula: string; result: number }][] = [
    ["2026-09-01", "Food", "Corner Cafe", 12.5],
    ["2026-09-03", "Rent", "City Power electricity", { formula: "120.25/2", result: 60.125 }],
    ["2026-09-04", "Shopping", "Bookshop", { formula: "210.40-45.15", result: 165.25 }],
    ["2026-09-05", "Food", "Bakery", 0.30000000000000004],
    ["2026-09-06", "Household", "Grocer", -4.25],
  ];
  rows.forEach(([date, category, detail, amount], i) => {
    const r = 6 + i;
    ws.getCell(`A${r}`).value = i === 0 ? 1 : i === 1 ? { formula: "A6+1", result: 2, shareType: "shared", ref: "A7:A10" } as never : ({ sharedFormula: "A7", result: i + 1 } as never);
    ws.getCell(`B${r}`).value = new Date(`${date}T00:00:00Z`);
    ws.getCell(`C${r}`).value = category;
    ws.getCell(`D${r}`).value = detail;
    ws.getCell(`E${r}`).value = amount as never;
    ws.getCell(`F${r}`).value = "Everyday Checking";
  });
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

const labels: LabelMaps = { types: {}, categories: { Food: "food", Rent: "rent", Shopping: "shopping", Household: "household" }, accounts: { "Everyday Checking": "demo-checking" } };

async function prepared(confirmedAmounts?: ConfirmedAmount[]) {
  const state = demoProfileState();
  const [grid] = await readWorkbook(await userLayoutWorkbook());
  const sheet = sheetRows(grid);
  const suggested = suggestHistoricalMapping(sheet.rows);
  const mapping: HistoricalMapping = { ...suggested, base: { ...suggested.base, positiveMeans: "money_out" }, confirmedAmounts };
  const result = applyHistoricalMapping([sheet], mapping, labels, { defaultAccountId: "demo-checking", accounts: state.accounts });
  return { state, grid, sheet, mapping, result };
}

describe("aggregating formulas", () => {
  it.each([
    ["SUM(E14:E40)", 4, true],
    ["SUBTOTAL(9,E:E)", 4, true],
    ["SUMIF($C$14:$C$1000,A4,$E$14:$E$1000)", 1, true],
    ["E14+E15+E16", 4, true],
    ["'Jan 2026'!E9", 2, true],
    ["", 0, true],
    ["A14+1", 0, false],
    ["F2+E3", 5, false],
    ["120.25/2", 4, false],
    ["400.5+25", 4, false],
  ])("%s in column %i → %s", (formula, column, expected) => {
    expect(isAggregatingFormula(formula, column)).toBe(expected);
  });
});

describe("historical workbook rows with formulas", () => {
  it("reads shared serial-number formulas and keeps those rows as transactions; only SUM/SUMIF rows are summaries", async () => {
    const { grid, sheet } = await prepared();
    expect(grid.formulas?.[6]?.[0]).toBe("A6+1");
    expect(grid.formulas?.[8]?.[0]).toBe("A8+1");
    expect([...sheet.summaryRowIndices].sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it("refuses amounts that are not whole cents, naming the formula and Excel row, and never rounds", async () => {
    const { result } = await prepared();
    expect(result.errors.map((e) => [e.excelRow, e.message.slice(0, 40)])).toEqual([
      [7, "Amount 60.125 is the result of the formu"],
      [9, "Amount 0.30000000000000004 is not a whol"],
    ]);
    expect(result.errors[0].message).toMatch(/=120\.25\/2.*never rounds.*confirmedAmounts/);
    expect(result.errors[1].message).toMatch(/floating-point artefact of 0\.30/);
  });

  it("imports with the user's confirmed amounts, records them and the formulas in provenance, and keeps every other row exact", async () => {
    const { state, result } = await prepared([
      { sheet: "Sep 2026", row: 7, amount: "60.13", userStatement: "My half of the electricity bill was 60.13." },
      { sheet: "Sep 2026", row: 9, amount: "0.30", userStatement: "The bakery charge was 0.30." },
    ]);
    expect(result.errors).toEqual([]);
    expect(result.rows.map((r) => [r.excelRow, r.description, r.amountMinor])).toEqual([
      [6, "Corner Cafe", -1250],
      [7, "City Power electricity", -6013],
      [8, "Bookshop", -16525],
      [9, "Bakery", -30],
      [10, "Grocer", 425],
    ]);
    const power = result.rows.find((r) => r.excelRow === 7)!;
    expect(historicalSourceRef(power)).toBe('sheet "Sep 2026", Excel row 7; amount computed by the workbook formula =120.25/2; cell value 60.125 confirmed by the user as 60.13 (“My half of the electricity bill was 60.13.”)');
    expect(historicalSourceRef(result.rows.find((r) => r.excelRow === 8)!)).toBe('sheet "Sep 2026", Excel row 8; amount computed by the workbook formula =210.40-45.15');
    const outcome = importHistoricalWorkbook(state, { fileName: "history.xlsx", fileFingerprint: "fp", rows: result.rows, now: FIXED_NOW });
    expect(outcome.imported).toBe(5);
  });

  it("refuses confirmations that change an amount, target an exact cell, or name a row that is not imported", async () => {
    const { result } = await prepared([
      { sheet: "Sep 2026", row: 7, amount: "61.00", userStatement: "Use 54." },
      { sheet: "Sep 2026", row: 8, amount: "165.25", userStatement: "Confirm." },
      { sheet: "Sep 2026", row: 9, amount: "0.305", userStatement: "Keep it." },
      { sheet: "Other", row: 3, amount: "1.00", userStatement: "?" },
    ]);
    const byRow: Record<string, string> = {};
    for (const e of result.errors) byRow[`${e.sheet}:${e.excelRow}`] = `${byRow[`${e.sheet}:${e.excelRow}`] ?? ""}\n${e.message}`;
    expect(byRow["Sep 2026:7"]).toMatch(/differs from the cell value 60\.125 by one USD minor unit or more/);
    expect(byRow["Sep 2026:8"]).toMatch(/already exact/);
    expect(byRow["Sep 2026:9"]).toMatch(/at most 2 decimal places/);
    expect(byRow["Other:3"]).toMatch(/does not match a sheet being imported/);
    // A refused confirmation leaves the cell unresolved, so its own error is still reported and nothing can be imported.
    expect(byRow["Sep 2026:7"]).toMatch(/never rounds/);
  });
});
