/**
 * Financial dashboards and historical analysis (Phase 2).
 *
 * Every figure is derived from ledger entries: the approved snapshot for
 * closed months (the master ledger) and, only when explicitly requested, the
 * draft ledger of open months — always labelled with its basis. Integer minor
 * units throughout; pure functions, no I/O.
 */
import { money, percentageOf } from "@/lib/money";
import { buildMonthView, ledgerEntry, type MonthStatus, type TxnView } from "./reconcile";
import type { Category, LedgerEntry, MonthKey, MonthTotals, ProfileState } from "./types";

export type Basis = "approved" | "draft";

export interface LedgerRow extends LedgerEntry {
  basis: Basis;
}

export interface MonthFigures {
  month: MonthKey;
  status: MonthStatus;
  basis: Basis;
  version: number | null;
  totals: MonthTotals;
  entries: LedgerRow[];
}

/** Totals computed directly from ledger entries (same rules as the month snapshot). */
export function totalsFromEntries(entries: readonly LedgerEntry[], currency: string): MonthTotals {
  const byCategory: Record<string, number> = {};
  let income = 0;
  let expenses = 0;
  let investments = 0;
  let received = 0;
  let sent = 0;
  let rewards = 0;
  let reportedSent = 0;
  let reportedReceived = 0;
  for (const e of entries) {
    if (e.expenseMinor !== 0 && e.categoryId) byCategory[e.categoryId] = (byCategory[e.categoryId] ?? 0) + e.expenseMinor;
    expenses += e.expenseMinor;
    income += e.incomeMinor;
    investments += e.investmentMinor;
    received += e.otherReceivedMinor;
    sent += e.otherSentMinor;
    rewards += e.rewardsMinor;
    reportedSent += e.reportedSentMinor ?? 0;
    reportedReceived += e.reportedReceivedMinor ?? 0;
  }
  return finishTotals({ currency, incomeMinor: income, expensesMinor: expenses, expensesByCategory: byCategory, investmentsMinor: investments, otherReceivedMinor: received, otherSentMinor: sent, rewardsMinor: rewards, transactionCount: entries.length, reportedSentMinor: reportedSent, reportedReceivedMinor: reportedReceived });
}

function finishTotals(t: Omit<MonthTotals, "netSavingsMinor" | "savingsRatePercent" | "otherEntriesSentMinor" | "otherEntriesReceivedMinor">): MonthTotals {
  const net = t.incomeMinor - t.expensesMinor;
  const rate = percentageOf(money(net, t.currency), money(t.incomeMinor, t.currency));
  // Other Entries = money sent/received dispositions + informational reports of transactions counted elsewhere. Never part of net savings.
  return {
    ...t,
    netSavingsMinor: net,
    savingsRatePercent: rate === null ? null : Math.round(rate * 100) / 100,
    otherEntriesSentMinor: t.otherSentMinor + (t.reportedSentMinor ?? 0),
    otherEntriesReceivedMinor: t.otherReceivedMinor + (t.reportedReceivedMinor ?? 0),
  };
}

export function sumTotals(list: readonly MonthTotals[], currency: string): MonthTotals {
  const byCategory: Record<string, number> = {};
  const acc = { incomeMinor: 0, expensesMinor: 0, investmentsMinor: 0, otherReceivedMinor: 0, otherSentMinor: 0, rewardsMinor: 0, transactionCount: 0, reportedSentMinor: 0, reportedReceivedMinor: 0 };
  for (const t of list) {
    if (t.currency !== currency) throw new Error(`Cannot combine ${t.currency} totals with ${currency}.`);
    for (const key of Object.keys(acc) as (keyof typeof acc)[]) acc[key] += t[key] ?? 0;
    for (const [id, v] of Object.entries(t.expensesByCategory)) if (v !== 0) byCategory[id] = (byCategory[id] ?? 0) + v;
  }
  return finishTotals({ currency, ...acc, expensesByCategory: byCategory });
}

/**
 * Per-month figures, oldest first. Approved months come from their latest
 * approved snapshot; open months are included as drafts only on request.
 */
export function monthFigures(state: ProfileState, views: readonly TxnView[], options: { includeDrafts: boolean }): MonthFigures[] {
  const months = new Set<MonthKey>(Object.keys(state.closures));
  for (const v of views) months.add(v.month);
  const out: MonthFigures[] = [];
  for (const month of [...months].sort()) {
    const closure = state.closures[month];
    if (closure && closure.versions.length > 0) {
      // Approved months — including those with a draft revision in progress — report their latest approved version.
      const latest = closure.versions.at(-1)!;
      out.push({ month, status: closure.state, basis: "approved", version: latest.version, totals: latest.totals, entries: latest.entries.map((e) => ({ ...e, basis: "approved" })) });
    } else if (options.includeDrafts) {
      const view = buildMonthView(state, month, views);
      if (view.transactions.length === 0) continue;
      out.push({ month, status: view.status, basis: "draft", version: null, totals: view.draftTotals, entries: view.transactions.map((t) => ({ ...ledgerEntry(t), basis: "draft" })) });
    }
  }
  return out;
}

export type Scope = { kind: "month"; month: MonthKey } | { kind: "year"; year: string } | { kind: "lifetime" };

export interface PeriodSummary {
  months: MonthFigures[];
  totals: MonthTotals;
  approvedMonths: number;
  draftMonths: number;
  basis: Basis | "mixed" | "none";
}

export function inScope(month: MonthKey, scope: Scope): boolean {
  return scope.kind === "lifetime" || (scope.kind === "year" ? month.startsWith(`${scope.year}-`) : month === scope.month);
}

