"use client";

import { ArrowRight, ClipboardCheck, HandCoins, Plus, Receipt, Upload } from "lucide-react";
import Link from "next/link";
import { Amount, EmptyWorkspace, LoadingState, MonthStatusBadge, Stat, TypeBadge } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { categoryName } from "@/lib/finance/categories";
import { buildMonthView, profileObligations } from "@/lib/finance/reconcile";
import { fmtDate, fmtMonth } from "@/lib/format";

export function OverviewScreen() {
  const { ready, state, monthView, months, views } = useFinance();
  if (!ready) return <LoadingState />;
  if (!monthView) {
    return (
      <>
        <PageHeader title="Overview" description="Import statements to reconcile your first month." />
        <EmptyWorkspace />
      </>
    );
  }

  const currency = state.profile.baseCurrency;
  const totals = monthView.officialTotals ?? monthView.draftTotals;
  const approved = monthView.locked;
  const owed = profileObligations(state);
  const categories = Object.entries(totals.expensesByCategory)
    .filter(([, v]) => v !== 0)
    .sort((a, b) => b[1] - a[1]);
  const maxCategory = Math.max(...categories.map(([, v]) => Math.abs(v)), 1);
  const recent = [...monthView.transactions].sort((a, b) => b.txn.txnDate.localeCompare(a.txn.txnDate)).slice(0, 8);
  const figureLabel = approved ? "Approved" : "Draft — not yet approved";

  return (
    <>
      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-2">
            <span>{state.profile.name}</span>
            <MonthStatusBadge status={monthView.status} />
          </span>
        }
        title={fmtMonth(monthView.month)}
        description={approved ? "Approved figures from your master ledger." : "Draft figures — they become official when you approve the month."}
      />

      <section aria-label="Monthly totals" className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Income" value={<Amount minor={totals.incomeMinor} currency={currency} />} sub={figureLabel} testId="kpi-income" />
        <Stat label="Expenses" value={<Amount minor={totals.expensesMinor} currency={currency} />} sub={figureLabel} testId="kpi-expenses" />
        <Stat label="Net savings" value={<Amount minor={totals.netSavingsMinor} currency={currency} />} sub={figureLabel} testId="kpi-net-savings" />
        <Stat
          label="Savings rate"
          value={totals.savingsRatePercent === null ? "—" : `${totals.savingsRatePercent.toFixed(2)}%`}
          sub={totals.savingsRatePercent === null ? "Unavailable without income" : figureLabel}
          testId="kpi-savings-rate"
        />
        <Stat label="Investments" value={<Amount minor={totals.investmentsMinor} currency={currency} />} sub="Tracked separately" testId="kpi-investments" />
      </section>

      <section aria-label="Quick actions" className="mb-5 grid grid-cols-2 gap-2 sm:gap-3">
        {[
          { href: "/import", label: "Import Statements", icon: Upload },
          { href: "/transactions?add=1", label: "Add Transaction", icon: Plus },
        ].map(({ href, label, icon: Icon }) => (
          <Link key={label} href={href} className="group flex flex-col items-start gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-3 text-sm font-medium shadow-[var(--shadow-card)] hover:border-brand-200 sm:flex-row sm:items-center sm:p-4">
            <span className="flex size-9 items-center justify-center rounded-lg bg-brand-700 text-white">
              <Icon className="size-4" aria-hidden />
            </span>
            <span className="flex-1">{label}</span>
          </Link>
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Spending breakdown</CardTitle>
            <span className="text-xs text-ink-muted">{figureLabel}</span>
          </CardHeader>
          <CardContent>
            {categories.length === 0 ? (
              <p className="text-sm text-ink-muted">No categorised spending yet.</p>
            ) : (
              <ul className="space-y-3">
                {categories.map(([id, value]) => (
                  <li key={id}>
                    <div className="flex items-baseline justify-between text-sm">
                      <span>{categoryName(state.categories, id)}</span>
                      <Amount minor={value} currency={currency} className={value < 0 ? "text-brand-700" : ""} />
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-surface-muted" aria-hidden>
                      <div className={`h-2 rounded-full ${value < 0 ? "bg-brand-300" : "bg-brand-600"}`} style={{ width: `${(Math.abs(value) / maxCategory) * 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {categories.some(([, v]) => v < 0) && <p className="mt-3 text-xs text-ink-muted">Negative amounts are refunds larger than purchases in that category.</p>}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ClipboardCheck className="size-4 text-brand-700" aria-hidden /> Needs review
              </CardTitle>
            </CardHeader>
            <CardContent>
              {approved ? (
                <p className="text-sm text-ink-muted">This month is approved and closed.</p>
              ) : (
                <>
                  <p className="figure text-2xl font-semibold" data-testid="review-count">
                    {monthView.issues.length}
                  </p>
                  <p className="text-sm text-ink-muted">{monthView.issues.length === 0 ? "Ready for approval." : "open items before approval"}</p>
                </>
              )}
              <Link href="/review" className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:text-brand-800">
                Review Centre <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <HandCoins className="size-4 text-brand-700" aria-hidden /> Outstanding money
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p className="flex justify-between">
                <span className="text-ink-muted">Owed to you</span>
                <Amount minor={owed.receivablesMinor} currency={currency} className="font-medium" />
              </p>
              <p className="flex justify-between">
                <span className="text-ink-muted">You owe</span>
                <Amount minor={owed.payablesMinor} currency={currency} className="font-medium" />
              </p>
              <Link href="/money-owed" className="mt-2 inline-flex items-center gap-1 font-medium text-brand-700 hover:text-brand-800">
                Money Owed <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Receipt className="size-4 text-brand-700" aria-hidden /> Pending bills
              </CardTitle>
              <Badge>Phase 3</Badge>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-ink-muted">The monthly bill checklist with manual payment confirmation arrives in Phase 3.</p>
            </CardContent>
          </Card>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Recent transactions</CardTitle>
            <Link href="/transactions" className="text-sm font-medium text-brand-700 hover:text-brand-800">
              View all
            </Link>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-line">
              {recent.map((v) => (
                <li key={v.txn.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{v.txn.merchant}</p>
                    <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                      {fmtDate(v.txn.txnDate)} · <TypeBadge type={v.effectiveType} />
                    </p>
                  </div>
                  <Amount minor={v.txn.amountMinor} currency={v.txn.currency} colored className="text-sm" />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>All months</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2.5">
              {months.map((m) => {
                const mv = buildMonthView(state, m, views);
                const t = mv.officialTotals ?? mv.draftTotals;
                return (
                  <li key={m} className="flex items-center justify-between gap-2 text-sm">
                    <span>
                      {fmtMonth(m, "short")}
                      <span className="ml-2">
                        <MonthStatusBadge status={mv.status} />
                      </span>
                    </span>
                    <Amount minor={t.netSavingsMinor} currency={currency} className="text-ink-muted" />
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-xs text-ink-muted">
              Net savings per month.{" "}
              <Link href="/insights" className="font-medium text-brand-700 hover:text-brand-800">
                Open dashboards →
              </Link>
            </p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
