"use client";

import { ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { MonthBars } from "@/components/finance/charts";
import { Amount, EmptyWorkspace, LoadingState, Stat } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/field";
import {
  categoryMatrix,
  compareWithPrevious,
  drillEntries,
  inScope,
  monthFigures,
  summarise,
  totalsFromEntries,
  trend,
  yearsOf,
  type DrillFilter,
  type MonthFigures,
  type PeriodSummary,
  type Scope,
} from "@/lib/finance/analytics";
import { categoryName } from "@/lib/finance/categories";
import { profileObligations } from "@/lib/finance/reconcile";
import { fmt, fmtDate, fmtMonth, TYPE_LABELS } from "@/lib/format";
import { cn } from "@/lib/utils";

type Period = "month" | "year" | "lifetime";
interface Drill {
  title: string;
  months: MonthFigures[];
  filter: DrillFilter;
}

const INCOME = "var(--color-brand-600)";
/** Clickable KPI tiles: stretch the card to the row height. */
const TILE = "block h-full text-left [&>*]:h-full";
const EXPENSE = "var(--color-expense)";

function basisText(s: PeriodSummary): string {
  if (s.basis === "approved") return `Approved · ${s.approvedMonths} month${s.approvedMonths === 1 ? "" : "s"}`;
  if (s.basis === "draft") return "Draft — not yet approved";
  if (s.basis === "mixed") return `Includes ${s.draftMonths} draft month${s.draftMonths === 1 ? "" : "s"}`;
  return "No data";
}

export function DashboardScreen() {
  const { ready, state, views } = useFinance();
  const [period, setPeriod] = useState<Period>("lifetime");
  const [monthSel, setMonthSel] = useState<string | null>(null);
  const [yearSel, setYearSel] = useState<string | null>(null);
  const [draftChoice, setDraftChoice] = useState<boolean | null>(null);
  const [account, setAccount] = useState("");
  const [drill, setDrill] = useState<Drill | null>(null);

  const currency = state.profile.baseCurrency;
  const hasApproved = Object.values(state.closures).some((c) => c.state === "approved");
  const includeDrafts = draftChoice ?? !hasApproved;

  const figures = useMemo(() => {
    const all = monthFigures(state, views, { includeDrafts });
    if (!account) return all;
    // Account filter: recompute each month's totals from its (filtered) ledger entries.
    return all.map((f) => {
      const entries = f.entries.filter((e) => e.accountId === account);
      return { ...f, entries, totals: totalsFromEntries(entries, currency) };
    });
  }, [state, views, includeDrafts, account, currency]);

  if (!ready) return <LoadingState />;
  if (views.length === 0 && !hasApproved) {
    return (
      <>
        <PageHeader title="Dashboards" description="Monthly, yearly and lifetime views of your finances." />
        <EmptyWorkspace />
      </>
    );
  }

  const monthsList = figures.map((f) => f.month);
  const years = yearsOf(figures);
  const month = monthSel && monthsList.includes(monthSel) ? monthSel : (monthsList.at(-1) ?? null);
  const year = yearSel && years.includes(yearSel) ? yearSel : (years[0] ?? null);
  const scope: Scope = period === "month" && month ? { kind: "month", month } : period === "year" && year ? { kind: "year", year } : { kind: "lifetime" };
  const summary = summarise(figures, scope, currency);
  const t = summary.totals;
  // Charts: the selected year / lifetime, or the six months up to the selected month.
  const chartMonths = scope.kind === "month" ? figures.filter((f) => f.month <= scope.month).slice(-6) : summary.months;
  const points = trend(chartMonths);
  const matrix = categoryMatrix(chartMonths, state.categories);
  const cmpMonth = scope.kind === "month" ? scope.month : summary.months.at(-1)?.month;
  const comparison = cmpMonth ? compareWithPrevious(figures, cmpMonth) : null;
  const owed = profileObligations(state);
  const categories = Object.entries(t.expensesByCategory)
    .filter(([, v]) => v !== 0)
    .sort((a, b) => b[1] - a[1]);
  const maxCat = Math.max(1, ...categories.map(([, v]) => Math.abs(v)));
  const basis = basisText(summary);
  const scopeLabel = scope.kind === "month" ? fmtMonth(scope.month) : scope.kind === "year" ? scope.year : "Lifetime";
  const open = (title: string, filter: DrillFilter, months: MonthFigures[] = summary.months) => setDrill({ title, filter, months });

  return (
    <>
      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-2">
            <span>{state.profile.name}</span>
            <Badge tone={summary.basis === "approved" ? "brand" : "caution"} data-testid="dashboard-basis">
              {basis}
            </Badge>
          </span>
        }
        title={`Dashboards · ${scopeLabel}`}
        description="Every figure is calculated from your ledger: approved months from their approved snapshot, draft months only when you include them."
      />

      <section aria-label="Dashboard filters" className="mb-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="flex gap-1 rounded-lg bg-surface-muted p-1 text-sm" role="tablist" aria-label="Period">
          {(["month", "year", "lifetime"] as const).map((p) => (
            <button key={p} role="tab" aria-selected={period === p} onClick={() => setPeriod(p)} className={cn("flex-1 rounded-md px-3 py-1.5 font-medium capitalize sm:flex-none", period === p ? "bg-surface shadow-sm" : "text-ink-muted")}>
              {p === "month" ? "Monthly" : p === "year" ? "Yearly" : "Lifetime"}
            </button>
          ))}
        </div>
        {period === "month" && (
          <Select aria-label="Month" value={month ?? ""} onChange={(e) => setMonthSel(e.target.value)} className="sm:w-44">
            {[...monthsList].reverse().map((m) => (
              <option key={m} value={m}>
                {fmtMonth(m)} {figures.find((f) => f.month === m)?.basis === "draft" ? "(draft)" : ""}
              </option>
            ))}
          </Select>
        )}
        {period === "year" && (
          <Select aria-label="Year" value={year ?? ""} onChange={(e) => setYearSel(e.target.value)} className="sm:w-32">
            {years.map((y) => (
              <option key={y}>{y}</option>
            ))}
          </Select>
        )}
        <Select aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value)} className="sm:w-52">
          <option value="">All accounts</option>
          {state.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.alias}
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--color-brand-700)]" checked={includeDrafts} onChange={(e) => setDraftChoice(e.target.checked)} />
          Include draft months
        </label>
      </section>

      {figures.length === 0 ? (
        <Card className="p-6 text-sm text-ink-muted">
          No approved months yet. Approve a month in the Review Centre, or tick <strong>Include draft months</strong> to see draft figures.
        </Card>
      ) : (
        <>
          <section aria-label="Key figures" className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-7">
            <button className={TILE} onClick={() => open(`Income · ${scopeLabel}`, { measure: "income" })}>
              <Stat label="Income" value={<Amount minor={t.incomeMinor} currency={currency} />} sub={basis} testId="dash-income" />
            </button>
            <button className={TILE} onClick={() => open(`Expenses · ${scopeLabel}`, { measure: "expense" })}>
              <Stat label="Expenses" value={<Amount minor={t.expensesMinor} currency={currency} />} sub={basis} testId="dash-expenses" />
            </button>
            <Stat label="Net savings" value={<Amount minor={t.netSavingsMinor} currency={currency} />} sub={basis} testId="dash-savings" />
            <Stat label="Savings rate" value={t.savingsRatePercent === null ? "—" : `${t.savingsRatePercent.toFixed(2)}%`} sub={t.savingsRatePercent === null ? "No income in period" : basis} testId="dash-rate" />
            <button className={TILE} onClick={() => open(`Investments · ${scopeLabel}`, { measure: "investment" })}>
              <Stat label="Investments" value={<Amount minor={t.investmentsMinor} currency={currency} />} sub="Tracked separately" testId="dash-investments" />
            </button>
            <Link href="/money-owed" className={TILE}>
              <Stat label="Owed to you" value={<Amount minor={owed.receivablesMinor} currency={currency} />} sub="Outstanding today" testId="dash-receivables" />
            </Link>
            <Link href="/money-owed" className={TILE}>
              <Stat label="You owe" value={<Amount minor={owed.payablesMinor} currency={currency} />} sub="Outstanding today" testId="dash-payables" />
            </Link>
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Income vs expenses</CardTitle>
                <span className="text-xs text-ink-muted">Select a bar for its transactions</span>
              </CardHeader>
              <CardContent>
                <MonthBars
                  label="Income and expenses by month"
                  months={points.map((p) => p.month)}
                  bases={points.map((p) => p.basis)}
                  currency={currency}
                  series={[
                    { key: "income", label: "Income", color: INCOME, values: points.map((p) => p.incomeMinor) },
                    { key: "expense", label: "Expenses", color: EXPENSE, values: points.map((p) => p.expensesMinor) },
                  ]}
                  onSelect={(m, key) => open(`${key === "income" ? "Income" : "Expenses"} · ${fmtMonth(m)}`, { month: m, measure: key === "income" ? "income" : "expense" }, figures)}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Savings trend</CardTitle>
                <span className="text-xs text-ink-muted">Monthly and cumulative</span>
              </CardHeader>
              <CardContent>
                <MonthBars
                  label="Monthly net savings with cumulative savings line"
                  months={points.map((p) => p.month)}
                  bases={points.map((p) => p.basis)}
                  currency={currency}
                  series={[{ key: "net", label: "Net savings", color: "var(--color-brand-300)", values: points.map((p) => p.netSavingsMinor) }]}
                  line={{ label: "Cumulative savings", color: "var(--color-charcoal-800)", values: points.map((p) => p.cumulativeSavingsMinor) }}
                />
                {points.length > 0 && (
                  <p className="mt-2 text-sm text-ink-muted">
                    Cumulative savings: <Amount minor={points.at(-1)!.cumulativeSavingsMinor} currency={currency} className="font-medium text-ink" /> · cumulative investments:{" "}
                    <Amount minor={points.at(-1)!.cumulativeInvestmentsMinor} currency={currency} className="font-medium text-ink" />
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Spending by category</CardTitle>
                <span className="text-xs text-ink-muted">{basis}</span>
              </CardHeader>
              <CardContent>
                {categories.length === 0 ? (
                  <p className="text-sm text-ink-muted">No categorised spending in this period.</p>
                ) : (
                  <ul className="space-y-2.5" data-testid="category-breakdown">
                    {categories.map(([id, v]) => (
                      <li key={id}>
                        <button className="w-full text-left" onClick={() => open(`${categoryName(state.categories, id)} · ${scopeLabel}`, { categoryId: id })}>
                          <span className="flex items-baseline justify-between gap-2 text-sm">
                            <span>{categoryName(state.categories, id)}</span>
                            <span className="flex items-baseline gap-2">
                              <span className="text-xs text-ink-muted">{t.expensesMinor > 0 ? `${((v / t.expensesMinor) * 100).toFixed(1)}%` : ""}</span>
                              <Amount minor={v} currency={currency} />
                            </span>
                          </span>
                          <span className="mt-1 block h-2 rounded-full bg-surface-muted" aria-hidden>
                            <span className={cn("block h-2 rounded-full", v < 0 ? "bg-brand-300" : "bg-brand-600")} style={{ width: `${(Math.abs(v) / maxCat) * 100}%` }} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Month-on-month</CardTitle>
                <span className="text-xs text-ink-muted">
                  {comparison?.previous ? `${fmtMonth(comparison.current.month, "short")} vs ${fmtMonth(comparison.previous.month, "short")}` : "No earlier month to compare"}
                </span>
              </CardHeader>
              <CardContent>
                {comparison?.previous && comparison.deltas ? (
                  <>
                    <table className="w-full text-sm" data-testid="mom-table">
                      <thead className="text-left text-xs text-ink-muted">
                        <tr>
                          <th className="py-1 font-medium"></th>
                          <th className="py-1 text-right font-medium">{fmtMonth(comparison.current.month, "short")}</th>
                          <th className="py-1 text-right font-medium">{fmtMonth(comparison.previous.month, "short")}</th>
                          <th className="py-1 text-right font-medium">Change</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(
                          [
                            ["Income", "incomeMinor", true],
                            ["Expenses", "expensesMinor", false],
                            ["Net savings", "netSavingsMinor", true],
                            ["Investments", "investmentsMinor", true],
                          ] as const
                        ).map(([label, key, upIsGood]) => (
                          <tr key={key} className="border-t border-line">
                            <td className="py-1.5">{label}</td>
                            <td className="py-1.5 text-right"><Amount minor={comparison.current.totals[key]} currency={currency} /></td>
                            <td className="py-1.5 text-right text-ink-muted"><Amount minor={comparison.previous!.totals[key]} currency={currency} /></td>
                            <td className="py-1.5 text-right"><Delta minor={comparison.deltas![key]} currency={currency} upIsGood={upIsGood} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="mt-3 mb-1 text-xs font-medium text-ink-muted">Largest category changes</p>
                    <ul className="space-y-1 text-sm">
                      {comparison.categories.slice(0, 4).map((c) => (
                        <li key={c.categoryId} className="flex justify-between gap-2">
                          <span>{categoryName(state.categories, c.categoryId)}</span>
                          <Delta minor={c.deltaMinor} currency={currency} upIsGood={false} />
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="text-sm text-ink-muted">Month-on-month comparison needs at least two months.</p>
                )}
              </CardContent>
            </Card>
          </div>

          <Card className="mt-4">
            <CardHeader>
              <CardTitle>Month-by-category history</CardTitle>
              <span className="text-xs text-ink-muted">Select a cell for its transactions{matrix.bases.includes("draft") ? " · * draft month" : ""}</span>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm" data-testid="category-matrix">
                <thead className="text-xs text-ink-muted">
                  <tr>
                    <th className="sticky left-0 bg-surface py-1.5 pr-3 text-left font-medium">Category</th>
                    {matrix.months.map((m, i) => (
                      <th key={m} className="px-2 py-1.5 text-right font-medium whitespace-nowrap">
                        {fmtMonth(m, "short")}
                        {matrix.bases[i] === "draft" ? "*" : ""}
                      </th>
                    ))}
                    <th className="py-1.5 pl-2 text-right font-medium">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {matrix.rows.map((row) => {
                    const peak = Math.max(1, ...row.cells.map(Math.abs));
                    return (
                      <tr key={row.categoryId} className="border-t border-line">
                        <td className="sticky left-0 bg-surface py-1.5 pr-3">{row.name}</td>
                        {row.cells.map((v, i) => (
                          <td key={i} className="p-0.5 text-right">
                            <button
                              className={cn("figure w-full rounded px-1.5 py-1 text-right whitespace-nowrap hover:ring-1 hover:ring-brand-300", matrix.bases[i] === "draft" && "italic")}
                              style={{ background: v > 0 ? `color-mix(in srgb, var(--color-brand-500) ${Math.round((v / peak) * 28)}%, transparent)` : undefined }}
                              onClick={() => open(`${row.name} · ${fmtMonth(matrix.months[i])}`, { month: matrix.months[i], categoryId: row.categoryId }, figures)}
                            >
                              {v === 0 ? "—" : fmt(v, currency)}
                            </button>
                          </td>
                        ))}
                        <td className="py-1.5 pl-2 text-right font-medium"><Amount minor={row.totalMinor} currency={currency} /></td>
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 border-line font-semibold">
                    <td className="sticky left-0 bg-surface py-1.5 pr-3">Total</td>
                    {matrix.monthTotals.map((v, i) => (
                      <td key={i} className="px-2 py-1.5 text-right"><Amount minor={v} currency={currency} /></td>
                    ))}
                    <td className="py-1.5 pl-2 text-right"><Amount minor={matrix.grandTotalMinor} currency={currency} /></td>
                  </tr>
                </tbody>
              </table>
            </CardContent>
          </Card>
          <p className="mt-3 flex items-start gap-2 text-xs text-ink-muted">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Outstanding money is shown as of today. Official reports and Master Data include approved months only.
          </p>
        </>
      )}

      <DrillDialog drill={drill} onClose={() => setDrill(null)} scopeFilter={(m) => inScope(m, scope)} />
    </>
  );
}

function Delta({ minor, currency, upIsGood }: { minor: number; currency: string; upIsGood: boolean }) {
  if (minor === 0) return <span className="text-ink-muted">—</span>;
  const good = minor > 0 === upIsGood;
  const Icon = minor > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("inline-flex items-center gap-0.5 figure whitespace-nowrap", good ? "text-brand-700" : "text-caution-800")}>
      <Icon className="size-3.5" aria-hidden />
      {fmt(Math.abs(minor), currency)}
    </span>
  );
}

function DrillDialog({ drill, onClose, scopeFilter }: { drill: Drill | null; onClose: () => void; scopeFilter: (month: string) => boolean }) {
  const { state } = useFinance();
  if (!drill) return null;
  const months = drill.filter.month ? drill.months : drill.months.filter((m) => scopeFilter(m.month));
  const rows = drillEntries(months, drill.filter);
  const currency = state.profile.baseCurrency;
  const value = (e: (typeof rows)[number]) => (drill.filter.measure === "income" ? e.incomeMinor : drill.filter.measure === "investment" ? e.investmentMinor : e.expenseMinor);
  const total = rows.reduce((a, e) => a + value(e), 0);
  const allApproved = rows.every((e) => e.basis === "approved");
  const params = new URLSearchParams();
  if (drill.filter.month) params.set("month", drill.filter.month);
  if (drill.filter.categoryId) params.set("category", drill.filter.categoryId);
  return (
    <Dialog open onClose={onClose} title={drill.title} wide>
      <p className="mb-3 text-sm text-ink-muted" data-testid="drill-summary">
        {rows.length} transactions · total <Amount minor={total} currency={currency} className="font-semibold text-ink" />
      </p>
      <ul className="divide-y divide-line text-sm">
        {rows.map((e) => (
          <li key={e.txnId} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="truncate font-medium">{e.description}</p>
              <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                {fmtDate(e.date)} · {TYPE_LABELS[e.type]}
                {e.categoryId ? ` · ${categoryName(state.categories, e.categoryId)}` : ""}
                {e.basis === "draft" && <Badge tone="caution">Draft</Badge>}
              </p>
            </div>
            <Amount minor={value(e)} currency={currency} />
          </li>
        ))}
      </ul>
      {allApproved && rows.length > 0 && (
        <Link href={`/master-data${params.size ? `?${params}` : ""}`} className="mt-4 inline-flex text-sm font-medium text-brand-700 hover:text-brand-800">
          Open in Master Data →
        </Link>
      )}
    </Dialog>
  );
}
