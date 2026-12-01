"use client";

import { useState } from "react";
import { Amount, LayerBadge, TypeBadge } from "@/components/finance/bits";
import { AiProposalActions, aiBadgeOf } from "@/components/reconcile/ai-classification";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import { ruleOverlapFor } from "@/lib/finance/classify";
import type { TxnView } from "@/lib/finance/reconcile";
import type { TransactionType } from "@/lib/finance/types";
import { fmt, fmtDate, TYPE_LABELS } from "@/lib/format";
import { money, toDecimalString } from "@/lib/money";
import { generatedQuestions, layerOf, reportingCategory, TRANSACTION_TYPES } from "@/lib/reconciliation";

/** Types a user can choose directly (shared splits and reimbursements are recorded as personal amounts / money received). */
export const CHOOSABLE_TYPES = TRANSACTION_TYPES.filter((t) => !["shared_expense", "reimbursement", "pending"].includes(t)) as TransactionType[];
const CATEGORY_TYPES = new Set<TransactionType>(["personal_expense", "merchant_refund", "loan_interest_fees", "cash_withdrawal"]);
const said = (what: string) => `Chosen in MoneyBhai: ${what}`;
/** Question kinds a classification (type and category) resolves. */
const BY_CLASSIFICATION = new Set(["classify", "category", "low_confidence", "interpretation_conflict", "fee_link"]);

export function activeCategories(ws: NonNullable<ReturnType<typeof useFinance>["ws"]>) {
  return ws.engine.categories.filter((c) => !c.archived).map((c) => ({ id: c.id, name: ws.categoryMeta[c.id]?.parentId ? `${ws.engine.categories.find((p) => p.id === ws.categoryMeta[c.id]!.parentId)?.name ?? ""} › ${c.name}` : c.name }));
}

