"use client";

import { Lock } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Amount, LoadingState } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/field";
import { totalsFromEntries } from "@/lib/finance/analytics";
import { categoryName } from "@/lib/finance/categories";
import { masterLedger } from "@/lib/finance/reconcile";
import type { TransactionType } from "@/lib/finance/types";
import { fmtMonth, TYPE_LABELS } from "@/lib/format";

const PAGE = 100;

function initialParam(name: string): string {
  // Screens render only after the local store has loaded, so reading the URL here is client-only.
  return typeof window === "undefined" ? "" : (new URLSearchParams(window.location.search).get(name) ?? "");
}

export function MasterDataScreen() {
  const { ready, state } = useFinance();
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState(() => initialParam("month"));
  const [to, setTo] = useState(() => initialParam("month"));
  const [account, setAccount] = useState("");
  const [type, setType] = useState("");
  const [category, setCategory] = useState(() => initialParam("category"));
  const [limit, setLimit] = useState(PAGE);

  const ledger = useMemo(() => masterLedger(state), [state]);
  const months = useMemo(() => [...new Set(ledger.map((e) => e.month))].sort(), [ledger]);
  const rows = useMemo(() => {
    const q = search.trim().toUpperCase();
    return ledger.filter(
      (e) =>
        (!from || e.month >= from) &&
        (!to || e.month <= to) &&
        (!account || e.accountId === account) &&
        (!type || e.type === type) &&
        (!category || (e.categoryId === category && e.expenseMinor !== 0)) &&
        (!q || e.description.toUpperCase().includes(q) || e.merchant.includes(q) || (e.note ?? "").toUpperCase().includes(q)),
    );
  }, [ledger, search, from, to, account, type, category]);

  if (!ready) return <LoadingState />;
  const currency = state.profile.baseCurrency;
  const totals = totalsFromEntries(rows, currency);
  const types = [...new Set(ledger.map((e) => e.type))] as TransactionType[];
  const accountName = (id: string) => state.accounts.find((a) => a.id === id)?.alias ?? id;
  const filtered = Boolean(search || from || to || account || type || category);

  return (
    <>
      <PageHeader
        title="Master Data"
        description="Your consolidated historical ledger: every transaction from every approved month, exactly as approved. Draft months are not included."
      >
        <Link href="/reports" className="inline-flex h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-muted">
          Export to Excel
        </Link>
      </PageHeader>

      {ledger.length === 0 ? (
        <Card className="p-6 text-center text-sm text-ink-muted">
          <Lock className="mx-auto mb-2 size-5" aria-hidden />
          No approved months yet. Approve a month in the Review Centre — or import a historical workbook — and its records appear here.
        </Card>
      ) : (
        <>
          <section aria-label="Filters" className="mb-3 grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Input placeholder="Search description or note" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search ledger" className="sm:col-span-3 lg:col-span-2" />
            <Select aria-label="From month" value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">From: first month</option>
              {months.map((m) => (
                <option key={m} value={m}>From {fmtMonth(m, "short")}</option>
              ))}
            </Select>
            <Select aria-label="To month" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">To: latest month</option>
              {months.map((m) => (
                <option key={m} value={m}>To {fmtMonth(m, "short")}</option>
              ))}
            </Select>
            <Select aria-label="Filter by account" value={account} onChange={(e) => setAccount(e.target.value)}>
              <option value="">All accounts</option>
              {state.accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.alias}</option>
              ))}
            </Select>
            <Select aria-label="Filter by type" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">All types</option>
              {types.map((t) => (
                <option key={t} value={t}>{TYPE_LABELS[t]}</option>
              ))}
            </Select>
            <Select aria-label="Filter by category" value={category} onChange={(e) => setCategory(e.target.value)} className="sm:col-span-1">
              <option value="">All categories</option>
              {state.categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
            {filtered && (
              <Button variant="ghost" onClick={() => { setSearch(""); setFrom(""); setTo(""); setAccount(""); setType(""); setCategory(""); }}>
                Clear filters
              </Button>
            )}
          </section>

          <section aria-label="Totals for the filtered rows" className="mb-3 flex flex-wrap gap-x-5 gap-y-1 rounded-lg bg-surface-muted px-3 py-2 text-sm" data-testid="ledger-totals">
            <span><strong className="figure" data-testid="ledger-count">{rows.length}</strong> of {ledger.length} transactions</span>
            <span>Expenses <Amount minor={totals.expensesMinor} currency={currency} className="font-semibold" /></span>
            <span>Income <Amount minor={totals.incomeMinor} currency={currency} className="font-semibold" /></span>
            <span>Investments <Amount minor={totals.investmentsMinor} currency={currency} className="font-semibold" /></span>
          </section>

          <Card className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Description</th>
                  <th className="px-3 py-2 font-medium">Account</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Category</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                  <th className="px-3 py-2 text-right font-medium">Expense</th>
                  <th className="px-3 py-2 text-right font-medium">Income</th>
                  <th className="px-3 py-2 font-medium">Version</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((e) => (
                  <tr key={e.txnId} className="border-t border-line" data-testid="ledger-row">
                    <td className="px-3 py-1.5 whitespace-nowrap">{e.date}</td>
                    <td className="max-w-[260px] truncate px-3 py-1.5" title={e.reason}>{e.description}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap">{accountName(e.accountId)}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap">{TYPE_LABELS[e.type]}</td>
                    <td className="px-3 py-1.5">{e.expenseMinor !== 0 ? categoryName(state.categories, e.categoryId) : ""}</td>
                    <td className="px-3 py-1.5 text-right"><Amount minor={e.originalAmountMinor} currency={e.originalCurrency} /></td>
                    <td className="px-3 py-1.5 text-right">{e.expenseMinor ? <Amount minor={e.expenseMinor} currency={currency} /> : ""}</td>
                    <td className="px-3 py-1.5 text-right">{e.incomeMinor ? <Amount minor={e.incomeMinor} currency={currency} /> : ""}</td>
                    <td className="px-3 py-1.5 text-ink-muted">v{state.closures[e.month]?.versions.at(-1)?.version}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 && <p className="p-6 text-center text-sm text-ink-muted">No approved transactions match these filters.</p>}
          </Card>
          {rows.length > limit && (
            <div className="mt-3 text-center">
              <Button variant="secondary" onClick={() => setLimit((l) => l + PAGE)}>
                Show more ({rows.length - limit} remaining)
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
