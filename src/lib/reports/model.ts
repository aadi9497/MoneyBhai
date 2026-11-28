/**
 * Report model shared by the Excel workbook and the PDF BI report. Built only
 * from APPROVED months (the master ledger), with validation checks proving that
 * every reported total reconciles to the ledger. Pure; no I/O.
 */
import { categoryMatrix, monthFigures, sumTotals, totalsFromEntries, trend, type CategoryMatrix, type MonthFigures, type TrendPoint } from "@/lib/finance/analytics";
import { categoryName } from "@/lib/finance/categories";
import { masterLedger, profileObligations, type TxnView } from "@/lib/finance/reconcile";
import type { Obligation } from "@/lib/finance/shared";
import type { LedgerEntry, MonthTotals, ProfileState } from "@/lib/finance/types";
import { TYPE_LABELS } from "@/lib/format";

export interface ReportRow extends LedgerEntry {
  accountName: string;
  categoryName: string;
  typeLabel: string;
  version: number;
  provenance: string;
}

export interface ValidationCheck {
  check: string;
  expectedMinor: number;
  actualMinor: number;
  ok: boolean;
  unit: "money" | "count";
}

export interface ReportModel {
  profileName: string;
  currency: string;
  generatedAt: string;
  months: MonthFigures[];
  lifetime: MonthTotals;
  years: { year: string; totals: MonthTotals }[];
  trend: TrendPoint[];
  matrix: CategoryMatrix;
  ledger: ReportRow[];
  income: ReportRow[];
  otherEntries: ReportRow[];
  expensesByMonth: { month: string; rows: ReportRow[]; totalMinor: number }[];
  obligations: Obligation[];
  receivablesMinor: number;
  payablesMinor: number;
  draftMonths: string[];
  validation: ValidationCheck[];
  assumptions: [string, string][];
}

const check = (name: string, expectedMinor: number, actualMinor: number, unit: ValidationCheck["unit"] = "money"): ValidationCheck => ({ check: name, expectedMinor, actualMinor, ok: expectedMinor === actualMinor, unit });