export function summarise(figures: readonly MonthFigures[], scope: Scope, currency: string): PeriodSummary {
  const months = figures.filter((f) => inScope(f.month, scope));
  const approvedMonths = months.filter((m) => m.basis === "approved").length;
  const draftMonths = months.length - approvedMonths;
  return {
    months,
    totals: sumTotals(months.map((m) => m.totals), currency),
    approvedMonths,
    draftMonths,
    basis: months.length === 0 ? "none" : draftMonths === 0 ? "approved" : approvedMonths === 0 ? "draft" : "mixed",
  };
}

export const yearsOf = (figures: readonly MonthFigures[]) => [...new Set(figures.map((f) => f.month.slice(0, 4)))].sort().reverse();

export interface TrendPoint {
  month: MonthKey;
  basis: Basis;
  incomeMinor: number;
  expensesMinor: number;
  netSavingsMinor: number;
  cumulativeSavingsMinor: number;
  investmentsMinor: number;
  cumulativeInvestmentsMinor: number;
  savingsRatePercent: number | null;
}

export function trend(months: readonly MonthFigures[]): TrendPoint[] {
  let savings = 0;
  let invested = 0;
  return months.map((m) => {
    savings += m.totals.netSavingsMinor;
    invested += m.totals.investmentsMinor;
    return {
      month: m.month,
      basis: m.basis,
      incomeMinor: m.totals.incomeMinor,
      expensesMinor: m.totals.expensesMinor,
      netSavingsMinor: m.totals.netSavingsMinor,
      cumulativeSavingsMinor: savings,
      investmentsMinor: m.totals.investmentsMinor,
      cumulativeInvestmentsMinor: invested,
      savingsRatePercent: m.totals.savingsRatePercent,
    };
  });
}

export interface CategoryMatrix {
  months: MonthKey[];
  bases: Basis[];
  rows: { categoryId: string; name: string; cells: number[]; totalMinor: number }[];
  monthTotals: number[];
  grandTotalMinor: number;
}

/** Historical month × category spending matrix. Rows sorted by total spending. */
export function categoryMatrix(months: readonly MonthFigures[], categories: readonly Category[]): CategoryMatrix {
  const ids = new Set<string>();
  for (const m of months) for (const [id, v] of Object.entries(m.totals.expensesByCategory)) if (v !== 0) ids.add(id);
  const rows = [...ids].map((categoryId) => {
    const cells = months.map((m) => m.totals.expensesByCategory[categoryId] ?? 0);
    return { categoryId, name: categories.find((c) => c.id === categoryId)?.name ?? categoryId, cells, totalMinor: cells.reduce((a, b) => a + b, 0) };
  });
  rows.sort((a, b) => b.totalMinor - a.totalMinor || a.name.localeCompare(b.name));
  return {
    months: months.map((m) => m.month),
    bases: months.map((m) => m.basis),
    rows,
    monthTotals: months.map((m) => m.totals.expensesMinor),
    grandTotalMinor: months.reduce((a, m) => a + m.totals.expensesMinor, 0),
  };
}

export interface MonthComparison {
  current: MonthFigures;
  previous: MonthFigures | null;
  deltas: { incomeMinor: number; expensesMinor: number; netSavingsMinor: number; investmentsMinor: number } | null;
  categories: { categoryId: string; currentMinor: number; previousMinor: number; deltaMinor: number }[];
}

/** Month-on-month comparison against the immediately preceding available month. */
export function compareWithPrevious(months: readonly MonthFigures[], month: MonthKey): MonthComparison | null {
  const index = months.findIndex((m) => m.month === month);
  if (index < 0) return null;
  const current = months[index];
  const previous = index > 0 ? months[index - 1] : null;
  const ids = new Set([...Object.keys(current.totals.expensesByCategory), ...Object.keys(previous?.totals.expensesByCategory ?? {})]);
  const categories = [...ids]
    .map((categoryId) => {
      const currentMinor = current.totals.expensesByCategory[categoryId] ?? 0;
      const previousMinor = previous?.totals.expensesByCategory[categoryId] ?? 0;
      return { categoryId, currentMinor, previousMinor, deltaMinor: currentMinor - previousMinor };
    })
    .filter((c) => c.currentMinor !== 0 || c.previousMinor !== 0)
    .sort((a, b) => Math.abs(b.deltaMinor) - Math.abs(a.deltaMinor));
  const c = current.totals;
  const p = previous?.totals;
  return {
    current,
    previous,
    deltas: p
      ? { incomeMinor: c.incomeMinor - p.incomeMinor, expensesMinor: c.expensesMinor - p.expensesMinor, netSavingsMinor: c.netSavingsMinor - p.netSavingsMinor, investmentsMinor: c.investmentsMinor - p.investmentsMinor }
      : null,
    categories,
  };
}

export type DrillFilter = { month?: MonthKey; categoryId?: string; measure?: "expense" | "income" | "investment" };

/** Ledger entries behind a figure (drill-through). */
export function drillEntries(months: readonly MonthFigures[], filter: DrillFilter): LedgerRow[] {
  return months
    .filter((m) => !filter.month || m.month === filter.month)
    .flatMap((m) => m.entries)
    .filter((e) => {
      if (filter.categoryId) return e.expenseMinor !== 0 && e.categoryId === filter.categoryId;
      if (filter.measure === "income") return e.incomeMinor !== 0;
      if (filter.measure === "investment") return e.investmentMinor !== 0;
      if (filter.measure === "expense") return e.expenseMinor !== 0;
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.txnId.localeCompare(b.txnId));
}
