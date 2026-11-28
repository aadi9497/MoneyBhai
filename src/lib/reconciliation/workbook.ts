/**
 * Consolidated Excel workbook contract (see the skill's
 * references/workbook-contract.md). Sheets, in order:
 *
 *   Overview · Master Data · Income · Other Entries · Rulebook · one sheet
 *   per approved month ("Sep 2026" …)
 *
 * Never: Money Owed, Bills & Obligations, a separate Summary or a separate
 * Category Matrix sheet. Every figure comes from the OfficialModel (the
 * approved ledger). Totals rows are formulas with cached results, and
 * validateConsolidatedWorkbook() re-reads the file to prove it.
 */
import { fmtMonth } from "@/lib/format";
import { money, parseDecimalAmount, toDecimalString } from "@/lib/money";
import type { OfficialEntry, OfficialModel } from "./outputs";
import type { Workspace } from "./types";

type Ws = import("exceljs").Worksheet;
type CellInput = string | number | Date | null;

export const FIXED_SHEETS = ["Overview", "Master Data", "Income", "Other Entries", "Rulebook"] as const;
export const FORBIDDEN_SHEETS = ["Money Owed", "Outstanding Money", "Bills & Obligations", "Summary", "Category Matrix"] as const;
export const monthSheetName = (month: string) => fmtMonth(month, "short");
export const expectedSheetNames = (model: OfficialModel) => [...FIXED_SHEETS, ...model.months.map((m) => monthSheetName(m.month))];

export const MASTER_DATA_COLUMNS = [
  "Date", "Month", "Approved version", "Account", "Account ID", "Description", "Merchant", "Type", "Type code", "Category", "Category ID", "Reports under",
  "Amount", "Original currency", "Original amount", "Expense", "Income", "Investment", "Other received", "Other sent", "Rewards",
  "Decision source", "Decision layer", "Reason", "Note", "Provenance", "Shared expense ID", "Transaction ID",
  "Date basis", "Reported sent (informational)", "Reported received (informational)", "Personal amount", "Adjustment reason",
] as const;
/** Columns added after the first release: a MoneyBhai workbook without them is still restored (they default to empty). */
export const OPTIONAL_MASTER_DATA_COLUMNS: ReadonlySet<string> = new Set(["Date basis", "Reported sent (informational)", "Reported received (informational)", "Personal amount", "Adjustment reason"]);
const MD_MONEY = [12, 15, 16, 17, 18, 19, 20, 29, 30, 31];
export const DATE_BASIS_LABELS = { transaction: "Transaction date", posting: "Posting date (confirmed by you)", assigned: "Assigned accounting date (not a verified transaction date)" } as const;

const BRAND = "FF047857";
const BRAND_LIGHT = "FFECFDF5";

