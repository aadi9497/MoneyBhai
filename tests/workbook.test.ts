import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCardStatementSheet, buildHistorySheets, CARD_XLSX_FILE, HISTORY_FILE, plainRows } from "../scripts/generate-history-workbook";
import { readWorkbook } from "@/lib/files/xlsx";
import { importHistoricalWorkbook, importStatement, confirmHistoricalMonths } from "@/lib/finance/actions";
import { applyMapping } from "@/lib/finance/csv";
import { buildMonthView, masterLedger } from "@/lib/finance/reconcile";
import { demoProfileState } from "@/lib/finance/state";
import { sheetRows } from "@/lib/finance/workbook";
import { FIXED_NOW, FIXTURES, importFixture } from "./helpers";
import { approvedDemoHistory, bytes, importDemoHistory } from "./workbook-helpers";

const trim = <T,>(r: T[]) => {
  const out = [...r];
  while (out.length && (out.at(-1) === null || out.at(-1) === undefined)) out.pop();
  return out.map((c) => c ?? null);
};

describe("Excel fixtures", () => {
  it("match the deterministic generator cell for cell", async () => {
    const expected = [...buildHistorySheets()];
    const grids = await readWorkbook(bytes(HISTORY_FILE));
    expect(grids.map((g) => g.name)).toEqual(expected.map((s) => s.name));
    grids.forEach((g, i) => expect(g.rows.map(trim)).toEqual(plainRows(expected[i]).map(trim)));
    const card = buildCardStatementSheet(readFileSync(join(FIXTURES, "demo", "rewards-card-2026-10.csv"), "utf8"));
    expect((await readWorkbook(bytes(CARD_XLSX_FILE)))[0].rows.map(trim)).toEqual(plainRows(card).map(trim));
    expect(readFileSync(join(process.cwd(), "public", "samples", HISTORY_FILE)).equals(readFileSync(join(FIXTURES, "demo", HISTORY_FILE)))).toBe(true);
  });
});

describe("Historical workbook import", () => {
  it("maps columns and labels, skips totals rows and the Summary sheet, and validates stated totals", async () => {
    const { grids, sheets, mapping, maps, result } = await importDemoHistory();
    expect(grids[0].name).toBe("Summary");
    expect(sheets.map((s) => s.name)).toEqual(["Jan 2026", "Feb 2026", "Mar 2026", "Apr 2026", "May 2026", "Jun 2026", "Jul 2026"]);
    expect(mapping.signFromType).toBe(true);
    expect(Object.values(maps.types).every(Boolean)).toBe(true);
    expect(Object.values(maps.categories).every(Boolean)).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.summaryRows).toBe(7);
    expect(result.totalsChecks).toHaveLength(7);
    expect(result.totalsChecks.every((c) => c.ok)).toBe(true);
    expect(result.months).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"]);
    const dataRows = grids.slice(1).reduce((n, g) => n + g.rows.length - 2, 0);
    expect(result.rows).toHaveLength(dataRows);
  });

  it("imports through reconciliation; months need only coverage and month-end checks, which the user confirms", async () => {
    const { outcome } = await importDemoHistory();
    expect(outcome.imported).toBeGreaterThan(150);
    const jan = buildMonthView(outcome.state, "2026-01");
    expect(new Set(jan.issues.map((i) => i.kind))).toEqual(new Set(["coverage", "question"]));
    const rent = jan.transactions.find((v) => v.txn.description === "MAPLE COURT APTS RENT ACH")!;
    expect(rent.classification.source).toBe("workbook");
    expect(rent.contribution).toMatchObject({ expenseMinor: 120000, categoryId: "rent" });
    expect(rent.txn).toMatchObject({ origin: "xlsx", fileName: `${HISTORY_FILE} › Jan 2026` });
    const confirmed = confirmHistoricalMonths(outcome.state, outcome.months, FIXED_NOW);
    for (const m of outcome.months) expect(buildMonthView(confirmed, m).ready, m).toBe(true);
  });

  it("re-importing the workbook adds nothing; importing into approved months is refused", async () => {
    const first = await importDemoHistory();
    const again = await importDemoHistory(first.outcome.state);
    expect(again.outcome.imported).toBe(0);
    expect(again.outcome.alreadyImportedSheets).toHaveLength(7);
    const approved = await approvedDemoHistory();
    const fresh = importHistoricalWorkbook(approved, { fileName: "copy.xlsx", fileFingerprint: "other", rows: first.result.rows, now: FIXED_NOW });
    expect(fresh.imported).toBe(0);
    expect(fresh.skippedDuplicate + fresh.skippedLockedMonth).toBe(first.result.rows.length);
    expect(masterLedger(approved)).toHaveLength(first.outcome.imported);
  });
});

describe("Excel statement import", () => {
  it("reads an XLSX card statement exactly like its CSV and never imports the Total row", async () => {
    const state = demoProfileState();
    const [grid] = await readWorkbook(bytes(CARD_XLSX_FILE));
    const sheet = sheetRows(grid);
    const mapped = applyMapping(sheet.rows, state.mappings["demo-card"], "USD", { summaryRowIndices: sheet.summaryRowIndices });
    expect(mapped.errors).toEqual([]);
    expect(mapped.summaryRows).toEqual([sheet.rows.length - 1]);
    const viaXlsx = importStatement(state, { accountId: "demo-card", fileName: CARD_XLSX_FILE, fileFingerprint: "x", rows: mapped.rows, balanceCheck: mapped.balanceCheck, origin: "xlsx", now: FIXED_NOW });
    const viaCsv = (await importFixture(state, "demo/rewards-card-2026-10.csv", "demo-card")).state;
    expect(viaXlsx.state.transactions.map((t) => [t.id, t.amountMinor, t.txnDate])).toEqual(viaCsv.transactions.map((t) => [t.id, t.amountMinor, t.txnDate]));
    const duplicate = importStatement(viaCsv, { accountId: "demo-card", fileName: CARD_XLSX_FILE, fileFingerprint: "x", rows: mapped.rows, balanceCheck: "not_available", origin: "xlsx", now: FIXED_NOW });
    expect(duplicate.imported).toBe(0);
    expect(duplicate.skippedDuplicate).toBe(mapped.rows.length);
  });

  it("treats total and balance lines as summaries, but keeps dated purchases from merchants named TOTAL", () => {
    const rows = [["Date", "Description", "Amount"], ["2026-10-01", "TOTAL WINE & MORE", "-20.00"], ["", "Total", "-20.00"], ["", "Closing balance:", "100.00"]];
    const mapping = { ...demoProfileState().mappings["demo-card"], dateColumn: 0, postingDateColumn: null, descriptionColumn: 1, amountColumn: 2, referenceColumn: null, positiveMeans: "money_in" as const };
    const mapped = applyMapping(rows, mapping, "USD");
    expect(mapped.rows.map((r) => r.description)).toEqual(["TOTAL WINE & MORE"]);
    expect(mapped.summaryRows).toEqual([2, 3]);
    expect(mapped.errors).toEqual([]);
  });
});
