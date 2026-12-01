"use client";

/**
 * Phase 1B.2 — AI transaction classification in Monthly Reconciliation (and the transaction editor).
 * Only approved synthetic transactions in an unchanged approved synthetic profile context are eligible;
 * every result is a proposal that the user accepts, confirms or answers through the ordinary classify
 * decision (one-time, never a permanent rule).
 */
import { Bot } from "lucide-react";
import { useMemo, useState } from "react";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { acceptAiProposals, aiClassifyTransactions, bulkAcceptable, aiProvenance, answerWithOption, applyClassificationOutcome, classificationPlan, describeAiResult, RemoteAiRunner } from "@/lib/ai";
import type { TxnView } from "@/lib/finance/reconcile";
import type { ClassificationSuggestion } from "@/lib/finance/types";
import { TYPE_LABELS } from "@/lib/format";
import type { Workspace } from "@/lib/reconciliation";

interface RunSummary {
  lines: { label: string; kind: string }[];
  proposed: number;
  confirm: number;
  information: number;
  unaccounted: number;
  skipped: number;
}

/** The explicit AI classification action, with what will be sent and what came back. */
export function AiClassificationPanel({ month }: { month: string }) {
  const { ws, demo, ai, aiCode, update } = useFinance();
  const plan = useMemo(() => classificationPlan(ws!, month, demo), [ws, month, demo]);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!plan.context) return null;
  const open = plan.requests.reduce((n, r) => n + r.transactions.length, 0);
  return (
    <div className="space-y-2 rounded-xl border border-line p-3 text-sm" data-testid="ai-classification">
      <p className="font-medium"><Bot className="mr-1 inline size-4" aria-hidden />AI transaction classification <Badge tone="neutral">Synthetic profile: {plan.context.label}</Badge></p>
      {!ai?.configured ? (
        <p className="text-ink-muted" data-testid="ai-classification-off">AI is not configured on this server, so nothing is sent. The {open} open transaction(s) stay as questions for you (local rules / manual decisions only).</p>
      ) : plan.unavailable ? (
        <p className="text-ink-muted" data-testid="ai-classification-unavailable">{plan.unavailable}</p>
      ) : (
        <>
          <p className="text-ink-muted">
            Sends {open} open transaction(s) from approved synthetic statements — sanitised description, date and amount only — with this synthetic profile&apos;s categories, rules and {plan.context.history.length} approved example(s), in {plan.requests.length} request(s). The server checks every field against its own approved copy first.
            {plan.local > 0 && ` ${plan.local} transaction(s) already decided by you, your rules, policies or history are not sent.`}
            {plan.localOnly > 0 && ` ${plan.localOnly} transaction(s) from other files stay on this device.`}
          </p>
          <Button size="sm" variant="secondary" disabled={busy} data-testid="ai-classify-run" onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const results = await aiClassifyTransactions(new RemoteAiRunner({ accessCode: aiCode }), ws!, plan);
              const s: RunSummary = { lines: [], proposed: 0, confirm: 0, information: 0, unaccounted: 0, skipped: 0 };
              let err: string | null = null;
              for (const { request, outcome } of results) {
                const r = describeAiResult(outcome);
                s.lines.push({ label: r.label, kind: r.kind });
                if (!r.usable || !outcome.data) continue;
                for (const p of outcome.data.proposals) {
                  if (p.status === "proposed") s.proposed++;
                  else if (p.status === "needs_confirmation") s.confirm++;
                  else s.information++;
                }
                s.unaccounted += outcome.data.unaccounted.filter((id) => !outcome.data!.proposals.some((p) => p.txnId === id)).length;
                err = update((w) => {
                  const out = applyClassificationOutcome(w, request, outcome);
                  s.skipped += out.skipped.length;
                  return out.ws;
                }) ?? err;
              }
              setSummary(s);
              setError(err);
            } finally {
              setBusy(false);
            }
          }}><Bot className="size-4" aria-hidden /> {busy ? "Classifying…" : `Classify ${open} open transaction(s) with AI`}</Button>
        </>
      )}
      {summary && (
        <div className="space-y-1 text-xs" data-testid="ai-classification-result" role="status">
          {summary.lines.map((l, i) => <p key={i} data-kind={l.kind}><Badge tone={l.kind === "live" || l.kind === "cached" ? "caution" : "neutral"}>{l.kind === "live" ? "Live AI" : l.kind === "cached" ? "Cached AI" : l.kind === "fallback" ? "Deterministic fallback" : "AI failed"}</Badge> {l.label}</p>)}
          <p>
            {summary.proposed} proposal(s) to accept or change · {summary.confirm} need your confirmation · {summary.information} need information only you have
            {summary.unaccounted > 0 && ` · ${summary.unaccounted} not classified validly (they stay open as questions)`}
            {summary.skipped > 0 && ` · ${summary.skipped} not applied because the transaction changed meanwhile`}. Nothing is official until you accept it and approve the month.
          </p>
        </div>
      )}
      {error && <p className="text-xs text-negative-600" role="alert">{error}</p>}
    </div>
  );
}

