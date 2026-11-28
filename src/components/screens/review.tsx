"use client";

import { ArrowRight, CheckCircle2, Lock } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ClassifyForm } from "@/components/finance/classify-form";
import { Amount, EmptyWorkspace, LoadingState, MonthStatusBadge } from "@/components/finance/bits";
import { SplitForm } from "@/components/finance/split-form";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import {
  answerMonthQuestion,
  applyReimbursement,
  confirmDate,
  confirmNoActivity,
  markNotShared,
  resolveDuplicate,
  setFxBaseAmount,
  setHousingShare,
} from "@/lib/finance/actions";
import { profileObligations, type IssueKind, type ReviewIssue, type TxnView } from "@/lib/finance/reconcile";
import { fmt, fmtDate, fmtMonth, parseAmountInput } from "@/lib/format";

const KIND_ORDER: IssueKind[] = ["coverage", "duplicate", "date", "fx_rate", "classify", "category", "shared_details", "shared_suggestion", "housing_share", "question"];
const KIND_LABEL: Record<IssueKind, string> = {
  coverage: "Statement coverage",
  duplicate: "Possible duplicates",
  date: "Uncertain dates",
  fx_rate: "Currency conversions",
  classify: "Needs classification",
  category: "Missing categories",
  shared_details: "Shared expense details",
  shared_suggestion: "Possible shared expenses",
  housing_share: "Housing & utility shares",
  question: "Month-end questions",
};

