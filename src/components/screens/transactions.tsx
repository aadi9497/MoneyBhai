"use client";

import { useMemo, useState } from "react";
import { Amount, EmptyState, LayerBadge, TypeBadge } from "@/components/finance/bits";
import { aiBadgeOf } from "@/components/reconcile/ai-classification";
import { activeCategories, CHOOSABLE_TYPES, TxnEditor } from "@/components/finance/txn-editor";
import { ManualEntry } from "@/components/reconcile/documents";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import { currentMonth } from "@/lib/app/state";
import type { TransactionType } from "@/lib/finance/types";
import { fmtDate, TYPE_LABELS } from "@/lib/format";
import { layerOf } from "@/lib/reconciliation";

export function TransactionsScreen() {
  const { ws, views, decide } = useFinance();
  const [q, setQ] = useState("");
  const [account, setAccount] = useState("");
  const [category, setCategory] = useState("");
  const [type, setType] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkCat, setBulkCat] = useState("");
  const [bulkReason, setBulkReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return views
      .filter((v) => (!term || v.txn.description.toLowerCase().includes(term)) && (!account || v.txn.accountId === account) && (!category || v.classification.categoryId === category) && (!type || v.effectiveType === type) && (!from || v.month >= from) && (!to || v.month <= to) && (!status || (status === "approved" ? v.locked : !v.locked)))
      .sort((a, b) => b.txn.txnDate.localeCompare(a.txn.txnDate) || a.txn.id.localeCompare(b.txn.id));
  }, [views, q, account, category, type, from, to, status]);
  if (!ws) return null;
  const cats = activeCategories(ws);
  const open = rows.filter((r) => !r.locked);
  const chosen = open.filter((r) => selected.has(r.txn.id));
  const bulk = (fn: (id: string, label: string) => unknown) => {
    const err = decide(chosen.map((r) => fn(r.txn.id, `${r.txn.description} (${fmtDate(r.txn.txnDate)})`)));
    setError(err);
    if (!err) setSelected(new Set());
  };
  return (
    <>
      <PageHeader title="All Transactions" description="Every transaction with its classification, how it was decided and its source evidence.">
        <Button variant="secondary" onClick={() => setAdding(!adding)}>{adding ? "Close" : "Add a transaction"}</Button>
      </PageHeader>
      {adding && <div className="mb-4"><ManualEntry month={currentMonth()} /></div>}
      {views.length === 0 ? (
        <EmptyState title="No transactions yet">Import a statement in Monthly Reconciliation, or add a transaction manually.</EmptyState>
      ) : (
        <>
          <Card className="mb-3">
            <CardContent className="grid gap-2 pt-4 sm:grid-cols-4 lg:grid-cols-7">
              <Field label="Search" className="sm:col-span-2"><Input aria-label="Search descriptions" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Description…" /></Field>
              <Field label="Account"><Select value={account} onChange={(e) => setAccount(e.target.value)}><option value="">All</option>{ws.engine.accounts.map((a) => <option key={a.id} value={a.id}>{a.alias}</option>)}</Select></Field>
              <Field label="Category"><Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">All</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
              <Field label="Type"><Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}><option value="">All</option>{[...CHOOSABLE_TYPES, "pending" as TransactionType].map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}</Select></Field>
              <Field label="From"><Input type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="To"><Input type="month" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
              <Field label="Status"><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="approved">Approved months</option><option value="draft">Open months</option></Select></Field>
            </CardContent>
          </Card>
          {chosen.length > 0 && (
            <Card className="mb-3">
              <CardContent className="flex flex-wrap items-end gap-2 pt-4">
                <p className="text-sm font-medium">{chosen.length} selected</p>
                <Field label="Set category"><Select value={bulkCat} onChange={(e) => setBulkCat(e.target.value)}><option value="">Choose…</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
                <Button size="sm" disabled={!bulkCat} onClick={() => bulk((txnId, label) => ({ kind: "classify", txnId, classification: { type: "personal_expense", categoryId: bulkCat, incomeSourceId: null }, scope: "this", confirmPermanent: false, note: null, userStatement: `Chosen in MoneyBhai (bulk): ${label} is a personal expense / ${cats.find((c) => c.id === bulkCat)?.name}` }))}>Apply category</Button>
                <Field label="Exclude with reason"><Input value={bulkReason} onChange={(e) => setBulkReason(e.target.value)} /></Field>
                <Button size="sm" variant="danger" disabled={!bulkReason.trim()} onClick={() => bulk((txnId, label) => ({ kind: "exclude", txnId, reason: bulkReason.trim(), userStatement: `Chosen in MoneyBhai (bulk): exclude ${label}: ${bulkReason.trim()}` }))}>Exclude</Button>
              </CardContent>
            </Card>
          )}
          <ErrorNote message={error} />
          <p className="mb-2 text-xs text-ink-muted">{rows.length} of {views.length} transactions · approved months are read-only (revise them in Monthly Reconciliation).</p>
          <Card>
            <ul className="divide-y divide-line" data-testid="transactions">
              {rows.slice(0, 400).map((v) => (
                <li key={v.txn.id} className="flex items-center gap-3 px-4 py-2.5" data-testid="transaction-row">
                  <input type="checkbox" aria-label={`Select ${v.txn.description}`} disabled={v.locked} checked={selected.has(v.txn.id)} onChange={(e) => { const s = new Set(selected); if (e.target.checked) s.add(v.txn.id); else s.delete(v.txn.id); setSelected(s); }} />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(v.txn.id)}>
                    <p className="truncate text-sm font-medium">{v.txn.description}</p>
                    <p className="text-xs text-ink-muted">
                      {fmtDate(v.txn.txnDate)}{v.txn.dateSource === "posting" ? " (posting date)" : v.txn.dateSource === "assigned" ? " (assigned date)" : ""} · {ws.engine.accounts.find((a) => a.id === v.txn.accountId)?.alias} · {v.classification.categoryId ? (ws.engine.categories.find((c) => c.id === v.classification.categoryId)?.name ?? v.classification.categoryId) : "—"}
                      {v.personalShare ? " · personal amount" : ""}{v.movementReport ? ` · also in Other Entries (${v.movementReport})` : ""}
                    </p>
                  </button>
                  <div className="hidden items-center gap-1 sm:flex"><TypeBadge type={v.effectiveType} /><LayerBadge layer={layerOf(v.classification.source)} ai={aiBadgeOf(ws, v)} />{v.locked && <Badge tone="brand">Approved</Badge>}</div>
                  <Amount minor={v.txn.amountMinor} currency={v.txn.currency} className="w-28 text-right text-sm" />
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
      <Dialog open={!!editing} onClose={() => setEditing(null)} title="Transaction" wide>
        {editing && views.find((v) => v.txn.id === editing) && <TxnEditor view={views.find((v) => v.txn.id === editing)!} onDone={() => setEditing(null)} />}
      </Dialog>
    </>
  );
}
