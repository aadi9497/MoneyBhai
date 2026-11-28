"use client";

import { Lock, Plus, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { ClassifyForm } from "@/components/finance/classify-form";
import { Amount, EmptyWorkspace, LoadingState, TypeBadge } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import { addManualTransaction, clearCorrection, deleteManualTransaction } from "@/lib/finance/actions";
import { categoryName } from "@/lib/finance/categories";
import { masterLedger, type TxnView } from "@/lib/finance/reconcile";
import { fmtDate, fmtMonth, parseAmountInput, TYPE_LABELS } from "@/lib/format";

export function TransactionsScreen() {
  const { ready, state, monthView, month } = useFinance();
  const [tab, setTab] = useState<"month" | "ledger">("month");
  const [accountFilter, setAccountFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<TxnView | null>(null);
  // Screens render only after the local store has loaded, so reading the URL here is client-only.
  const [adding, setAdding] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("add") === "1");

  const rows = useMemo(() => {
    const q = search.trim().toUpperCase();
    return (monthView?.transactions ?? []).filter(
      (v) =>
        (!accountFilter || v.txn.accountId === accountFilter) &&
        (!typeFilter || v.effectiveType === typeFilter) &&
        (!q || v.txn.description.toUpperCase().includes(q) || v.txn.merchant.includes(q)),
    );
  }, [monthView, accountFilter, typeFilter, search]);
  const issueTxnIds = new Set(monthView?.issues.map((i) => i.txnId).filter(Boolean));

  if (!ready) return <LoadingState />;
  const accountName = (id: string) => state.accounts.find((a) => a.id === id)?.alias ?? id;
  const ledger = masterLedger(state);
  const currency = state.profile.baseCurrency;

  return (
    <>
      <PageHeader title="Transactions" description={month ? `${fmtMonth(month)} · every source transaction and how it counts.` : "Every source transaction and how it counts."}>
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" aria-hidden /> Add transaction
        </Button>
      </PageHeader>

      <div className="mb-4 flex gap-1 rounded-lg bg-surface-muted p-1 text-sm sm:w-fit" role="tablist">
        {(
          [
            ["month", "This month"],
            ["ledger", `Approved ledger (${ledger.length})`],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex-1 rounded-md px-3 py-1.5 font-medium sm:flex-none ${tab === id ? "bg-surface shadow-sm" : "text-ink-muted"}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === "month" && !monthView && <EmptyWorkspace />}

      {tab === "month" && monthView && (
        <>
          {monthView.locked && (
            <p className="mb-3 flex items-center gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-900">
              <Lock className="size-4" aria-hidden /> {fmtMonth(monthView.month)} is approved and closed. Reopen it in the Review Centre to make changes.
            </p>
          )}
          <div className="mb-3 grid gap-2 sm:grid-cols-3">
            <Input placeholder="Search description" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search transactions" />
            <Select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)} aria-label="Filter by account">
              <option value="">All accounts</option>
              {state.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.alias}
                </option>
              ))}
            </Select>
            <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Filter by type">
              <option value="">All types</option>
              {Object.entries(TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </div>
          <Card className="overflow-hidden">
            <ul className="divide-y divide-line" aria-label="Transactions">
              {rows.length === 0 && <li className="p-6 text-center text-sm text-ink-muted">No transactions match.</li>}
              {rows.map((v) => {
                const c = v.contribution;
                const counted = c.expenseMinor !== 0 ? `Expense ${categoryName(state.categories, c.categoryId)}` : c.incomeMinor ? "Income" : c.investmentMinor ? "Investment" : null;
                return (
                  <li key={v.txn.id}>
                    <button type="button" onClick={() => setEditing(v)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-muted" data-testid="txn-row">
                      <span className="w-14 shrink-0 text-xs text-ink-muted">{fmtDate(v.txn.txnDate)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-sm font-medium">
                          <span className="truncate">{v.txn.merchant}</span>
                          {issueTxnIds.has(v.txn.id) && <TriangleAlert className="size-3.5 shrink-0 text-caution-800" aria-label="Needs review" />}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                          <TypeBadge type={v.excludedAsDuplicate ? "excluded" : v.effectiveType} />
                          <span className="hidden sm:inline">{accountName(v.txn.accountId)}</span>
                          {counted && (
                            <span>
                              · {counted} <Amount minor={c.expenseMinor || c.incomeMinor || c.investmentMinor} currency={currency} />
                            </span>
                          )}
                        </span>
                      </span>
                      <Amount minor={v.txn.amountMinor} currency={v.txn.currency} colored className="text-sm font-medium" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>
        </>
      )}

      {tab === "ledger" && (
        <Card className="overflow-x-auto">
          {ledger.length === 0 ? (
            <p className="p-6 text-center text-sm text-ink-muted">No approved months yet. Approved records appear here and in official reports.</p>
          ) : (
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Merchant</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Category</th>
                  <th className="px-3 py-2 text-right font-medium">Original</th>
                  <th className="px-3 py-2 text-right font-medium">Expense</th>
                  <th className="px-3 py-2 text-right font-medium">Income</th>
                  <th className="px-3 py-2 font-medium">Version</th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((e) => (
                  <tr key={e.txnId} className="border-t border-line">
                    <td className="px-3 py-1.5 whitespace-nowrap">{e.date}</td>
                    <td className="px-3 py-1.5">{e.merchant}</td>
                    <td className="px-3 py-1.5">{TYPE_LABELS[e.type]}</td>
                    <td className="px-3 py-1.5">{categoryName(state.categories, e.categoryId)}</td>
                    <td className="px-3 py-1.5 text-right"><Amount minor={e.originalAmountMinor} currency={e.originalCurrency} /></td>
                    <td className="px-3 py-1.5 text-right">{e.expenseMinor ? <Amount minor={e.expenseMinor} currency={currency} /> : ""}</td>
                    <td className="px-3 py-1.5 text-right">{e.incomeMinor ? <Amount minor={e.incomeMinor} currency={currency} /> : ""}</td>
                    <td className="px-3 py-1.5 text-ink-muted">v{state.closures[e.month]?.versions.at(-1)?.version}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      <EditDialog view={editing} onClose={() => setEditing(null)} />
      <AddDialog open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function EditDialog({ view, onClose }: { view: TxnView | null; onClose: () => void }) {
  const { state, run } = useFinance();
  const [error, setError] = useState<string | null>(null);
  if (!view) return null;
  const { txn, classification } = view;
  const hasCorrection = Boolean(state.corrections[txn.id]);
  return (
    <Dialog open onClose={onClose} title={txn.merchant} wide>
      <dl className="mb-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        <Info label="Amount" value={<Amount minor={txn.amountMinor} currency={txn.currency} />} />
        <Info label="Transaction date" value={txn.txnDate + (txn.dateUncertain ? " (from posting date)" : "")} />
        <Info label="Posting date" value={txn.postingDate ?? "—"} />
        <Info label="Account" value={state.accounts.find((a) => a.id === txn.accountId)?.alias} />
        <Info label="Original description" value={txn.description} />
        <Info label="Source" value={txn.origin === "manual" ? "Manual entry" : `${txn.fileName}, row ${txn.rowRef}`} />
        {txn.reference && <Info label="Reference" value={txn.reference} />}
        {txn.fileFingerprint && <Info label="File fingerprint" value={<span className="font-mono text-xs">{txn.fileFingerprint.slice(0, 16)}…</span>} />}
        <Info label="Classified as" value={<TypeBadge type={view.effectiveType} />} />
      </dl>
      <p className="mb-4 rounded-lg bg-surface-muted px-3 py-2 text-sm">
        <span className="font-medium">Why: </span>
        {classification.reason} <Badge className="ml-1">{classification.source.replace(/_/g, " ")}</Badge>
      </p>
      {view.locked ? (
        <p className="text-sm text-ink-muted">This month is approved. Reopen it in the Review Centre to change this transaction.</p>
      ) : view.sharedExpense ? (
        <p className="text-sm text-ink-muted">This is a shared expense (your share counts). Manage it from Money Owed.</p>
      ) : (
        <>
          <ClassifyForm key={txn.id} txn={txn} initialType={view.effectiveType} initialCategory={classification.categoryId} onDone={onClose} />
          <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
            {hasCorrection && (
              <Button variant="secondary" size="sm" onClick={() => { const e = run((s) => clearCorrection(s, txn.id)); setError(e); if (!e) onClose(); }}>
                Undo my correction
              </Button>
            )}
            {txn.origin === "manual" && (
              <Button variant="danger" size="sm" onClick={() => { const e = run((s) => deleteManualTransaction(s, txn.id)); setError(e); if (!e) onClose(); }}>
                Delete manual entry
              </Button>
            )}
          </div>
          <ErrorNote message={error} />
        </>
      )}
    </Dialog>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="break-words">{value}</dd>
    </div>
  );
}

function AddDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state, run, month } = useFinance();
  const accounts = state.accounts.filter((a) => !a.archived);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [date, setDate] = useState(month ? `${month}-01` : "");
  const [description, setDescription] = useState("");
  const [direction, setDirection] = useState<"out" | "in">("out");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const account = accounts.find((a) => a.id === accountId);

  return (
    <Dialog open={open} onClose={onClose} title="Add transaction">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!account) return setError("Choose an account.");
          const parsed = parseAmountInput(amount, account.currency);
          if (!parsed.ok) return setError(parsed.error);
          const err = run((s) =>
            addManualTransaction(s, { accountId, date, description, amountMinor: direction === "out" ? -parsed.minor : parsed.minor, currency: account.currency, note }),
          );
          setError(err);
          if (!err) {
            setDescription("");
            setAmount("");
            setNote("");
            onClose();
          }
        }}
      >
        <Field label="Account">
          <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.alias} ({a.currency})
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </Field>
          <Field label="Direction">
            <Select value={direction} onChange={(e) => setDirection(e.target.value as "out" | "in")}>
              <option value="out">Money out</option>
              <option value="in">Money in</option>
            </Select>
          </Field>
        </div>
        <Field label="Description">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Farmers market (cash)" required />
        </Field>
        <Field label={`Amount (${account?.currency ?? ""})`}>
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" required />
        </Field>
        <Field label="Note (optional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <ErrorNote message={error} />
        <Button type="submit">Add transaction</Button>
        <p className="text-xs text-ink-muted">Manual entries are classified like imported ones and appear in the Review Centre if anything is unclear.</p>
      </form>
    </Dialog>
  );
}