export function ReviewScreen() {
  const { ready, monthView, state } = useFinance();
  if (!ready) return <LoadingState />;
  if (!monthView) {
    return (
      <>
        <PageHeader title="Review Centre" />
        <EmptyWorkspace />
      </>
    );
  }
  const issues = [...monthView.issues].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  const groups = KIND_ORDER.map((kind) => ({ kind, items: issues.filter((i) => i.kind === kind) })).filter((g) => g.items.length > 0);
  const total = monthView.transactions.length;

  return (
    <>
      <PageHeader title="Review Centre" description={`${fmtMonth(monthView.month)} · ${state.profile.name}`}>
        <Link href="/review/approve" className={buttonVariants({ variant: monthView.ready ? "primary" : "secondary" })}>
          {monthView.locked ? "View approval" : "Preview & approve month"} <ArrowRight className="size-4" aria-hidden />
        </Link>
      </PageHeader>

      <Card className="mb-5">
        <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-5 text-sm">
          <span className="flex items-center gap-2">
            Status <MonthStatusBadge status={monthView.status} />
          </span>
          <span>
            <strong className="figure" data-testid="open-issues">{issues.length}</strong> open items
          </span>
          <span>
            <strong className="figure">{total}</strong> transactions
          </span>
          <span className="text-ink-muted">Every item explains why your input is needed. Nothing is assumed.</span>
        </CardContent>
      </Card>

      {monthView.locked && (
        <p className="flex items-center gap-2 rounded-lg bg-brand-50 px-3 py-3 text-sm text-brand-900">
          <Lock className="size-4" aria-hidden /> This month is approved and closed. Reopen it from the approval page to make changes.
        </p>
      )}

      {!monthView.locked && issues.length === 0 && (
        <Card className="flex flex-col items-center gap-3 px-6 py-10 text-center">
          <CheckCircle2 className="size-10 text-brand-600" aria-hidden />
          <p className="text-lg font-semibold">All clear for {fmtMonth(monthView.month)}</p>
          <p className="text-sm text-ink-muted">Every material question is resolved. Preview the reconciled month and approve it.</p>
          <Link href="/review/approve" className={buttonVariants()}>
            Preview & approve
          </Link>
        </Card>
      )}

      <div className="space-y-6">
        {groups.map(({ kind, items }) => (
          <section key={kind} aria-labelledby={`group-${kind}`}>
            <h2 id={`group-${kind}`} className="mb-2 flex items-center gap-2 text-sm font-semibold">
              {KIND_LABEL[kind]} <Badge>{items.length}</Badge>
            </h2>
            <ul className="space-y-3">
              {items.map((issue) => (
                <IssueCard key={issue.id} issue={issue} view={monthView.transactions.find((v) => v.txn.id === issue.txnId) ?? null} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

function IssueCard({ issue, view }: { issue: ReviewIssue; view: TxnView | null }) {
  const { state } = useFinance();
  const account = state.accounts.find((a) => a.id === issue.accountId);
  return (
    <li>
      <Card data-testid="issue-card" data-issue-kind={issue.kind}>
        <CardContent className="pt-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium text-ink">{view ? view.txn.merchant : issue.title}</p>
              {view && (
                <p className="text-xs text-ink-muted">
                  {fmtDate(view.txn.txnDate)} · {account?.alias} · {view.txn.description}
                </p>
              )}
            </div>
            {view && <Amount minor={view.txn.amountMinor} currency={view.txn.currency} colored className="font-semibold" />}
          </div>
          <p className="mt-2 text-sm text-ink-muted">
            {view && <strong className="font-medium text-ink">{issue.title}. </strong>}
            {issue.reason}
          </p>
          <div className="mt-3">
            <Resolution issue={issue} view={view} />
          </div>
        </CardContent>
      </Card>
    </li>
  );
}

function Resolution({ issue, view }: { issue: ReviewIssue; view: TxnView | null }) {
  const { run, state } = useFinance();
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"classify" | "reimburse" | "split">("classify");
  const currency = state.profile.baseCurrency;
  const act = (fn: Parameters<typeof run>[0]) => setError(run(fn));

  switch (issue.kind) {
    case "question":
      return (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => act((s) => answerMonthQuestion(s, issue.month, issue.questionId!, { answer: "no", note: null }))}>
              No
            </Button>
            <Button size="sm" variant="secondary" onClick={() => act((s) => answerMonthQuestion(s, issue.month, issue.questionId!, { answer: "yes_handled", note: text || null }))}>
              Yes — I&apos;ve recorded them
            </Button>
          </div>
          <p className="text-xs text-ink-muted">
            Record them first: <Link className="text-brand-700 underline" href="/transactions?add=1">add a transaction</Link>, split one from Transactions, or{" "}
            <Link className="text-brand-700 underline" href="/money-owed">add an expense someone else paid</Link>.
          </p>
          <ErrorNote message={error} />
        </div>
      );
    case "coverage":
      return (
        <div className="flex flex-wrap gap-2">
          <Link href="/import" className={buttonVariants({ size: "sm" })}>
            Import statement
          </Link>
          <Button size="sm" variant="secondary" onClick={() => act((s) => confirmNoActivity(s, issue.month, issue.accountId!))}>
            Confirm no activity this month
          </Button>
          <ErrorNote message={error} />
        </div>
      );
    case "duplicate":
      return (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => act((s) => resolveDuplicate(s, issue.txnId!, "keep"))}>
            Keep both — separate purchases
          </Button>
          <Button size="sm" variant="secondary" onClick={() => act((s) => resolveDuplicate(s, issue.txnId!, "exclude"))}>
            Exclude this duplicate
          </Button>
          <ErrorNote message={error} />
        </div>
      );
    case "date":
      return (
        <div>
          <Button size="sm" variant="secondary" onClick={() => act((s) => confirmDate(s, issue.txnId!))}>
            The date {view?.txn.txnDate} is correct
          </Button>
          <ErrorNote message={error} />
        </div>
      );
    case "fx_rate":
      return (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = parseAmountInput(text, currency);
            if (!parsed.ok) return setError(parsed.error);
            act((s) => setFxBaseAmount(s, issue.txnId!, parsed.minor, "Entered by user from statement or bank app"));
          }}
        >
          <Field label={`Amount charged in ${currency}`}>
            <Input inputMode="decimal" className="w-40" value={text} onChange={(e) => setText(e.target.value)} placeholder="0.00" aria-label={`Amount in ${currency}`} />
          </Field>
          <Button type="submit" size="sm">
            Confirm amount
          </Button>
          <ErrorNote message={error} />
        </form>
      );
    case "housing_share":
      return (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = parseAmountInput(text, currency);
            if (!parsed.ok) return setError(parsed.error);
            act((s) => setHousingShare(s, issue.txnId!, parsed.minor));
          }}
        >
          <Field label="Your final personal share">
            <Input inputMode="decimal" className="w-40" value={text} onChange={(e) => setText(e.target.value)} placeholder="0.00" aria-label="Your personal share" />
          </Field>
          <Button type="submit" size="sm">
            Save share
          </Button>
          <Button size="sm" variant="secondary" onClick={() => act((s) => setHousingShare(s, issue.txnId!, Math.abs(view!.txn.amountMinor)))}>
            The full {fmt(Math.abs(view?.txn.amountMinor ?? 0), currency)} is mine
          </Button>
          <ErrorNote message={error} />
        </form>
      );
    case "shared_suggestion":
    case "shared_details":
      return (
        <div className="space-y-3">
          {issue.kind === "shared_suggestion" && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={mode === "split" ? "primary" : "secondary"} onClick={() => setMode("split")}>
                Yes, split it
              </Button>
              <Button size="sm" variant="secondary" onClick={() => act((s) => markNotShared(s, issue.txnId!))}>
                No, it was all mine
              </Button>
            </div>
          )}
          {(mode === "split" || issue.kind === "shared_details") && view && (
            <SplitForm txnId={view.txn.id} totalMinor={-(view.baseAmountMinor ?? view.txn.amountMinor)} date={view.txn.txnDate} defaultDescription={view.txn.merchant} defaultCategory={view.classification.categoryId} />
          )}
          <ErrorNote message={error} />
        </div>
      );
    case "classify":
    case "category": {
      if (!view) return null;
      const inflow = view.txn.amountMinor > 0;
      const receivables = profileObligations(state).list.filter((o) => o.direction === "receivable" && o.outstandingMinor > 0);
      return (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1 text-sm" role="tablist">
            <TabButton active={mode === "classify"} onClick={() => setMode("classify")}>
              Classify
            </TabButton>
            {inflow && (
              <TabButton active={mode === "reimburse"} onClick={() => setMode("reimburse")}>
                It repays money owed to me
              </TabButton>
            )}
            {!inflow && (
              <TabButton active={mode === "split"} onClick={() => setMode("split")}>
                It was shared
              </TabButton>
            )}
          </div>
          {mode === "classify" && <ClassifyForm txn={view.txn} initialCategory={view.classification.categoryId} />}
          {mode === "split" && (
            <SplitForm txnId={view.txn.id} totalMinor={-(view.baseAmountMinor ?? view.txn.amountMinor)} date={view.txn.txnDate} defaultDescription={view.txn.merchant} defaultCategory={view.classification.categoryId ?? "food"} />
          )}
          {mode === "reimburse" &&
            (receivables.length === 0 ? (
              <p className="text-sm text-ink-muted">Nobody owes you money yet. Split the original expense first (for example from the “Was this shared?” item), then come back.</p>
            ) : (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const [sharedExpenseId, participant] = text.split("|");
                  if (!sharedExpenseId) return setError("Choose what this payment settles.");
                  act((s) => applyReimbursement(s, view.txn.id, [{ sharedExpenseId, participant, amountMinor: view.txn.amountMinor }]));
                }}
              >
                <Field label="This payment settles">
                  <Select value={text} onChange={(e) => setText(e.target.value)} aria-label="Receivable to settle">
                    <option value="">Choose…</option>
                    {receivables.map((o) => (
                      <option key={`${o.sharedExpenseId}|${o.participant}`} value={`${o.sharedExpenseId}|${o.participant}`}>
                        {o.participant} — {o.description} ({fmt(o.outstandingMinor, o.currency)} outstanding)
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button type="submit" size="sm">
                  Record reimbursement
                </Button>
              </form>
            ))}
          <ErrorNote message={error} />
        </div>
      );
    }
  }
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick} className={`rounded-md px-2.5 py-1 font-medium ${active ? "bg-brand-50 text-brand-800" : "text-ink-muted hover:bg-surface-muted"}`}>
      {children}
    </button>
  );
}