export async function buildConsolidatedWorkbook(ws: Workspace, model: OfficialModel): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "MoneyBhai";
  wb.created = wb.modified = new Date(model.generatedAt);
  const cur = model.currency;
  const exp = model.minorUnitExponent;
  const numFmt = exp === 0 ? "#,##0;[Red]-#,##0" : `#,##0.${"0".repeat(exp)};[Red]-#,##0.${"0".repeat(exp)}`;
  const n = (minor: number) => Number(toDecimalString(money(minor, cur)));
  const col = (i: number) => {
    let s = "";
    for (let c = i + 1; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
    return s;
  };
  const dateOf = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  };

  /** Header + rows, money columns formatted, optional formula totals row. Returns the next free row (one blank row after). */
  function table(sheet: Ws, startRow: number, headers: string[], rows: CellInput[][], moneyCols: number[], opts: { total?: boolean; widths?: number[]; percentCols?: number[]; filter?: boolean } = {}): number {
    const h = sheet.getRow(startRow);
    headers.forEach((text, i) => {
      const cell = h.getCell(i + 1);
      cell.value = text;
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND } };
      cell.alignment = { vertical: "middle", wrapText: true };
    });
    rows.forEach((r, ri) => {
      const row = sheet.getRow(startRow + 1 + ri);
      r.forEach((v, ci) => {
        const cell = row.getCell(ci + 1);
        cell.value = v as never;
        if (moneyCols.includes(ci)) cell.numFmt = numFmt;
        if (opts.percentCols?.includes(ci)) cell.numFmt = "0.00%";
        if (v instanceof Date) cell.numFmt = "yyyy-mm-dd";
      });
    });
    let next = startRow + 1 + rows.length;
    if (opts.total !== false && moneyCols.length) {
      const row = sheet.getRow(next);
      row.getCell(1).value = "Total";
      row.font = { bold: true };
      for (const ci of moneyCols) {
        const L = col(ci);
        // Cached result computed in exact minor units, then shown as a decimal.
        const sumMinor = rows.reduce((a, r) => a + (typeof r[ci] === "number" ? toMinorExact(r[ci] as number, cur, exp) : 0), 0);
        const cell = row.getCell(ci + 1);
        cell.value = { formula: rows.length ? `SUM(${L}${startRow + 1}:${L}${startRow + rows.length})` : "0", result: n(sumMinor) };
        cell.numFmt = numFmt;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND_LIGHT } };
        cell.border = { top: { style: "thin" } };
      }
      next++;
    }
    if (opts.filter && rows.length) sheet.autoFilter = { from: { row: startRow, column: 1 }, to: { row: startRow + rows.length, column: headers.length } };
    opts.widths?.forEach((w, i) => (sheet.getColumn(i + 1).width = w));
    return next + 1;
  }
  const title = (sheet: Ws, text: string, sub: string) => {
    sheet.getCell("A1").value = text;
    sheet.getCell("A1").font = { bold: true, size: 14, color: { argb: BRAND } };
    sheet.getCell("A2").value = sub;
    sheet.getCell("A2").font = { italic: true, color: { argb: "FF6B7280" } };
  };
  const section = (sheet: Ws, row: number, text: string) => {
    sheet.getCell(`A${row}`).value = text;
    sheet.getCell(`A${row}`).font = { bold: true, size: 12, color: { argb: BRAND } };
    return row + 1;
  };
  const rate = (r: number | null) => (r === null ? null : Number((r / 100).toFixed(6)));
  const basis = `${model.profile} · approved months only · ${cur} · generated ${model.generatedAt.slice(0, 10)} on this device`;

  // ---- Overview ------------------------------------------------------------
  const ov = wb.addWorksheet("Overview", { views: [{ showGridLines: false }] });
  title(ov, "MoneyBhai — Consolidated financial overview", basis);
  const revising = model.months.filter((m) => m.revisionInProgress);
  if (revising.length) {
    ov.getCell("A3").value = `Revision in progress: ${revising.map((m) => `${monthSheetName(m.month)} (approved v${m.version} remains official until the revision is approved)`).join("; ")}`;
    ov.getCell("A3").font = { italic: true, color: { argb: "FFB45309" } };
  }
  const L = model.lifetime;
  let r = section(ov, 4, "Key figures (all approved months)");
  r = table(ov, r, ["KPI", "Value"], [
    ["Total income", n(L.incomeMinor)],
    ["Total personal expenditure", n(L.expensesMinor)],
    ["Net savings", n(L.netSavingsMinor)],
    ["Savings rate", rate(L.savingsRatePercent)],
    ["Net investments (tracked separately)", n(L.investmentsMinor)],
    ["Approved months", model.months.length],
    ["Approved transactions", model.ledger.length],
  ], [1], { total: false, widths: [36, 18, 16, 16, 16, 14, 16, 16, 16, 14, 18, 18, 14] });
  // Format the non-money KPI cells.
  for (let i = r - 8; i < r - 1; i++) {
    const label = ov.getCell(`A${i}`).value;
    if (label === "Savings rate") ov.getCell(`B${i}`).numFmt = "0.00%";
    if (label === "Approved months" || label === "Approved transactions") ov.getCell(`B${i}`).numFmt = "0";
  }
  r = section(ov, r, "Monthly summary and trend");
  let prevExp: number | null = null;
  const monthRows = model.months.map((m, i) => {
    const t = m.totals;
    const delta = prevExp === null ? null : n(t.expensesMinor - prevExp);
    prevExp = t.expensesMinor;
    return [monthSheetName(m.month), m.version, n(t.incomeMinor), n(t.expensesMinor), n(t.netSavingsMinor), rate(t.savingsRatePercent), n(t.investmentsMinor), n(t.otherEntriesReceivedMinor ?? t.otherReceivedMinor), n(t.otherEntriesSentMinor ?? t.otherSentMinor), n(t.rewardsMinor), n(model.trend[i].cumulativeSavingsMinor), delta, t.transactionCount] as CellInput[];
  });
  const monthStart = r;
  r = table(ov, r, ["Month", "Approved version", "Income", "Personal expenditure", "Net savings", "Savings rate", "Investments", "Other Entries – Received", "Other Entries – Sent", "Rewards", "Cumulative savings", "Expenditure change vs previous month", "Transactions"], monthRows, [2, 3, 4, 6, 7, 8, 9], { percentCols: [5] });
  for (let i = 0; i < monthRows.length; i++) {
    ov.getCell(`K${monthStart + 1 + i}`).numFmt = numFmt;
    ov.getCell(`L${monthStart + 1 + i}`).numFmt = numFmt;
  }
  r = section(ov, r, "Category matrix (personal expenditure by category and month)");
  r = table(ov, r, ["Category", ...model.matrix.months.map(monthSheetName), "Total"], model.matrix.rows.map((row) => [row.name, ...row.cells.map(n), n(row.totalMinor)]), model.matrix.months.map((_, i) => i + 1).concat(model.matrix.months.length + 1));
  r = section(ov, r, "Validation");
  const allOk = model.validation.every((v) => v.ok);
  r = table(ov, r, ["Check", "Expected", "Actual", "Result"], model.validation.map((v) => [v.check, v.unit === "count" ? v.expected : n(v.expected), v.unit === "count" ? v.actual : n(v.actual), v.ok ? "PASS" : "FAIL"]), [1, 2], { total: false });
  ov.getCell(`A${r}`).value = allOk ? `✔ All ${model.validation.length} validation checks passed. All sheets derive from the same approved ledger.` : "✖ Validation failed — do not rely on this workbook.";
  ov.getCell(`A${r}`).font = { bold: true, color: { argb: allOk ? BRAND : "FFB91C1C" } };

  // ---- Master Data ---------------------------------------------------------
  const md = wb.addWorksheet("Master Data", { views: [{ state: "frozen", ySplit: 1 }] });
  const mdRow = (e: OfficialEntry): CellInput[] => [
    dateOf(e.date), e.month, e.version, e.accountName, e.accountId, e.description, e.merchant, e.typeLabel, e.type, e.categoryName, e.categoryId, e.reportsUnder,
    n(e.baseAmountMinor), e.originalCurrency, Number(toDecimalString(money(e.originalAmountMinor, e.originalCurrency))),
    n(e.expenseMinor), n(e.incomeMinor), n(e.investmentMinor), n(e.otherReceivedMinor), n(e.otherSentMinor), n(e.rewardsMinor),
    e.decisionSource, e.layer, e.reason, e.note, e.provenance, e.sharedExpenseId, e.txnId,
    DATE_BASIS_LABELS[e.dateSource ?? "transaction"], n(e.reportedSentMinor ?? 0), n(e.reportedReceivedMinor ?? 0), e.personalShareMinor == null ? null : n(e.personalShareMinor), e.adjustmentReason ?? null,
  ];
  table(md, 1, MASTER_DATA_COLUMNS.map((c) => (c === "Amount" ? `Amount (${cur})` : c)), model.ledger.map(mdRow), MD_MONEY, { filter: true, widths: [12, 9, 9, 20, 16, 34, 24, 18, 18, 15, 14, 15, 14, 10, 12, 12, 12, 12, 12, 12, 10, 16, 22, 48, 30, 48, 18, 22, 26, 14, 14, 14, 40] });

  // ---- Income --------------------------------------------------------------
  const inc = wb.addWorksheet("Income", { views: [{ state: "frozen", ySplit: 1 }] });
  table(inc, 1, ["Date", "Month", "Description", "Account", `Income (${cur})`, "Decided by", "Reason", "Source", "Transaction ID"], model.ledger.filter((e) => e.incomeMinor !== 0).map((e) => [dateOf(e.date), e.month, e.description, e.accountName, n(e.incomeMinor), e.layer, e.reason, e.provenance, e.txnId]), [4], { filter: true, widths: [12, 9, 36, 20, 14, 22, 40, 48, 22] });

  // ---- Other Entries -------------------------------------------------------
  const other = wb.addWorksheet("Other Entries", { views: [{ state: "frozen", ySplit: 1 }] });
  table(
    other,
    1,
    ["Date", "Month", "Description", "Type", "Account", `Amount (${cur})`, "Investment", "Received", "Sent", "Rewards", "Also counted as", "Reason", "Source", "Transaction ID"],
    // Entries that are neither expense nor income, plus expense- or income-bearing payments the user also reports as money sent/received (informational; counted once, under their disposition).
    model.ledger
      .filter((e) => (e.expenseMinor === 0 && e.incomeMinor === 0) || e.reportedSentMinor || e.reportedReceivedMinor)
      .map((e) => [
        dateOf(e.date), e.month, e.description, e.typeLabel, e.accountName, n(e.baseAmountMinor), n(e.investmentMinor),
        n(e.otherReceivedMinor + (e.reportedReceivedMinor ?? 0)), n(e.otherSentMinor + (e.reportedSentMinor ?? 0)), n(e.rewardsMinor),
        e.reportedSentMinor || e.reportedReceivedMinor ? `${e.typeLabel}${e.categoryName ? ` / ${e.categoryName}` : ""} — counted once in ${e.expenseMinor ? "expenditure" : "income"}` : null,
        e.reason, e.provenance, e.txnId,
      ]),
    [5, 6, 7, 8, 9],
    { filter: true, widths: [12, 9, 36, 24, 20, 14, 12, 14, 12, 10, 40, 50, 48, 22] },
  );

  // ---- Rulebook ------------------------------------------------------------
  const rb = wb.addWorksheet("Rulebook");
  title(rb, "Rulebook — categories, rules and policies", basis);
  const e = ws.engine;
  let rr = section(rb, 4, "Categories");
  rr = table(rb, rr, ["ID", "Name", "Definition", "Parent", "Foundation", "Status", "Merged into"], e.categories.map((c) => [c.id, c.name, ws.categoryMeta[c.id]?.description ?? "", ws.categoryMeta[c.id]?.parentId ?? null, c.foundation ? "Yes" : "No", c.archived ? "Archived" : "Active", ws.categoryMeta[c.id]?.mergedInto ?? null]), [], { total: false, widths: [18, 22, 60, 16, 12, 12, 16] });
  rr = section(rb, rr, "Rules (your words, and how each is applied)");
  const engineRule = (id: string | null) => e.rules.find((x) => x.id === id);
  rr = table(
    rb,
    rr,
    ["Rule ID", "Rule", "Applied as", "Conditions", "Classification", "Priority", "Version", "Effective from", "Status"],
    ws.rulebook.map((nl) => {
      const er = engineRule(nl.engineRuleId);
      return [nl.id, nl.text, nl.enforcement === "deterministic" ? "Deterministic rule" : "Interpreter guidance (confirmed in each preview)", er ? JSON.stringify(er.conditions) : null, er ? `${er.action.type}${er.action.categoryId ? ` / ${er.action.categoryId}` : ""}` : null, er?.priority ?? null, er?.version ?? nl.version, er?.effectiveFrom ?? null, nl.status === "active" && (er?.active ?? true) ? "Active" : "Archived"];
    }),
    [],
    { total: false },
  );
  const otherRules = e.rules.filter((x) => !ws.rulebook.some((nl) => nl.engineRuleId === x.id));
  if (otherRules.length) rr = table(rb, rr, ["Engine rule ID", "Name", "Conditions", "Classification", "Priority", "Version", "Effective from", "Status"], otherRules.map((x) => [x.id, x.name, JSON.stringify(x.conditions), `${x.action.type}${x.action.categoryId ? ` / ${x.action.categoryId}` : ""}`, x.priority, x.version, x.effectiveFrom, x.active ? "Active" : "Inactive"]), [], { total: false });
  rr = section(rb, rr, "Policies");
  table(rb, rr, ["Policy", "Setting"], [
    ["Base currency", `${cur} — foreign amounts use the settlement amount you confirmed; no exchange rates are estimated`],
    ["Cash withdrawals", e.profile.cashPolicy === "withdrawal_expense" ? "Counted as Miscellaneous spending when withdrawn" : "Moved to a cash wallet; cash purchases count as spending"],
    ["Shared housing", e.profile.sharedHousing ? "Rent and utilities count at the personal share you confirm each month" : "Not shared"],
    ["Income sources", e.profile.incomeSources.map((s) => `${s.name} (${s.keywords.join(", ") || "no keywords"})`).join("; ") || "None designated"],
    ["Net savings", "Income − personal expenditure. Savings rate = net savings ÷ positive income"],
    ["Excluded from spending", "Card repayments, own-account transfers, investments, other money sent/received, reimbursements"],
    ["One-time corrections", "Apply only to their transaction; never turned into rules automatically"],
    ["Approval", "Months are official only after you approve the complete preview; approved months are immutable and versioned"],
  ], [], { total: false });

  // ---- Monthly sheets ------------------------------------------------------
  for (const m of model.months) {
    const sheet = wb.addWorksheet(monthSheetName(m.month), { views: [{ state: "frozen", ySplit: 1 }] });
    const expenses = m.entries.filter((x) => x.expenseMinor !== 0).sort((a, b) => (a.reportsUnder ?? "").localeCompare(b.reportsUnder ?? "") || a.date.localeCompare(b.date));
    let row = table(sheet, 1, ["Date", "Description", "Category", "Reports under", "Account", "Type", `Expense (${cur})`, "Decided by", "Note", "Transaction ID"], expenses.map((x) => [dateOf(x.date), x.description, x.categoryName, x.reportsUnder, x.accountName, x.typeLabel, n(x.expenseMinor), x.layer, x.note, x.txnId]), [6], { filter: true, widths: [12, 36, 16, 16, 20, 18, 14, 22, 30, 22] });
    row = table(sheet, row, ["Category", `Expense (${cur})`], m.categoryTotals.map((c) => [c.name, n(c.totalMinor)]), [1]);
    row = table(sheet, row, ["Month summary", "Value"], [
      ["Income", n(m.totals.incomeMinor)],
      ["Personal expenditure", n(m.totals.expensesMinor)],
      ["Net savings", n(m.totals.netSavingsMinor)],
      ["Savings rate", rate(m.totals.savingsRatePercent)],
      ["Investments (net)", n(m.totals.investmentsMinor)],
      ["Approved version", m.version],
    ], [1], { total: false });
    sheet.getCell(`B${row - 4}`).numFmt = "0.00%";
    sheet.getCell(`B${row - 2}`).numFmt = "0";
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** Exact conversion of a cell number (written from a decimal string) back to minor units. */
export function toMinorExact(value: number, currency: string, exponent: number): number {
  const parsed = parseDecimalAmount(value.toFixed(exponent), currency);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.amountMinor;
}

export interface WorkbookCheck {
  check: string;
  expected: string;
  actual: string;
  ok: boolean;
}

/** Re-open the generated file and verify its structure and totals against the approved ledger. */
export async function validateConsolidatedWorkbook(bytes: Uint8Array, model: OfficialModel): Promise<WorkbookCheck[]> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  const cur = model.currency;
  const exp = model.minorUnitExponent;
  const checks: WorkbookCheck[] = [];
  const add = (check: string, expected: string | number, actual: string | number) => checks.push({ check, expected: String(expected), actual: String(actual), ok: String(expected) === String(actual) });
  const names = wb.worksheets.map((w) => w.name);
  add("Sheets are exactly the contract, in order", expectedSheetNames(model).join(" | "), names.join(" | "));
  add("No forbidden sheets (Money Owed, Bills & Obligations, Summary, Category Matrix)", 0, names.filter((n) => (FORBIDDEN_SHEETS as readonly string[]).includes(n)).length);
  const value = (v: unknown): unknown => (v && typeof v === "object" && "result" in (v as object) ? (v as { result: unknown }).result : v);
  const minorOf = (v: unknown) => (typeof value(v) === "number" ? toMinorExact(value(v) as number, cur, exp) : 0);

  const md = wb.getWorksheet("Master Data");
  if (md) {
    const header = (md.getRow(1).values as unknown[]).slice(1).map(String);
    const idCol = header.indexOf("Transaction ID") + 1;
    const colOf = (name: string) => header.indexOf(name) + 1;
    let rows = 0;
    const sums = { Expense: 0, Income: 0, Investment: 0 };
    md.eachRow((row, i) => {
      if (i === 1 || !row.getCell(idCol).value) return;
      rows++;
      for (const k of Object.keys(sums) as (keyof typeof sums)[]) sums[k] += minorOf(row.getCell(colOf(k)).value);
    });
    add("Master Data rows = approved ledger entries", model.ledger.length, rows);
    add("Master Data expenditure = lifetime expenditure", model.lifetime.expensesMinor, sums.Expense);
    add("Master Data income = lifetime income", model.lifetime.incomeMinor, sums.Income);
    add("Master Data investments = lifetime investments", model.lifetime.investmentsMinor, sums.Investment);
  }
  const other = wb.getWorksheet("Other Entries");
  if (other) {
    const header = (other.getRow(1).values as unknown[]).slice(1).map(String);
    const col = (name: string) => header.indexOf(name) + 1;
    let sent = 0;
    let received = 0;
    other.eachRow((row, i) => {
      if (i === 1 || !row.getCell(col("Transaction ID")).value) return;
      sent += minorOf(row.getCell(col("Sent")).value);
      received += minorOf(row.getCell(col("Received")).value);
    });
    add("Other Entries sheet: Sent = lifetime Other Entries – Sent", model.lifetime.otherEntriesSentMinor ?? model.lifetime.otherSentMinor, sent);
    add("Other Entries sheet: Received = lifetime Other Entries – Received", model.lifetime.otherEntriesReceivedMinor ?? model.lifetime.otherReceivedMinor, received);
  }
  const inc = wb.getWorksheet("Income");
  if (inc) {
    let total = 0;
    inc.eachRow((row, i) => {
      if (i > 1 && row.getCell(9).value) total += minorOf(row.getCell(5).value);
    });
    add("Income sheet = lifetime income", model.lifetime.incomeMinor, total);
  }
  for (const m of model.months) {
    const sheet = wb.getWorksheet(monthSheetName(m.month));
    if (!sheet) continue;
    let total = 0;
    let formulaTotal: number | null = null;
    sheet.eachRow((row, i) => {
      if (i === 1) return;
      if (row.getCell(10).value) total += minorOf(row.getCell(7).value);
      else if (formulaTotal === null && row.getCell(1).value === "Total") formulaTotal = minorOf(row.getCell(7).value);
    });
    add(`${monthSheetName(m.month)}: itemised expenses = approved expenditure`, m.totals.expensesMinor, total);
    add(`${monthSheetName(m.month)}: totals row = approved expenditure`, m.totals.expensesMinor, formulaTotal ?? "missing");
  }
  const ov = wb.getWorksheet("Overview");
  if (ov) {
    const found: Record<string, { income: number; expenses: number }> = {};
    ov.eachRow((row) => {
      const label = row.getCell(1).value;
      const m = model.months.find((x) => monthSheetName(x.month) === label);
      if (m && typeof value(row.getCell(3).value) === "number") found[m.month] = { income: minorOf(row.getCell(3).value), expenses: minorOf(row.getCell(4).value) };
    });
    for (const m of model.months) {
      add(`Overview ${monthSheetName(m.month)}: income`, m.totals.incomeMinor, found[m.month]?.income ?? "missing");
      add(`Overview ${monthSheetName(m.month)}: expenditure`, m.totals.expensesMinor, found[m.month]?.expenses ?? "missing");
    }
  }
  return checks;
}