/** Source evidence for one transaction: never hidden, never rewritten. */
export function Evidence({ view }: { view: TxnView }) {
  const t = view.txn;
  const rows: [string, string | null | undefined][] = [
    ["Original amount", fmt(t.amountMinor, t.currency)],
    ["Date", `${fmtDate(t.txnDate)}${t.dateSource === "posting" ? " (posting date)" : t.dateSource === "assigned" ? " (assigned accounting date — not a verified transaction date)" : ""}`],
    ["Posting date", t.postingDate ? fmtDate(t.postingDate) : null],
    ["Source", t.origin === "manual" ? "Manual entry" : `${t.fileName ?? "file"} · ${t.sourceRef ?? `row ${t.rowRef}`}`],
    ["Extraction", t.extractionMethod ?? t.origin],
    ["File fingerprint", t.fileFingerprint ? `sha256 ${t.fileFingerprint.slice(0, 16)}…` : null],
    ["Bank type / category", [t.bankType, t.bankCategory].filter(Boolean).join(" / ") || null],
    ["Note", t.note],
    ["Why", view.classification.reason],
  ];
  return (
    <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-xs" data-testid="evidence">
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-muted">{k}</dt>
          <dd className="break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TxnEditor({ view, onDone }: { view: TxnView; onDone?: () => void }) {
  const { ws, views, decide } = useFinance();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const t = view.txn;
  const cur = ws!.engine.profile.baseCurrency;
  const cats = activeCategories(ws!);
  const [type, setType] = useState<TransactionType>(view.effectiveType === "pending" ? (t.amountMinor < 0 ? "personal_expense" : "money_received") : view.effectiveType);
  const [category, setCategory] = useState(view.classification.categoryId ?? "");
  const [income, setIncome] = useState(view.classification.incomeSourceId ?? ws!.engine.profile.incomeSources[0]?.id ?? "");
  const [scope, setScope] = useState<"this" | "month" | "permanent">("this");
  const [permanentOk, setPermanentOk] = useState(false);
  const [note, setNote] = useState("");
  const [share, setShare] = useState("");
  const [reason, setReason] = useState("");
  const [fx, setFx] = useState("");
  const [manual, setManual] = useState({ description: t.description, amount: toDecimalString(money(Math.abs(t.amountMinor), t.currency)), date: t.txnDate, note: t.note ?? "" });
  const isRent = !!view.classification.categoryId && reportingCategory(ws!, view.classification.categoryId) === "rent";
  // Every open question for this transaction. Some (a possible duplicate, the same payment in two documents or
  // sheets, a posting date) are not answered by a classification, so they are answered here directly.
  const open = view.locked ? [] : generatedQuestions(ws!, view.month, views).filter((q) => q.txnIds.includes(t.id));
  const notByClassification = open.filter((q) => !BY_CLASSIFICATION.has(q.kind));
  const run = (decisions: unknown[], keepOpen = false) => {
    const err = decide(decisions);
    setError(err);
    if (!err && !keepOpen) onDone?.();
  };
  if (view.locked) {
    return (
      <div className="space-y-3">
        <p className="rounded-lg bg-surface-muted p-3 text-sm">This month is approved and its records are official. To change it, start a revision in Monthly Reconciliation — the approved version stays official until you approve the revision.</p>
        <Evidence view={view} />
      </div>
    );
  }
  const label = `${t.description} (${fmtDate(t.txnDate)})`;
  const r = ws!.engine.resolutions;
  const sharedQuestion = view.effectiveType === "personal_expense" && t.amountMinor < 0 && (view.classification.categoryId === "food" || view.classification.categoryId === "household") && -t.amountMinor >= ws!.engine.profile.sharedExpenseSuggestionMinor && !r.notShared[t.id];
  const undoable: [string, "duplicate" | "confirmed_date" | "not_shared" | "fx_amount"][] = [
    ...(r.duplicates[t.id] ? [[r.duplicates[t.id] === "exclude" ? "Left out as a duplicate" : "Kept as a separate payment (not a duplicate)", "duplicate"] as [string, "duplicate"]] : []),
    ...(r.confirmedDates[t.id] ? [["Posting date confirmed as the transaction date", "confirmed_date"] as [string, "confirmed_date"]] : []),
    ...(r.notShared[t.id] ? [["Not shared — it was all mine", "not_shared"] as [string, "not_shared"]] : []),
    ...(r.fxBaseAmounts[t.id] ? [[`Charged ${fmt(r.fxBaseAmounts[t.id].baseAmountMinor, cur)}`, "fx_amount"] as [string, "fx_amount"]] : []),
  ];
  return (
    <div className="space-y-4" data-testid="txn-editor">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Amount minor={t.amountMinor} currency={t.currency} className="font-semibold" />
        <TypeBadge type={view.effectiveType} />
        <LayerBadge layer={layerOf(view.classification.source)} ai={aiBadgeOf(ws!, view)} />
      </div>
      <AiProposalActions view={view} />
      {view.classification.source === "user_rule" && (() => {
        const o = ruleOverlapFor(view.txn, ws!.engine.rules);
        if (!o || o.resolution === "same_outcome") return null;
        return <p className="text-xs text-ink-muted" data-testid="rule-overlap-note">Also matches your rule “{o.others[0].name}”. {o.resolution === "priority" ? `Your priority (${o.winner.priority} over ${o.others[0].priority}) decides: “${o.winner.name}” applies.` : o.resolution === "explicit_over_learned" ? `Your explicit rule “${o.winner.name}” outranks the rule learned from history.` : "Both have the same priority — please confirm which is right."}</p>;
      })()}

      {notByClassification.length > 0 && (
        <section className="space-y-2 rounded-xl border border-caution-200 bg-caution-50 p-3 text-sm text-caution-800" data-testid="txn-open-items">
          <h3 className="font-semibold">Still open for this transaction</h3>
          {notByClassification.map((q) => {
            const later = q.kind === "cross_document_duplicate" ? q.id.slice("xdup:".length) : q.kind === "duplicate" ? t.id : null;
            const laterTxn = later ? ws!.engine.transactions.find((x) => x.id === later) : null;
            return (
              <div key={q.id} className="space-y-1 border-t border-caution-200 pt-2 first:border-0 first:pt-0" data-testid="txn-open-item" data-kind={q.kind}>
                <p>{q.question}</p>
                <div className="flex flex-wrap gap-2">
                  {laterTxn && (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => run([{ kind: "duplicate", txnId: laterTxn.id, decision: "keep", userStatement: said(`${laterTxn.description} on ${laterTxn.txnDate} is a separate payment, not a duplicate`) }], true)}>Separate payments — keep both</Button>
                      <Button size="sm" variant="secondary" onClick={() => run([{ kind: "duplicate", txnId: laterTxn.id, decision: "exclude", userStatement: said(`${laterTxn.description} on ${laterTxn.txnDate} is the same payment — leave it out`) }], true)}>Same payment — leave out “{laterTxn.description}”</Button>
                    </>
                  )}
                  {q.kind === "date" && <Button size="sm" variant="secondary" onClick={() => run([{ kind: "confirm_date", txnId: t.id, userStatement: said(`${t.txnDate} is the right date for ${t.description}`) }], true)}>Date is right</Button>}
                  {q.kind === "shared_suggestion" && <Button size="sm" variant="secondary" onClick={() => run([{ kind: "not_shared", txnId: t.id, userStatement: said(`${t.description} was mine alone, not shared`) }], true)}>Not shared — it was all mine</Button>}
                  {(q.kind === "housing_confirm" || q.kind === "housing_share") && <span className="text-xs">Enter your personal housing amount below.</span>}
                  {q.kind === "fx_rate" && <span className="text-xs">Enter the amount you were charged below.</span>}
                </div>
              </div>
            );
          })}
        </section>
      )}
      {saved && notByClassification.length > 0 && <p className="text-xs text-ink-muted" role="status">{saved}</p>}

      <section className="space-y-2 rounded-xl border border-line p-3">
        <h3 className="text-sm font-semibold">What is it?</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Type">
            <Select aria-label="Type" value={type} onChange={(e) => setType(e.target.value as TransactionType)}>
              {CHOOSABLE_TYPES.map((x) => <option key={x} value={x}>{TYPE_LABELS[x]}</option>)}
            </Select>
          </Field>
          {CATEGORY_TYPES.has(type) && (
            <Field label="Category">
              <Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">Choose…</option>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
          )}
          {type === "income" && (
            <Field label="Income source">
              <Select aria-label="Income source" value={income} onChange={(e) => setIncome(e.target.value)}>
                <option value="">Choose…</option>
                {ws!.engine.profile.incomeSources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Apply to">
            <Select aria-label="Apply to" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
              <option value="this">This transaction only</option>
              <option value="month">This merchant, this month</option>
              <option value="permanent">From now on (permanent rule)</option>
            </Select>
          </Field>
          <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        {scope === "permanent" && (
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={permanentOk} onChange={(e) => setPermanentOk(e.target.checked)} /> Yes, create a permanent rule for this merchant</label>
        )}
        <Button
          size="sm"
          disabled={(CATEGORY_TYPES.has(type) && !category) || (type === "income" && !income) || (scope === "permanent" && !permanentOk)}
          onClick={() => { setSaved(notByClassification.length ? "Classification saved. This transaction still has the open item(s) shown above." : null); run([{ kind: "classify", txnId: t.id, classification: { type, categoryId: CATEGORY_TYPES.has(type) ? category : null, incomeSourceId: type === "income" ? income : null }, scope, confirmPermanent: scope === "permanent" && permanentOk, note: note || null, userStatement: said(`${label} is ${TYPE_LABELS[type]}${category && CATEGORY_TYPES.has(type) ? ` / ${cats.find((c) => c.id === category)?.name}` : ""} (${scope === "this" ? "this transaction only" : scope === "month" ? "this merchant this month" : "permanent rule"})${note ? ` — ${note}` : ""}`) }], notByClassification.length > 0); }}
        >
          Save classification
        </Button>
      </section>

      {view.effectiveType === "personal_expense" && t.amountMinor < 0 && (
        <section className="space-y-2 rounded-xl border border-line p-3">
          <h3 className="text-sm font-semibold">{isRent ? "Your personal housing amount" : "Your personal share"}</h3>
          <p className="text-xs text-ink-muted">{isRent ? "Housing counts at the amount you confirm for this month — nothing is carried over." : "If only part of this was yours, enter your exact final amount. The original stays as evidence; nobody is recorded as owing anything."}</p>
          <div className="flex flex-wrap items-end gap-2">
            <Field label={isRent ? "Personal housing amount" : "Your amount"} className="w-40"><Input inputMode="decimal" value={share} onChange={(e) => setShare(e.target.value)} placeholder="0.00" /></Field>
            <Button size="sm" variant="secondary" disabled={!share} onClick={() => run([isRent ? { kind: "housing_share", txnId: t.id, personalShare: share, userStatement: said(`my final personal housing amount for ${label} is ${share} ${cur}`) } : { kind: "personal_share", txnId: t.id, personalShare: share, userStatement: said(`my exact final personal share of ${label} is ${share} ${cur}`) }])}>
              Save amount
            </Button>
            {view.personalShare && <Button size="sm" variant="ghost" onClick={() => run([{ kind: "remove_personal_share", txnId: t.id, userStatement: said(`count the full amount of ${label}`) }])}>Count the full amount</Button>}
            {view.housingShareMinor !== null && <Button size="sm" variant="ghost" onClick={() => run([{ kind: "remove_housing_share", txnId: t.id, userStatement: said(`remove my personal housing amount for ${label}`) }])}>Remove my housing amount</Button>}
          </div>
          {(view.housingShareMinor !== null || view.personalShare) && <p className="text-xs text-ink-muted" data-testid="current-amount">Counted now: {fmt(view.housingShareMinor ?? view.personalShare!.shareMinor, cur)} (your amount) of {fmt(Math.abs(t.amountMinor), t.currency)}.</p>}
          {sharedQuestion && (
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
              <span className="text-xs text-ink-muted">Asked because it is larger than your usual purchases in this category.</span>
              <Button size="sm" variant="secondary" onClick={() => run([{ kind: "not_shared", txnId: t.id, userStatement: said(`${label} was mine alone, not shared`) }])}>Not shared — it was all mine</Button>
            </div>
          )}
        </section>
      )}

      {view.effectiveType !== "personal_expense" && (view.personalShare || view.housingShareMinor !== null) && (
        <section className="space-y-2 rounded-xl border border-caution-200 bg-caution-50 p-3">
          <p className="text-xs text-caution-800">You recorded {view.housingShareMinor !== null ? "a personal housing amount" : "a personal amount"} for this transaction, but it is no longer a personal expense.</p>
          {view.personalShare && <Button size="sm" variant="secondary" onClick={() => run([{ kind: "remove_personal_share", txnId: t.id, userStatement: said(`remove the personal amount of ${label}`) }])}>Remove the personal amount</Button>}
          {view.housingShareMinor !== null && <Button size="sm" variant="secondary" onClick={() => run([{ kind: "remove_housing_share", txnId: t.id, userStatement: said(`remove my personal housing amount for ${label}`) }])}>Remove the housing amount</Button>}
        </section>
      )}

      {t.origin === "manual" && (
        <section className="space-y-2 rounded-xl border border-line p-3" data-testid="manual-edit">
          <h3 className="text-sm font-semibold">Edit this manual entry</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Description"><Input aria-label="Manual description" value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} /></Field>
            <Field label={`Amount (${t.currency})`}><Input aria-label="Manual amount" inputMode="decimal" value={manual.amount} onChange={(e) => setManual({ ...manual, amount: e.target.value })} /></Field>
            <Field label="Date"><Input aria-label="Manual date" type="date" value={manual.date} onChange={(e) => setManual({ ...manual, date: e.target.value })} /></Field>
            <Field label="Comment"><Input aria-label="Manual comment" value={manual.note} onChange={(e) => setManual({ ...manual, note: e.target.value })} /></Field>
          </div>
          <Button size="sm" variant="secondary" disabled={!manual.description.trim() || !manual.amount || !manual.date} onClick={() => run([{ kind: "edit_manual_entry", txnId: t.id, description: manual.description.trim(), amount: manual.amount.trim(), date: manual.date, note: manual.note.trim() || null, userStatement: said(`correct my manual entry ${label} to “${manual.description.trim()}”, ${manual.amount.trim()} ${t.currency} on ${manual.date}`) }])}>Save changes</Button>
        </section>
      )}

      {undoable.length > 0 && (
        <section className="space-y-2 rounded-xl border border-line p-3" data-testid="earlier-decisions">
          <h3 className="text-sm font-semibold">Your earlier decisions</h3>
          <ul className="space-y-1 text-sm">
            {undoable.map(([what, resolution]) => (
              <li key={resolution} className="flex items-center justify-between gap-2">
                <span>{what}</span>
                <Button size="sm" variant="ghost" onClick={() => run([{ kind: "undo_resolution", txnId: t.id, resolution, userStatement: said(`undo my decision on ${label}: ${what}`) }])}>Undo</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {["personal_expense", "merchant_refund", "income", "cash_withdrawal", "loan_interest_fees"].includes(view.effectiveType) && (
        <section className="space-y-2 rounded-xl border border-line p-3">
          <h3 className="text-sm font-semibold">Also show under Other Entries</h3>
          <p className="text-xs text-ink-muted">For a payment to or from a person. It is listed in Other Entries too, but counted only once in your totals.</p>
          <div className="flex flex-wrap gap-2">
            {t.amountMinor < 0 && <Button size="sm" variant="secondary" onClick={() => run([{ kind: "report_movement", txnId: t.id, report: "sent", userStatement: said(`also list ${label} under Other Entries – Sent`) }])}>Also list as Sent</Button>}
            {t.amountMinor > 0 && <Button size="sm" variant="secondary" onClick={() => run([{ kind: "report_movement", txnId: t.id, report: "received", userStatement: said(`also list ${label} under Other Entries – Received`) }])}>Also list as Received</Button>}
            {view.movementReport && <Button size="sm" variant="ghost" onClick={() => run([{ kind: "report_movement", txnId: t.id, report: null, userStatement: said(`stop listing ${label} under Other Entries`) }])}>Remove from Other Entries</Button>}
          </div>
        </section>
      )}

      {t.currency !== cur && (
        <section className="space-y-2 rounded-xl border border-line p-3">
          <h3 className="text-sm font-semibold">Amount charged in {cur}</h3>
          <p className="text-xs text-ink-muted">MoneyBhai never estimates exchange rates. Enter what you were actually charged in {cur}.</p>
          <div className="flex items-end gap-2">
            <Field label={`Amount in ${cur}`} className="w-40"><Input inputMode="decimal" value={fx} onChange={(e) => setFx(e.target.value)} /></Field>
            <Button size="sm" variant="secondary" disabled={!fx} onClick={() => run([{ kind: "fx_amount", txnId: t.id, baseAmount: fx, note: "", userStatement: said(`I was charged ${fx} ${cur} for ${label}`) }])}>Save</Button>
          </div>
        </section>
      )}

      <section className="space-y-2 rounded-xl border border-line p-3">
        <h3 className="text-sm font-semibold">Leave it out</h3>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Reason (kept in your records)" className="min-w-56 flex-1"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Already counted last month" /></Field>
          <Button size="sm" variant="danger" disabled={!reason.trim()} onClick={() => run([{ kind: "exclude", txnId: t.id, reason: reason.trim(), userStatement: said(`exclude ${label}: ${reason.trim()}`) }])}>Exclude</Button>
          {t.origin === "manual" && <Button size="sm" variant="ghost" onClick={() => run([{ kind: "remove_manual_entry", txnId: t.id, userStatement: said(`remove my manual entry ${label}`) }])}>Delete manual entry</Button>}
          {ws!.engine.corrections[t.id] && <Button size="sm" variant="ghost" onClick={() => run([{ kind: "clear_correction", txnId: t.id, userStatement: said(`undo my correction of ${label}`) }])}>Undo my correction</Button>}
        </div>
      </section>

      <ErrorNote message={error} />
      <details>
        <summary className="cursor-pointer text-sm font-medium text-ink-muted">Source evidence</summary>
        <div className="mt-2"><Evidence view={view} /></div>
      </details>
    </div>
  );
}
