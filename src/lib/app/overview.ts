/**
 * Overview model: every KPI, chart series, matrix and deterministic insight
 * shown on the Overview and in the PDF report, computed once from the
 * authoritative APPROVED ledger (buildOfficialModel) with the user's filters.
 * Pure, integer minor units; no React. The UI only renders it.
 */
import { sumTotals, totalsFromEntries } from "@/lib/finance/analytics";
import type { MonthTotals } from "@/lib/finance/types";
import { fmt, fmtMonth } from "@/lib/format";
import { buildOfficialModel, type OfficialEntry, type Workspace } from "@/lib/reconciliation";

export interface OverviewFilter {
  period: "lifetime" | "year" | "month" | "range";
  year?: string;
  month?: string;
  from?: string;
  to?: string;
  accountId?: string;
  categoryId?: string;
}

export interface OverviewModel {
  currency: string;
  periodLabel: string;
  approvedMonths: string[];
  /** Months with a draft session (never counted here). */
  draftMonths: string[];
  revisionMonths: string[];
  months: { month: string; version: number; totals: MonthTotals; cumulativeSavingsMinor: number }[];
  totals: MonthTotals;
  transfersMinor: number;
  categories: { id: string; name: string; totalMinor: number }[];
  matrix: { months: string[]; rows: { id: string; name: string; cells: number[]; totalMinor: number }[] };
  comparison: { from: string; to: string; rows: { id: string; name: string; fromMinor: number; toMinor: number; changeMinor: number }[] } | null;
  insights: { title: string; text: string }[];
  validationOk: boolean;
  validationCount: number;
  entries: OfficialEntry[];
}

const TRANSFER_TYPES = new Set(["internal_transfer", "international_self_transfer"]);

export function overviewModel(ws: Workspace, f: OverviewFilter, now: Date = new Date()): OverviewModel {
  const official = buildOfficialModel(ws, now);
  const cur = official.currency;
  const inPeriod = (m: string) =>
    f.period === "month" ? m === f.month : f.period === "year" ? m.startsWith(`${f.year}-`) : f.period === "range" ? (!f.from || m >= f.from) && (!f.to || m <= f.to) : true;
  const scoped = official.months.filter((m) => inPeriod(m.month));
  const keep = (e: OfficialEntry) => (!f.accountId || e.accountId === f.accountId) && (!f.categoryId || e.categoryId === f.categoryId || e.reportsUnderId === f.categoryId);
  const filtered = !!(f.accountId || f.categoryId);
  let cumulative = 0;
  const months = scoped.map((m) => {
    const totals = filtered ? totalsFromEntries(m.entries.filter(keep), cur) : m.totals;
    cumulative += totals.netSavingsMinor;
    return { month: m.month, version: m.version, totals, cumulativeSavingsMinor: cumulative };
  });
  const entries = scoped.flatMap((m) => m.entries.filter(keep));
  const totals = sumTotals(months.map((m) => m.totals), cur);

  // Every active top-level category (0 when unused), plus any category the approved entries report under.
  const names = new Map(ws.engine.categories.map((c) => [c.id, c.name]));
  const ids = [...new Set([...ws.engine.categories.filter((c) => !c.archived && !ws.categoryMeta[c.id]?.parentId && !ws.categoryMeta[c.id]?.mergedInto).map((c) => c.id), ...entries.filter((e) => e.expenseMinor !== 0 && e.reportsUnderId).map((e) => e.reportsUnderId!)])].filter((id) => !f.categoryId || id === f.categoryId || entries.some((e) => e.reportsUnderId === id && e.expenseMinor !== 0));
  const byCat = (list: OfficialEntry[], id: string) => list.reduce((a, e) => a + (e.reportsUnderId === id ? e.expenseMinor : 0), 0);
  const categories = ids.map((id) => ({ id, name: names.get(id) ?? id, totalMinor: byCat(entries, id) })).sort((a, b) => b.totalMinor - a.totalMinor || a.name.localeCompare(b.name));
  const monthEntries = (month: string) => entries.filter((e) => e.month === month);
  const matrix = {
    months: months.map((m) => m.month),
    rows: categories.map((c) => {
      const cells = months.map((m) => byCat(monthEntries(m.month), c.id));
      return { id: c.id, name: c.name, cells, totalMinor: cells.reduce((a, b) => a + b, 0) };
    }),
  };
  const last = months.at(-1);
  const prev = months.at(-2);
  const comparison = last && prev ? { from: prev.month, to: last.month, rows: categories.map((c) => { const a = byCat(monthEntries(prev.month), c.id); const b = byCat(monthEntries(last.month), c.id); return { id: c.id, name: c.name, fromMinor: a, toMinor: b, changeMinor: b - a }; }) } : null;
  const transfersMinor = entries.filter((e) => TRANSFER_TYPES.has(e.type) && e.baseAmountMinor < 0).reduce((a, e) => a - e.baseAmountMinor, 0);

  // Deterministic insights (calculated, no AI).
  const insights: { title: string; text: string }[] = [];
  if (months.length) {
    insights.push({ title: "Savings", text: totals.savingsRatePercent === null ? `You spent ${fmt(totals.expensesMinor, cur)} with no income recorded in this period.` : `You kept ${fmt(totals.netSavingsMinor, cur)} — ${totals.savingsRatePercent.toFixed(2)}% of your income.` });
    const top = categories.find((c) => c.totalMinor > 0);
    if (top) insights.push({ title: "Largest category", text: `${top.name} was your largest category: ${fmt(top.totalMinor, cur)}.` });
    const change = comparison?.rows.filter((r) => r.changeMinor !== 0).sort((a, b) => Math.abs(b.changeMinor) - Math.abs(a.changeMinor))[0];
    if (change && comparison) insights.push({ title: "Biggest change", text: `${change.name} ${change.changeMinor > 0 ? "rose" : "fell"} by ${fmt(Math.abs(change.changeMinor), cur)} from ${fmtMonth(comparison.from)} to ${fmtMonth(comparison.to)}.` });
    if (totals.investmentsMinor > 0) insights.push({ title: "Investing", text: `You put ${fmt(totals.investmentsMinor, cur)} into investments (tracked separately from spending).` });
  }
  const approved = official.months.map((m) => m.month);
  const label = f.period === "month" && f.month ? fmtMonth(f.month) : f.period === "year" && f.year ? f.year : f.period === "range" ? `${f.from ? fmtMonth(f.from, "short") : "start"} – ${f.to ? fmtMonth(f.to, "short") : "latest"}` : "All approved months";
  return {
    currency: cur,
    periodLabel: `${label}${f.accountId ? ` · ${ws.engine.accounts.find((a) => a.id === f.accountId)?.alias ?? f.accountId}` : ""}${f.categoryId ? ` · ${names.get(f.categoryId) ?? f.categoryId}` : ""}`,
    approvedMonths: approved,
    draftMonths: Object.keys(ws.months).filter((m) => !ws.engine.closures[m]).sort(),
    revisionMonths: official.months.filter((m) => m.revisionInProgress).map((m) => m.month),
    months,
    totals,
    transfersMinor,
    categories,
    matrix,
    comparison,
    insights,
    validationOk: official.validation.every((v) => v.ok),
    validationCount: official.validation.length,
    entries,
  };
}
