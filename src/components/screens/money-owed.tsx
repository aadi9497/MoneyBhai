"use client";

import { BellRing, Plus } from "lucide-react";
import { useState } from "react";
import { Amount, LoadingState } from "@/components/finance/bits";
import { SplitForm } from "@/components/finance/split-form";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote, Field, Input } from "@/components/ui/field";
import { deleteSettlement, recordSettlement } from "@/lib/finance/actions";
import { profileObligations } from "@/lib/finance/reconcile";
import { isReminderEligible, type Obligation } from "@/lib/finance/shared";
import { fmt, fmtDate, parseAmountInput } from "@/lib/format";
import { money, toDecimalString } from "@/lib/money";

const STATUS_LABEL: Record<Obligation["status"], string> = {
  open: "Open",
  partially_settled: "Partly settled",
  settled: "Settled",
  waived: "Waived",
};

export function MoneyOwedScreen() {
  const { ready, state, month } = useFinance();
  const [settling, setSettling] = useState<{ o: Obligation; kind: "collected" | "paid" | "waived" } | null>(null);
  const [adding, setAdding] = useState(false);
  if (!ready) return <LoadingState />;
  const currency = state.profile.baseCurrency;
  const { list, receivablesMinor, payablesMinor } = profileObligations(state);
  const receivables = list.filter((o) => o.direction === "receivable");
  const payables = list.filter((o) => o.direction === "payable");
  const reminders = list.filter(isReminderEligible);

  const group = (items: Obligation[]) => {
    const people = [...new Set(items.map((o) => o.participant))];
    return people.map((p) => ({ person: p, items: items.filter((o) => o.participant === p) }));
  };

  const renderList = (items: Obligation[], direction: "receivable" | "payable") =>
    items.length === 0 ? (
      <p className="text-sm text-ink-muted">{direction === "receivable" ? "Nobody owes you money." : "You don't owe anyone."}</p>
    ) : (
      <div className="space-y-4">
        {group(items).map(({ person, items: rows }) => (
          <div key={person}>
            <p className="mb-1 flex items-center justify-between text-sm font-semibold">
              {person}
              <Amount minor={rows.reduce((a, o) => a + Math.max(o.outstandingMinor, 0), 0)} currency={currency} />
            </p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {rows.map((o) => (
                <li key={o.sharedExpenseId + o.participant} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center" data-testid="obligation">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium">
                      {o.description} <span className="font-normal text-ink-muted">· {fmtDate(o.date)}</span>
                    </p>
                    <p className="text-xs text-ink-muted">
                      Share {fmt(o.originalMinor, o.currency)} · settled {fmt(o.settledMinor, o.currency)}
                      {o.waivedMinor > 0 && ` · waived ${fmt(o.waivedMinor, o.currency)}`} · <strong className="text-ink">outstanding {fmt(o.outstandingMinor, o.currency)}</strong>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={o.status === "settled" ? "brand" : o.status === "waived" ? "dark" : "caution"}>{STATUS_LABEL[o.status]}</Badge>
                    {o.outstandingMinor > 0 && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => setSettling({ o, kind: direction === "receivable" ? "collected" : "paid" })}>
                          {direction === "receivable" ? "Record collection" : "Record payment"}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setSettling({ o, kind: "waived" })}>
                          Waive
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    );

  return (
    <>
      <PageHeader title="Money Owed" description="Shared expenses create amounts owed. Settlements reduce them — they never count as income or a second expense.">
        <Button variant="secondary" onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden /> Expense someone else paid
        </Button>
      </PageHeader>

      <div className="mb-5 grid grid-cols-2 gap-3">
        <Card className="p-4">
          <p className="text-[13px] font-medium text-ink-muted">Owed to you</p>
          <p className="figure mt-1 text-2xl font-semibold" data-testid="receivables-total">
            {fmt(receivablesMinor, currency)}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-[13px] font-medium text-ink-muted">You owe</p>
          <p className="figure mt-1 text-2xl font-semibold">{fmt(payablesMinor, currency)}</p>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Owed to you</CardTitle>
            </CardHeader>
            <CardContent>{renderList(receivables, "receivable")}</CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>You owe</CardTitle>
            </CardHeader>
            <CardContent>{renderList(payables, "payable")}</CardContent>
          </Card>
          {state.settlements.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Settlement history</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1.5 text-sm">
                  {[...state.settlements].reverse().map((s) => (
                    <SettlementRow key={s.id} id={s.id} text={`${fmtDate(s.date)} · ${s.participant} · ${s.kind === "waived" ? "waived" : s.kind === "paid" ? "you paid" : "collected"} ${fmt(s.amountMinor, currency)}${s.txnId ? " · linked to bank transaction" : ""}`} canDelete={!s.txnId} />
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
        <Card className="h-fit">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BellRing className="size-4 text-brand-700" aria-hidden /> Daily reminder preview
            </CardTitle>
            <Badge tone="caution">Preview only</Badge>
          </CardHeader>
          <CardContent className="text-sm">
            {reminders.length === 0 ? (
              <p className="text-ink-muted">No reminder needed — nothing is outstanding.</p>
            ) : (
              <>
                <p className="mb-2 text-ink-muted">One consolidated reminder at 12:00 PM ({state.profile.timezone}) would list:</p>
                <ul className="space-y-1">
                  {reminders.map((o) => (
                    <li key={o.sharedExpenseId + o.participant}>
                      <strong>{o.participant}</strong> — {o.description}: {fmt(o.outstandingMinor, o.currency)} of {fmt(o.originalMinor, o.currency)}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="mt-3 text-xs text-ink-muted">MoneyBhai v1.0 shows in-app indicators only — it sends no emails. Email reminders are planned for v2.0, and MoneyBhai never contacts the people who owe you.</p>
          </CardContent>
        </Card>
      </div>

      <SettleDialog key={settling ? settling.o.sharedExpenseId + settling.o.participant + settling.kind : "none"} target={settling} onClose={() => setSettling(null)} defaultDate={month ? `${month}-28` : ""} />
      <Dialog open={adding} onClose={() => setAdding(false)} title="Expense someone else paid" wide>
        <p className="mb-3 text-sm text-ink-muted">Your share counts as your spending and as money you owe the payer.</p>
        {adding && <SplitForm txnId={null} totalMinor={null} date={month ? `${month}-15` : new Date().toISOString().slice(0, 10)} defaultDescription="" defaultCategory="food" onDone={() => setAdding(false)} />}
      </Dialog>
    </>
  );
}

function SettlementRow({ id, text, canDelete }: { id: string; text: string; canDelete: boolean }) {
  const { run } = useFinance();
  return (
    <li className="flex items-center justify-between gap-2">
      <span>{text}</span>
      {canDelete && (
        <Button size="sm" variant="ghost" onClick={() => run((s) => deleteSettlement(s, id))}>
          Undo
        </Button>
      )}
    </li>
  );
}

function SettleDialog({ target, onClose, defaultDate }: { target: { o: Obligation; kind: "collected" | "paid" | "waived" } | null; onClose: () => void; defaultDate: string }) {
  const { run, state } = useFinance();
  const currency = state.profile.baseCurrency;
  const [amount, setAmount] = useState(target ? toDecimalString(money(target.o.outstandingMinor, target.o.currency)) : "");
  const [date, setDate] = useState(defaultDate);
  const [error, setError] = useState<string | null>(null);
  if (!target) return null;
  const { o, kind } = target;
  const title = kind === "waived" ? `Waive amount from ${o.participant}` : kind === "paid" ? `Record payment to ${o.participant}` : `Record money from ${o.participant}`;
  return (
    <Dialog open onClose={onClose} title={title}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const parsed = parseAmountInput(amount, currency);
          if (!parsed.ok) return setError(parsed.error);
          const err = run((s) => recordSettlement(s, { sharedExpenseId: o.sharedExpenseId, participant: o.participant, kind, amountMinor: parsed.minor, date }));
          setError(err);
          if (!err) onClose();
        }}
      >
        <p className="text-sm text-ink-muted">
          {o.description}: {fmt(o.outstandingMinor, currency)} outstanding.{" "}
          {kind === "waived" ? "A waiver is recorded as written off — not as money collected." : "Partial amounts are fine."}
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Amount (${currency})`}>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
        </div>
        <ErrorNote message={error} />
        <Button type="submit">{kind === "waived" ? "Waive" : "Save"}</Button>
      </form>
    </Dialog>
  );
}
