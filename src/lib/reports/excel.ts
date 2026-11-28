/**
 * Consolidated MoneyBhai Excel workbook, generated on the device from the
 * report model (approved months only). ExcelJS is loaded on demand.
 */
import { minorUnitExponent, money, toDecimalString } from "@/lib/money";
import { fmtMonth } from "@/lib/format";
import type { ReportModel, ReportRow } from "./model";

type Ws = import("exceljs").Worksheet;
type CellInput = string | number | Date | null | { formula: string; result: number };

const BRAND = "FF047857";
const BRAND_LIGHT = "FFECFDF5";

export async function buildExcelWorkbook(model: ReportModel): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "MoneyBhai";
  wb.created = wb.modified = new Date(model.generatedAt);
  const cur = model.currency;
  const exp = minorUnitExponent(cur);
  const numFmt = exp === 0 ? "#,##0;[Red]-#,##0" : `#,##0.${"0".repeat(exp)};[Red]-#,##0.${"0".repeat(exp)}`;
  const n = (minor: number) => Number(toDecimalString(money(minor, cur)));
  const colLetter = (i: number) => {
    let s = "";
    for (let c = i + 1; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
    return s;
  };

  /** Write a header + rows table with a formula totals row for money columns. Returns the next free row. */
  function table(ws: Ws, startRow: number, headers: string[], rows: CellInput[][], money: number[], opts: { total?: boolean; filter?: boolean; widths?: number[] } = {}): number {
    const header = ws.getRow(startRow);
    headers.forEach((h, i) => {
      const cell = header.getCell(i + 1);
      cell.value = h;
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND } };
      cell.alignment = { vertical: "middle", wrapText: true };
    });
    rows.forEach((r, ri) => {
      const row = ws.getRow(startRow + 1 + ri);
      r.forEach((v, ci) => {
        const cell = row.getCell(ci + 1);
        cell.value = v as never;
        if (money.includes(ci)) cell.numFmt = numFmt;
        if (v instanceof Date) cell.numFmt = "yyyy-mm-dd";
      });
    });
    let next = startRow + 1 + rows.length;
    if (opts.total !== false && money.length) {
      const row = ws.getRow(next);
      row.getCell(1).value = "Total";
      row.font = { bold: true };
      for (const ci of money) {
        const L = colLetter(ci);
        const sum = rows.reduce((a, r) => a + (typeof r[ci] === "number" ? (r[ci] as number) : 0), 0);
        const cell = row.getCell(ci + 1);
        cell.value = { formula: rows.length ? `SUM(${L}${startRow + 1}:${L}${startRow + rows.length})` : "0", result: Number(sum.toFixed(exp)) };
        cell.numFmt = numFmt;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND_LIGHT } };
        cell.border = { top: { style: "thin" } };
      }
      next++;
    }
    if (opts.filter && rows.length) ws.autoFilter = { from: { row: startRow, column: 1 }, to: { row: startRow + rows.length, column: headers.length } };
    opts.widths?.forEach((w, i) => (ws.getColumn(i + 1).width = w));
    return next + 1;
  }

  const title = (ws: Ws, text: string, sub: string) => {
    ws.getCell("A1").value = text;
    ws.getCell("A1").font = { bold: true, size: 14, color: { argb: BRAND } };
    ws.getCell("A2").value = sub;
    ws.getCell("A2").font = { italic: true, color: { argb: "FF6B7280" } };
  };
  const dateOf = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  };
  const basis = `${model.profileName} · approved months only · ${cur} · generated ${model.generatedAt.slice(0, 10)} on this device`;

  // Summary
  const summary = wb.addWorksheet("Summary", { views: [{ showGridLines: false }] });
  title(summary, "MoneyBhai — Financial Summary", basis);
  const L = model.lifetime;
  let r = table(
    summary,
    4,
    ["Lifetime KPI", "Value"],
    [
      ["Income", n(L.incomeMinor)],
      ["Expenses", n(L.expensesMinor)],
      ["Net savings", n(L.netSavingsMinor)],
      ["Investments", n(L.investmentsMinor)],
      ["Owed to you (outstanding)", n(model.receivablesMinor)],
      ["You owe (outstanding)", n(model.payablesMinor)],
    ],
    [1],
    { total: false },
  );
  summary.getCell(`A${r - 1}`).value = "Savings rate";
  summary.getCell(`B${r - 1}`).value = L.savingsRatePercent === null ? "—" : L.savingsRatePercent / 100;
  summary.getCell(`B${r - 1}`).numFmt = "0.00%";
  r = table(
    summary,
    r + 1,
    ["Year", "Income", "Expenses", "Net savings", "Investments", "Savings rate"],
    model.years.map((y) => [y.year, n(y.totals.incomeMinor), n(y.totals.expensesMinor), n(y.totals.netSavingsMinor), n(y.totals.investmentsMinor), y.totals.savingsRatePercent === null ? null : y.totals.savingsRatePercent / 100]),
    [1, 2, 3, 4],
  );
  const monthStart = r;
  r = table(
    summary,
    r,
    ["Month", "Approved version", "Income", "Expenses", "Net savings", "Savings rate", "Investments", "Cumulative savings", "Transactions"],
    model.trend.map((t, i) => [fmtMonth(t.month, "short"), model.months[i].version, n(t.incomeMinor), n(t.expensesMinor), n(t.netSavingsMinor), t.savingsRatePercent === null ? null : t.savingsRatePercent / 100, n(t.investmentsMinor), n(t.cumulativeSavingsMinor), model.months[i].totals.transactionCount]),
    [2, 3, 4, 6],
    { widths: [28, 18, 16, 16, 16, 14, 16, 18, 14] },
  );
  for (let i = 0; i < model.trend.length; i++) {
    summary.getCell(`F${monthStart + 1 + i}`).numFmt = "0.00%";
    summary.getCell(`H${monthStart + 1 + i}`).numFmt = numFmt;
  }
  for (let row = 5; row < monthStart; row++) if (summary.getCell(`F${row}`).value !== null && typeof summary.getCell(`F${row}`).value === "number") summary.getCell(`F${row}`).numFmt = "0.00%";
  summary.getCell(`A${r}`).value = model.validation.every((v) => v.ok) ? `✔ All ${model.validation.length} validation checks passed (see Assumptions & Rules).` : "✖ Some validation checks failed — see Assumptions & Rules.";
  summary.getCell(`A${r}`).font = { bold: true, color: { argb: model.validation.every((v) => v.ok) ? BRAND : "FFB91C1C" } };

  // Category matrix
  const mx = wb.addWorksheet("Category Matrix", { views: [{ state: "frozen", xSplit: 1, ySplit: 4 }] });
  title(mx, "Spending by category and month", basis);
  table(
    mx,
    4,
    ["Category", ...model.matrix.months.map((m) => fmtMonth(m, "short")), "Total"],
    model.matrix.rows.map((row) => [row.name, ...row.cells.map(n), n(row.totalMinor)]),
    model.matrix.months.map((_, i) => i + 1).concat(model.matrix.months.length + 1),
    { widths: [22, ...model.matrix.months.map(() => 13), 15] },
  );

  // Master Data
  const md = wb.addWorksheet("Master Data", { views: [{ state: "frozen", ySplit: 1 }] });
  const ledgerRow = (e: ReportRow): CellInput[] => [
    dateOf(e.date), e.month, e.version, e.accountName, e.description, e.merchant, e.typeLabel, e.categoryName || null,
    n(e.baseAmountMinor), e.originalCurrency, e.originalCurrency === cur ? null : Number(toDecimalString(money(e.originalAmountMinor, e.originalCurrency))),
    n(e.expenseMinor), n(e.incomeMinor), n(e.investmentMinor), n(e.otherReceivedMinor), n(e.otherSentMinor), n(e.rewardsMinor),
    e.decisionSource, e.reason, e.note, e.provenance, e.txnId,
  ];
  table(
    md,
    1,
    ["Date", "Month", "Version", "Account", "Description", "Merchant", "Type", "Category", `Amount (${cur})`, "Original currency", "Original amount", "Expense", "Income", "Investment", "Other received", "Other sent", "Rewards", "Decision source", "Reason", "Note", "Source (file, row, fingerprint)", "Transaction ID"],
    model.ledger.map(ledgerRow),
    [8, 11, 12, 13, 14, 15, 16],
    { filter: true, widths: [12, 9, 8, 20, 34, 24, 18, 15, 14, 10, 12, 12, 12, 12, 12, 12, 10, 16, 48, 20, 48, 22] },
  );

  // Income
  const inc = wb.addWorksheet("Income", { views: [{ state: "frozen", ySplit: 1 }] });
  table(inc, 1, ["Date", "Month", "Description", "Account", "Income", "Decision source", "Source"], model.income.map((e) => [dateOf(e.date), e.month, e.description, e.accountName, n(e.incomeMinor), e.decisionSource, e.provenance]), [4], { filter: true, widths: [12, 9, 36, 20, 14, 16, 48] });

  // Other Entries
  const other = wb.addWorksheet("Other Entries", { views: [{ state: "frozen", ySplit: 1 }] });
  table(
    other,
    1,
    ["Date", "Month", "Description", "Type", "Account", `Amount (${cur})`, "Investment", "Other received", "Other sent", "Rewards", "Reason"],
    model.otherEntries.map((e) => [dateOf(e.date), e.month, e.description, e.typeLabel, e.accountName, n(e.baseAmountMinor), n(e.investmentMinor), n(e.otherReceivedMinor), n(e.otherSentMinor), n(e.rewardsMinor), e.reason]),
    [5, 6, 7, 8, 9],
    { filter: true, widths: [12, 9, 36, 22, 20, 14, 12, 14, 12, 10, 50] },
  );

  // Outstanding Money
  const owe = wb.addWorksheet("Outstanding Money");
  title(owe, "Outstanding money", `Owed to you ${toDecimalString(money(model.receivablesMinor, cur))} ${cur} · You owe ${toDecimalString(money(model.payablesMinor, cur))} ${cur}`);
  table(
    owe,
    4,
    ["Person", "Direction", "Expense", "Date", "Currency", "Original", "Settled", "Waived", "Outstanding", "Status"],
    model.obligations.map((o) => [o.participant, o.direction === "receivable" ? "Owes you" : "You owe", o.description, dateOf(o.date), o.currency, n(o.originalMinor), n(o.settledMinor), n(o.waivedMinor), n(o.outstandingMinor), o.status.replace("_", " ")]),
    [5, 6, 7, 8],
    { widths: [18, 12, 30, 12, 10, 12, 12, 12, 14, 18] },
  );
  if (model.obligations.length === 0) owe.getCell("A6").value = "No shared expenses, receivables or payables recorded.";

  // Bills & Obligations
  const bills = wb.addWorksheet("Bills & Obligations");
  title(bills, "Bills & Obligations", "Not yet available");
  bills.getCell("A4").value = "No recurring bill records exist yet — the bill checklist with manual payment confirmation arrives in Phase 3. Receivables and payables are on the Outstanding Money sheet.";
  bills.getColumn(1).width = 120;

  // Assumptions & Rules + validation
  const asm = wb.addWorksheet("Assumptions & Rules");
  title(asm, "Assumptions, rules and validation", basis);
  const next = table(asm, 4, ["Topic", "Detail"], model.assumptions, [], { total: false, widths: [32, 100] });
  table(asm, next, ["Validation check", "Expected", "Actual", "Result"], model.validation.map((v) => [v.check, v.unit === "count" ? v.expectedMinor : n(v.expectedMinor), v.unit === "count" ? v.actualMinor : n(v.actualMinor), v.ok ? "PASS" : "FAIL"]), [1, 2], { total: false });

  // Individual approved monthly expense sheets
  for (const m of model.expensesByMonth) {
    const ws = wb.addWorksheet(`Expenses ${m.month}`, { views: [{ state: "frozen", ySplit: 1 }] });
    const after = table(
      ws,
      1,
      ["Date", "Description", "Category", "Account", "Type", "Expense", "Note"],
      m.rows.map((e) => [dateOf(e.date), e.description, e.categoryName || null, e.accountName, e.typeLabel, n(e.expenseMinor), e.note]),
      [5],
      { filter: true, widths: [12, 36, 16, 20, 18, 14, 30] },
    );
    const byCat = model.months.find((x) => x.month === m.month)!.totals.expensesByCategory;
    table(ws, after, ["Category", "Expense"], model.matrix.rows.filter((row) => byCat[row.categoryId]).map((row) => [row.name, n(byCat[row.categoryId])]), [1]);
  }

  return new Uint8Array(await wb.xlsx.writeBuffer());
}
