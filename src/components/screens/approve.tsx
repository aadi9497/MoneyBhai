"use client";

import { CheckCircle2, CircleAlert, Lock } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Amount, EmptyWorkspace, LoadingState, MonthStatusBadge } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote, Field, Input } from "@/components/ui/field";
import { approveMonth, reopenMonth } from "@/lib/finance/actions";
import { categoryName } from "@/lib/finance/categories";
import type { TxnView } from "@/lib/finance/reconcile";
import { fmtDate, fmtMonth } from "@/lib/format";

export function ApproveScreen() {
  const { ready, monthView, state, run } = useFinance();
  const [confirming, setConfirming] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!ready) return <LoadingState />;
  if (!monthView) {
    return (
      <>
        <PageHeader title="Monthly approval" description="Import statements to start your first month." />
        <EmptyWorkspace />
      </>
    );
  }

  const currency = state.profile.baseCurrency;
  const totals = monthView.officialTotals ?? monthView.draftTotals;
  const txns = monthView.transactions;
  const closure = state.closures[monthView.month];
  const by = (pred: (v: TxnView) => boolean) => txns.filter(pred);
  const coverage = state.accounts.filter((a) => !a.archived && a.requiresStatements);
  const blocking = monthView.issues.filter((i) => i.blocking);

  const sections: { title: string; rows: TxnView[]; value: (v: TxnView) => number; note?: string }[] = [
    { title: "Income", rows: by((v) => v.contribution.incomeMinor !== 0), value: (v) => v.contribution.incomeMinor },
    ...Object.keys(totals.expensesByCategory).map((cat) => ({
      title: `Expenses — ${categoryName(state.categories, cat)}`,
      rows: by((v) => v.contribution.categoryId === cat && v.contribution.expenseMinor !== 0),
      value: (v: TxnView) => v.contribution.expenseMinor,
    })),
    { title: "Shared-expense adjustments", rows: by((v) => v.sharedExpense !== null || v.housingShareMinor !== null), value: (v) => v.contribution.expenseMinor, note: "Only your confirmed personal share counts as spending." },
    { title: "Refunds", rows: by((v) => v.effectiveType === "merchant_refund"), value: (v) => v.contribution.expenseMinor },
    { title: "Reimbursements", rows: by((v) => v.effectiveType === "reimbursement"), value: (v) => v.contribution.otherReceivedMinor, note: "Not income, and not a second reduction of expenses." },
    { title: "Investments", rows: by((v) => v.contribution.investmentMinor !== 0), value: (v) => v.contribution.investmentMinor },
    {
      title: "Other money movements",
      rows: by((v) => ["money_sent", "money_received", "cashback_reward", "credit_card_repayment", "internal_transfer", "international_self_transfer", "loan_principal", "informational"].includes(v.effectiveType) || (v.effectiveType === "cash_withdrawal" && v.contribution.expenseMinor === 0)),
      value: (v) => v.baseAmountMinor ?? 0,
      note: "Transfers and repayments do not count as income or spending.",
    },
    { title: "Excluded", rows: by((v) => v.effectiveType === "excluded" || v.excludedAsDuplicate), value: (v) => v.txn.amountMinor },
  ];

  return (
    <>
      <PageHeader title={`Approve ${fmtMonth(monthView.month)}`} description="Check the complete reconciled month. Only approved records enter your official ledger and reports.">
        <Link href="/review" className={buttonVariants({ variant: "secondary" })}>
          Back to Review Centre
        </Link>
      </PageHeader>

      <div className="mb-5 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Readiness checklist</CardTitle>
            <MonthStatusBadge status={monthView.status} />
          </CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm">
              {coverage.map((a) => {
                const has = txns.some((v) => v.txn.accountId === a.id);
                const coverageNote = state.resolutions.coverage[`${monthView.month}|${a.id}`];
                const confirmed = Boolean(coverageNote);
                return (
                  <Check key={a.id} ok={monthView.locked || has || confirmed}>
                    {a.alias}: {has ? "statement received" : coverageNote === "historical_workbook" ? "covered by your historical workbook" : confirmed ? "confirmed no activity" : "statement missing"}
                  </Check>
                );
              })}
              <Check ok={monthView.locked || blocking.length === 0}>
                {monthView.locked ? "All review items were resolved" : blocking.length === 0 ? "All review items resolved" : `${blocking.length} review items still open`}
              </Check>
              <Check ok={monthView.locked || !blocking.some((i) => i.kind === "question")}>Month-end questions answered</Check>
              <Check ok={monthView.locked || !blocking.some((i) => i.kind === "fx_rate")}>Currency conversions confirmed</Check>
              <Check ok={monthView.locked || !blocking.some((i) => i.kind === "duplicate")}>Duplicates handled</Check>
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{monthView.locked ? "Approved totals" : "Totals to approve"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm" data-testid="approval-totals">
            <Row label="Income" minor={totals.incomeMinor} currency={currency} />
            <Row label="Personal expenses" minor={totals.expensesMinor} currency={currency} />
            <Row label="Net savings" minor={totals.netSavingsMinor} currency={currency} strong />
            <p className="flex justify-between">
              <span className="text-ink-muted">Savings rate</span>
              <span className="figure">{totals.savingsRatePercent === null ? "—" : `${totals.savingsRatePercent.toFixed(2)}%`}</span>
            </p>
            <Row label="Investments" minor={totals.investmentsMinor} currency={currency} />
            <Row label="Other money received" minor={totals.otherReceivedMinor} currency={currency} />
            <Row label="Other money sent" minor={totals.otherSentMinor} currency={currency} />
            <Row label="Cashback & rewards" minor={totals.rewardsMinor} currency={currency} />
          </CardContent>
        </Card>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        {monthView.locked ? (
          <>
            <span className="flex items-center gap-2 text-sm text-brand-800">
              <Lock className="size-4" aria-hidden /> Approved (version {closure?.versions.at(-1)?.version}) and protected from changes.
            </span>
            <Button variant="secondary" onClick={() => setReopening(true)}>
              Reopen month
            </Button>
          </>
        ) : (
          <>
            <Button size="lg" disabled={!monthView.ready} onClick={() => setConfirming(true)}>
              Approve {fmtMonth(monthView.month)}
            </Button>
            {!monthView.ready && (
              <Link href="/review" className="text-sm font-medium text-brand-700">
                Resolve {blocking.length} open items first →
              </Link>
            )}
          </>
        )}
      </div>
      <ErrorNote message={error} />

      <div className="space-y-4">
        {sections
          .filter((s) => s.rows.length > 0)
          .map((s) => (
            <Card key={s.title}>
              <CardHeader>
                <CardTitle>{s.title}</CardTitle>
                <Amount minor={s.rows.reduce((a, v) => a + s.value(v), 0)} currency={currency} className="text-sm font-semibold" />
              </CardHeader>
              <CardContent>
                {s.note && <p className="mb-2 text-xs text-ink-muted">{s.note}</p>}
                <ul className="divide-y divide-line text-sm">
                  {s.rows.map((v) => (
                    <li key={v.txn.id} className="flex items-center justify-between gap-3 py-1.5">
                      <span className="min-w-0 truncate">
                        <span className="text-ink-muted">{fmtDate(v.txn.txnDate)}</span> {v.txn.merchant}
                        {v.txn.currency !== currency && <span className="text-ink-muted"> ({v.txn.currency})</span>}
                      </span>
                      <Amount minor={s.value(v)} currency={currency} />
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        {monthView.issues.length > 0 && (
          <Card className="border-caution-200">
            <CardHeader>
              <CardTitle>Unresolved questions</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted">
                {monthView.issues.map((i) => (
                  <li key={i.id}>{i.title}</li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
        {closure && closure.versions.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Approval history</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="space-y-1 text-sm">
                {[...closure.versions].reverse().map((v) => (
                  <li key={v.version} className="flex flex-wrap justify-between gap-2">
                    <span>
                      Version {v.version} · {new Date(v.approvedAt).toLocaleString()}
                    </span>
                    <span className="text-ink-muted">
                      Expenses <Amount minor={v.totals.expensesMinor} currency={currency} /> · Income <Amount minor={v.totals.incomeMinor} currency={currency} />
                    </span>
                  </li>
                ))}
              </ul>
              {closure.reopenReason && <p className="mt-2 text-xs text-ink-muted">Last reopened: {closure.reopenReason}</p>}
            </CardContent>
          </Card>
        )}
      </div>

      <Dialog open={confirming} onClose={() => setConfirming(false)} title={`Approve ${fmtMonth(monthView.month)}?`}>
        <p className="text-sm text-ink-muted">
          The month will be closed and its {txns.length} records added to your master ledger as version {(closure?.versions.at(-1)?.version ?? 0) + 1}. You can reopen it later; history is kept.
        </p>
        <div className="mt-4 flex gap-2">
          <Button
            onClick={() => {
              setError(run((s) => approveMonth(s, monthView.month)));
              setConfirming(false);
            }}
          >
            Approve and close
          </Button>
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      </Dialog>

      <Dialog open={reopening} onClose={() => setReopening(false)} title={`Reopen ${fmtMonth(monthView.month)}?`}>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const err = run((s) => reopenMonth(s, monthView.month, reason));
            setError(err);
            if (!err) {
              setReopening(false);
              setReason("");
            }
          }}
        >
          <p className="text-sm text-ink-muted">The approved version stays in history. You will need to approve the month again.</p>
          <Field label="Reason">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="e.g. found a missing receipt" />
          </Field>
          <Button type="submit">Reopen</Button>
        </form>
      </Dialog>
    </>
  );
}

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      {ok ? <CheckCircle2 className="size-4 text-brand-600" aria-label="Done" /> : <CircleAlert className="size-4 text-caution-800" aria-label="Open" />}
      {children}
    </li>
  );
}

function Row({ label, minor, currency, strong = false }: { label: string; minor: number; currency: string; strong?: boolean }) {
  return (
    <p className={`flex justify-between ${strong ? "font-semibold" : ""}`}>
      <span className={strong ? "" : "text-ink-muted"}>{label}</span>
      <Amount minor={minor} currency={currency} />
    </p>
  );
}