const suggestionOf = (ws: Workspace, txnId: string) => (ws.engine.suggestions?.[txnId] as ClassificationSuggestion | undefined) ?? null;
const categoryName = (ws: Workspace, id: string | null) => (id ? (ws.engine.categories.find((c) => c.id === id)?.name ?? id) : null);

/** What the AI proposed for one transaction, and the user's one-click answers (accept / confirm / an option). */
export function AiProposalActions({ view, onDone }: { view: TxnView; onDone?: () => void }) {
  const { ws, decide } = useFinance();
  const [error, setError] = useState<string | null>(null);
  const s = suggestionOf(ws!, view.txn.id);
  if (!s?.review || view.locked || !(view.classification.source === "ai_suggestion" || view.classification.source === "pending")) return null;
  const provenance = aiProvenance(s.by);
  const run = (d: unknown[]) => {
    const err = decide(d);
    setError(err);
    if (!err) onDone?.();
  };
  const proposal = s.type === "pending" ? null : `${TYPE_LABELS[s.type]}${s.categoryId ? ` / ${categoryName(ws!, s.categoryId)}` : ""}`;
  return (
    <div className="space-y-1.5 rounded-lg bg-surface-muted p-2 text-xs" data-testid="ai-proposal" data-review={s.review} data-reasons={(s.reviewReasons ?? []).join(" ") || undefined}>
      <p>
        <Badge tone="caution">{provenance === "cached" ? "Cached AI" : "Live AI"}</Badge>{" "}
        {s.merchantType && <span>Merchant: {s.merchantType}. </span>}
        {proposal ? <span className="font-medium">Proposed: {proposal}. </span> : <span className="font-medium">Unresolved. </span>}
        <span className="text-ink-muted">{s.reason}</span>
      </p>
      {s.review === "needs_confirmation" && <p className="font-medium">Needs your confirmation{s.question ? `: ${s.question}` : "."}</p>}
      {s.review === "needs_information" && s.question && <p className="font-medium">{s.question}</p>}
      <div className="flex flex-wrap gap-1.5">
        {proposal && (
          <Button size="sm" variant="secondary" data-testid="ai-accept" onClick={() => run(acceptAiProposals(ws!, [view.txn.id], "individual"))}>
            {s.review === "needs_confirmation" ? `Yes — ${proposal}` : "Accept"}
          </Button>
        )}
        {(s.options ?? []).filter((o) => o.type !== s.type || o.categoryId !== s.categoryId).map((o, i) => (
          <Button key={i} size="sm" variant="secondary" data-testid="ai-option" title="Recorded exactly as shown after the dash" onClick={() => run(answerWithOption(ws!, view.txn.id, o))}>{o.label} — {TYPE_LABELS[o.type]}{o.categoryId ? ` / ${categoryName(ws!, o.categoryId)}` : ""}</Button>
        ))}
      </div>
      {error && <p className="text-negative-600" role="alert">{error}</p>}
    </div>
  );
}

/** Bulk acceptance — only for proposals that need no confirmation (no material assumption, low uncertainty). */
export function AcceptAllAiProposals({ txnIds }: { txnIds: string[] }) {
  const { ws, decide } = useFinance();
  const [error, setError] = useState<string | null>(null);
  const ids = txnIds.filter((id) => { const s = suggestionOf(ws!, id); return !!s && bulkAcceptable(s); });
  if (ids.length < 2) return null;
  return (
    <span className="flex items-center gap-2">
      <Button size="sm" variant="secondary" data-testid="ai-accept-all" onClick={() => setError(decide(acceptAiProposals(ws!, ids, "bulk")))}>Accept these {ids.length} reviewed proposals</Button>
      {error && <span className="text-xs text-negative-600" role="alert">{error}</span>}
    </span>
  );
}

export const aiBadgeOf = (ws: Workspace, view: TxnView) => (view.classification.source === "ai_suggestion" ? aiProvenance(suggestionOf(ws, view.txn.id)?.by) : null);