export function buildReportModel(state: ProfileState, views: readonly TxnView[], generatedAt: Date = new Date()): ReportModel {
  const currency = state.profile.baseCurrency;
  const months = monthFigures(state, views, { includeDrafts: false });
  const draftMonths = monthFigures(state, views, { includeDrafts: true }).filter((m) => m.basis === "draft").map((m) => m.month);
  const lifetime = sumTotals(months.map((m) => m.totals), currency);
  const versions = new Map(months.map((m) => [m.month, m.version ?? 0]));
  const txns = new Map(state.transactions.map((t) => [t.id, t]));
  const ledger: ReportRow[] = masterLedger(state).map((e) => {
    const t = txns.get(e.txnId);
    return {
      ...e,
      accountName: state.accounts.find((a) => a.id === e.accountId)?.alias ?? e.accountId,
      categoryName: e.categoryId ? categoryName(state.categories, e.categoryId) : "",
      typeLabel: TYPE_LABELS[e.type],
      version: versions.get(e.month) ?? 0,
      provenance: t ? (t.origin === "manual" ? "Manual entry" : `${t.fileName ?? "file"}, row ${t.rowRef ?? "?"} (${t.origin.toUpperCase()}, ${t.fileFingerprint?.slice(0, 12) ?? ""})`) : "",
    };
  });
  const income = ledger.filter((e) => e.incomeMinor !== 0);
  const otherEntries = ledger.filter((e) => e.expenseMinor === 0 && e.incomeMinor === 0);
  const expensesByMonth = months.map((m) => {
    const rows = ledger.filter((e) => e.month === m.month && e.expenseMinor !== 0);
    return { month: m.month, rows, totalMinor: rows.reduce((a, e) => a + e.expenseMinor, 0) };
  });
  const matrix = categoryMatrix(months, state.categories);
  const owed = profileObligations(state);
  const fromLedger = totalsFromEntries(ledger, currency);

  const validation: ValidationCheck[] = [];
  for (const m of months) {
    const t = totalsFromEntries(m.entries, currency);
    validation.push(check(`${m.month} expenses: ledger = approved snapshot v${m.version}`, m.totals.expensesMinor, t.expensesMinor));
    validation.push(check(`${m.month} income: ledger = approved snapshot v${m.version}`, m.totals.incomeMinor, t.incomeMinor));
    validation.push(check(`${m.month} investments: ledger = approved snapshot v${m.version}`, m.totals.investmentsMinor, t.investmentsMinor));
  }
  validation.push(check("Lifetime income: Summary = Master Data", lifetime.incomeMinor, fromLedger.incomeMinor));
  validation.push(check("Lifetime expenses: Summary = Master Data", lifetime.expensesMinor, fromLedger.expensesMinor));
  validation.push(check("Lifetime net savings: Summary = Master Data", lifetime.netSavingsMinor, fromLedger.netSavingsMinor));
  validation.push(check("Lifetime investments: Summary = Master Data", lifetime.investmentsMinor, fromLedger.investmentsMinor));
  validation.push(check("Income sheet total = lifetime income", lifetime.incomeMinor, income.reduce((a, e) => a + e.incomeMinor, 0)));
  validation.push(check("Monthly expense sheets total = lifetime expenses", lifetime.expensesMinor, expensesByMonth.reduce((a, m) => a + m.totalMinor, 0)));
  validation.push(check("Category matrix total = lifetime expenses", lifetime.expensesMinor, matrix.grandTotalMinor));
  validation.push(check("Master Data rows = approved transactions", months.reduce((a, m) => a + m.entries.length, 0), ledger.length, "count"));

  const assumptions: [string, string][] = [
    ["Source", "Approved months only (latest approved version). Draft months are excluded from this report."],
    ["Draft months not included", draftMonths.length ? draftMonths.join(", ") : "None"],
    ["Revisions in progress", months.filter((m) => m.status === "reopened").map((m) => `${m.month} (approved v${m.version} reported until the revision is approved)`).join(", ") || "None"],
    ["Base currency", `${currency}. Foreign-currency amounts use the settlement amount you confirmed; no exchange rates are estimated.`],
    ["Money arithmetic", "Exact integer minor units; totals are validated against the ledger (see Validation)."],
    ["Savings", "Net savings = income − expenses. Savings rate = net savings ÷ income (blank without income)."],
    ["Expenses", "Your personal share only. Refunds reduce their original category; shared expenses count only your share."],
    ["Excluded from spending", "Card repayments, transfers between your own accounts, investments, money sent/received and reimbursements."],
    ["Investments", "Tracked separately from expenses and savings."],
    ["Cash policy", state.profile.cashPolicy === "withdrawal_expense" ? "Cash withdrawals count as Miscellaneous spending." : "Cash withdrawals move to a cash wallet; cash purchases count as spending."],
    ["Shared housing", state.profile.sharedHousing ? "Rent and utilities count at the personal share you confirmed each month." : "Not applicable."],
    ["Bills & Obligations", "No recurring bill records exist yet (the bill checklist arrives in Phase 3). Outstanding receivables and payables are listed in Outstanding Money."],
    ["Privacy", "Generated on this device from local records. No data was uploaded."],
    ...state.rules.map((r) => [`Rule: ${r.name}`, `${r.active ? "Active" : "Inactive"} · v${r.version} · from ${r.effectiveFrom} · ${r.reason}`] as [string, string]),
  ];

  return {
    profileName: state.profile.name,
    currency,
    generatedAt: generatedAt.toISOString(),
    months,
    lifetime,
    years: [...new Set(months.map((m) => m.month.slice(0, 4)))].sort().map((year) => ({ year, totals: sumTotals(months.filter((m) => m.month.startsWith(year)).map((m) => m.totals), currency) })),
    trend: trend(months),
    matrix,
    ledger,
    income,
    otherEntries,
    expensesByMonth,
    obligations: owed.list,
    receivablesMinor: owed.receivablesMinor,
    payablesMinor: owed.payablesMinor,
    draftMonths,
    validation,
    assumptions,
  };
}
