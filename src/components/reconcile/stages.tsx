"use client";

import { Bot, CheckCircle2, CircleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { Amount, LayerBadge } from "@/components/finance/bits";
import { TxnEditor } from "@/components/finance/txn-editor";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote, Field, Input, Select, Textarea } from "@/components/ui/field";
import { classificationSources } from "@/lib/app/migration";
import { BlockerList } from "@/components/reconcile/blockers";
import { ManualEntry } from "@/components/reconcile/documents";
import { HousingAnswer, HousingSummary } from "@/components/reconcile/housing";
import { AcceptAllAiProposals, AiClassificationPanel, AiProposalActions } from "@/components/reconcile/ai-classification";
import { aiAvailability, aiClassifyMonth, matchProfileContext, aiQuestions, applyAiClassification, applyAiQuestions, describeAiResult, RemoteAiRunner } from "@/lib/ai";
import { DEMO_DATASET } from "@/lib/app/state";
import type { TxnView } from "@/lib/finance/reconcile";
import { fmt, fmtDate, fmtMonth } from "@/lib/format";
import {
  ACCOUNT_KINDS,
  answerTreatments,
  approvalBlockers,
  clearAnswerTreatment,
  confirmAnswerTreatment,
  housingModel,
  approveMonthFromPreview,
  buildPreview,
  cancelRevisionWithReason,
  confirmSourceGate,
  gateStatus,
  generatedQuestions,
  housingQuestionApplies,
  recordClarifications,
  recordPreview,
  reopenMonthWithReason,
  updateInventory,
  type Preview,
  type PreviewRow,
} from "@/lib/reconciliation";

const STATUS: Record<string, { label: string; tone: "brand" | "caution" | "neutral" | "dark" }> = {
  expected: { label: "Statement needed", tone: "caution" },
  received: { label: "Received — confirm coverage", tone: "caution" },
  incomplete: { label: "Coverage gap", tone: "caution" },
  missing: { label: "Missing", tone: "caution" },
  complete: { label: "Complete", tone: "brand" },
  no_activity: { label: "No activity", tone: "brand" },
  not_required: { label: "No statement needed", tone: "neutral" },
};
const said = (what: string) => `Confirmed in MoneyBhai: ${what}`;
const DEMO_ORIGIN = { kind: "approved_synthetic" as const, datasetId: DEMO_DATASET.id };

// ---------------------------------------------------------------------------
// Stage 3: sources
// ---------------------------------------------------------------------------

/** Display wording for library messages written for the skill's interpreter (the underlying text, and preview hashes, are unchanged). */
const plain = (text: string) =>
  text
    .replace("Confirm with the user that it covers the whole month.", "Confirm that it covers the whole month.")
    .replace("Reimbursements equal the receivables they settle (not income, not reducing expenses again)", "Money paid back to you is not income and does not reduce expenses a second time");

/** Why an AI action is not offered right now, and what to do — the workflow gates themselves are unchanged. */
function AiGuidance({ text }: { text: string | null }) {
  if (!text) return null;
  return <p className="rounded-lg bg-surface-muted px-3 py-2 text-xs text-ink-muted" data-testid="ai-guidance"><Bot className="mr-1 inline size-3.5" aria-hidden />{text}</p>;
}

/** Where each transaction's classification came from (imported rules, learned patterns, generic rules, you, or still open). */
function SourcesSummary({ month }: { month: string }) {
  const { ws } = useFinance();
  const c = classificationSources(ws!, month);
  if (!c.total) return null;
  const parts: [number, string][] = [[c.importedRule, "your imported rules"], [c.learnedPattern, "your learned patterns"], [c.otherUserRule, "your other rules"], [c.merchantMemory, "merchant memory from approved months"], [c.generic, "MoneyBhai's generic rules"], [c.yourDecision, "your decisions"], [c.aiSuggestion, "AI suggestions"], [c.needsYou, "need you"]];
  return <p className="text-xs text-ink-muted" data-testid="classification-sources">Classified by: {parts.filter(([n]) => n > 0).map(([n, l]) => `${n} ${l}`).join(" · ")}.</p>;
}

export function SourcesStage({ month }: { month: string }) {
  const { ws, update, decide } = useFinance();
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [acc, setAcc] = useState({ alias: "", kind: "bank", currency: "", last4: "", requiresStatements: true });
  const s = ws!.months[month];
  const g = gateStatus(ws!, month);
  const act = (accountId: string, action: "confirm_coverage" | "accept_gap" | "missing" | "no_activity" | "reopen" | "covered_by_history", text: string) => setError(update((w) => updateInventory(w, { month, accountId, action, userStatement: said(text) })));
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><div><CardTitle>Statement coverage</CardTitle><CardDescription>A missing statement never means “no spending”. Confirm each account explicitly.</CardDescription></div></CardHeader>
        <CardContent>
          <ul className="divide-y divide-line">
            {ws!.engine.accounts.filter((a) => !a.archived).map((a) => {
              const item = s.inventory[a.id];
              const st = STATUS[item?.status ?? "expected"];
              return (
                <li key={a.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid="source-row">
                  <div className="min-w-0">
                    <p className="font-medium">{a.alias} <span className="text-xs font-normal text-ink-muted">· {a.currency}</span></p>
                    <p className="text-xs text-ink-muted">{item?.documentIds.length ? `${item.documentIds.length} document(s)${item.coverageStart ? `, rows ${fmtDate(item.coverageStart)} – ${fmtDate(item.coverageEnd!)}` : ""}` : "No documents yet"}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={st.tone}>{st.label}</Badge>
                    {(item?.status === "received" || item?.status === "incomplete") && (
                      <>
                        <Button size="sm" onClick={() => act(a.id, "confirm_coverage", `the documents for ${a.alias} cover the whole of ${fmtMonth(month)}`)}>Covers the whole month</Button>
                        <Button size="sm" variant="secondary" onClick={() => act(a.id, "accept_gap", `${a.alias} had no activity in the uncovered part of ${fmtMonth(month)}`)}>No activity in the gap</Button>
                      </>
                    )}
                    {ws!.months[month].kind === "historical_workbook" && (!item || item.status === "expected") && (
                      <Button size="sm" variant="secondary" onClick={() => item ? act(a.id, "covered_by_history", `my historical workbook already covers ${a.alias} for ${fmtMonth(month)}`) : setError("Reload the page: this account is being added to the month.")}>My workbook covers it</Button>
                    )}
                    {(!item || item.status === "expected" || item.status === "missing") && !item?.documentIds.length && (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => act(a.id, "no_activity", `${a.alias} had no activity in ${fmtMonth(month)}`)}>No activity this month</Button>
                        {item?.status !== "missing" && <Button size="sm" variant="ghost" onClick={() => act(a.id, "missing", `I cannot supply the ${fmtMonth(month)} statement for ${a.alias}`)}>I can&apos;t get it</Button>}
                      </>
                    )}
                    {(item?.status === "complete" || item?.status === "no_activity" || item?.status === "missing") && <Button size="sm" variant="ghost" onClick={() => act(a.id, "reopen", `reopen ${a.alias} for ${fmtMonth(month)}`)}>Undo</Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><div><CardTitle>Found another account?</CardTitle><CardDescription>If a statement shows transfers to an account you haven&apos;t added (and it is yours), add it here.</CardDescription></div></CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-5">
          <Field label="Name" className="sm:col-span-2"><Input value={acc.alias} onChange={(e) => setAcc({ ...acc, alias: e.target.value })} /></Field>
          <Field label="Type"><Select value={acc.kind} onChange={(e) => setAcc({ ...acc, kind: e.target.value })}>{ACCOUNT_KINDS.map((k) => <option key={k} value={k}>{k.replace("_", " ")}</option>)}</Select></Field>
          <Field label="Currency"><Input value={acc.currency} maxLength={3} placeholder={ws!.engine.profile.baseCurrency} onChange={(e) => setAcc({ ...acc, currency: e.target.value.toUpperCase() })} /></Field>
          <Field label="Last 4"><Input value={acc.last4} maxLength={4} onChange={(e) => setAcc({ ...acc, last4: e.target.value.replace(/\D/g, "") })} /></Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-3"><input type="checkbox" checked={acc.requiresStatements} onChange={(e) => setAcc({ ...acc, requiresStatements: e.target.checked })} /> Needs its own statement each month</label>
          <div className="sm:col-span-2 sm:text-right">
            <Button size="sm" variant="secondary" disabled={!acc.alias.trim()} onClick={() => {
              const id = acc.alias.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "account";
              const err = decide([{ kind: "add_account", account: { id: ws!.engine.accounts.some((a) => a.id === id) ? `${id}-${ws!.engine.accounts.length + 1}` : id, alias: acc.alias.trim(), kind: acc.kind, currency: acc.currency || ws!.engine.profile.baseCurrency, institution: null, last4: acc.last4 || null, documentTypes: [], requiresStatements: acc.requiresStatements, note: null }, userStatement: said(`${acc.alias.trim()} is my own account`) }]);
              setError(err);
              if (!err) setAcc({ alias: "", kind: "bank", currency: "", last4: "", requiresStatements: true });
            }}>Add account</Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><div><CardTitle>All sources supplied?</CardTitle><CardDescription>Confirm when every statement and every account for {fmtMonth(month)} is in. Adding a document later reopens this step.</CardDescription></div></CardHeader>
        <CardContent className="space-y-3">
          {s.sourceGate && <p className="flex items-center gap-2 text-sm text-brand-800"><CheckCircle2 className="size-4" aria-hidden /> You confirmed your sources: “{s.sourceGate.userStatement}”</p>}
          {g.sources.problems.filter((p) => !p.startsWith("The user has not yet confirmed")).map((p) => <p key={p} className="flex items-start gap-2 text-sm text-caution-800"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{plain(p)}</p>)}
          {!s.sourceGate && (
            <>
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> I have added every statement, account and supplementary transaction for {fmtMonth(month)}.</label>
              <Button disabled={!confirm} onClick={() => setError(update((w) => confirmSourceGate(w, month, said(`every financial source for ${fmtMonth(month)} has been supplied; there are no other accounts or statements`))))}>Confirm my sources</Button>
            </>
          )}
          <ErrorNote message={error} />
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stage 4: mandatory questions
// ---------------------------------------------------------------------------

export function QuestionsStage({ month, focus, onGo }: { month: string; focus?: string | null; onGo?: (step: "documents" | "sources" | "questions" | "classify" | "preview", questionId?: string) => void }) {
  const { ws, views, update, demo, ai, aiCode } = useFinance();
  const s = ws!.months[month];
  const g = gateStatus(ws!, month);
  const housing = housingQuestionApplies(ws!, month);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Record<string, boolean>>(focus ? { [focus]: true } : {});
  const [error, setError] = useState<string | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const treatments = useMemo(() => new Map(answerTreatments(ws!, month, views).map((t) => [t.id, t])), [ws, month, views]);
  const hm = useMemo(() => housingModel(ws!, month, views), [ws, month, views]);
  if (!s.sourceGate) return <Card className="p-5 text-sm">First confirm your sources in the previous step — the month-end questions are asked once every document is in.</Card>;
  const locked = ws!.engine.closures[month]?.state === "approved";
  const open = new Set(g.clarifications.unanswered.map((q) => q.id));
  const items = s.clarifications.filter((c) => c.id !== "mandatory:housing" || housing);
  const save = (id: string, value: string) => {
    const answer = value.trim();
    if (!answer) return;
    const err = update((w) => recordClarifications(w, month, { answers: [{ id, answer, finalPersonalHousing: null }], add: [] }));
    setError(err);
    if (!err) setEditing({ ...editing, [id]: false });
  };
  const startEdit = (id: string, current: string) => {
    setAnswers({ ...answers, [id]: current });
    setEditing({ ...editing, [id]: true });
  };
  const TONE: Record<string, "brand" | "caution" | "neutral"> = { applied: "brand", nothing_to_apply: "neutral", needs_confirmation: "caution", needs_action: "caution", not_answered: "caution" };
  const LABEL: Record<string, string> = { applied: "Applied", nothing_to_apply: "Nothing to apply", needs_confirmation: "Not yet applied", needs_action: "Needs action", not_answered: "" };
  return (
    <div className="space-y-3">
      {!housing && <p className="rounded-lg bg-surface-muted px-3 py-2 text-sm text-ink-muted">You have no housing expenses configured and none appear this month, so MoneyBhai does not ask about rent or utilities.</p>}
      {demo && ai?.configured && !aiAvailability(ws!, month, "questions").allowed && <AiGuidance text={aiAvailability(ws!, month, "questions").reason} />}
      {demo && ai?.configured && aiAvailability(ws!, month, "questions").allowed && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={async () => {
            const out = await aiQuestions(new RemoteAiRunner({ accessCode: aiCode }), ws!, month, DEMO_ORIGIN);
            const r = describeAiResult(out);
            if (r.usable && r.data) { setError(update((w) => applyAiQuestions(w, month, out))); setAiNote(`${r.label}: added ${r.data.questions.length} question(s) for the synthetic demo.`); }
            else setAiNote(`${r.label} — the questions below come from MoneyBhai's rules.`);
          }}><Bot className="size-4" aria-hidden /> Ask AI for document-specific questions</Button>
          {aiNote && <span className="text-xs text-ink-muted">{aiNote}</span>}
        </div>
      )}
      {items.map((q) => {
        const isOpen = open.has(q.id);
        const isEditing = !locked && (isOpen || !!editing[q.id]);
        const t = treatments.get(q.id);
        const isHousing = q.id === "mandatory:housing";
        return (
          <Card key={q.id} data-testid="question-card" data-question={q.id}>
            <CardContent className="space-y-2 pt-5">
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-medium">{q.question}</p>
                <span className="flex shrink-0 gap-1">
                  <Badge tone={isOpen ? "caution" : "brand"}>{isOpen ? "To answer" : "Answered"}</Badge>
                  {!isOpen && t && LABEL[t.status] && <Badge tone={TONE[t.status]} data-testid="treatment-status">{LABEL[t.status]}</Badge>}
                </span>
              </div>
              {q.kind === "interpreter" && <p className="text-xs text-ink-muted">Added for this month&apos;s documents.</p>}
              {!isEditing && q.answer && (
                <>
                  <p className="text-sm text-ink-muted">Your answer: “{q.answer}”{q.finalPersonalHousingMinor != null ? ` · housing total ${fmt(q.finalPersonalHousingMinor, ws!.engine.profile.baseCurrency)}` : ""}</p>
                  {isHousing && hm.answered && <HousingSummary model={hm} />}
                  {t && t.status !== "nothing_to_apply" && !isHousing && (
                    <div className="rounded-lg bg-surface-muted p-2 text-xs" data-testid="treatment">
                      <p>{t.detail}</p>
                      {t.records.length > 0 && <ul className="ml-4 list-disc">{t.records.map((r) => <li key={r}>{r}</li>)}</ul>}
                    </div>
                  )}
                  {isHousing && t?.status === "needs_action" && <p className="text-xs text-caution-800" data-testid="treatment">{t.detail}</p>}
                  {!locked && (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" onClick={() => startEdit(q.id, q.answer ?? "")}>Edit answer</Button>
                      {t?.status === "needs_confirmation" && (
                        <>
                          {t.records.length > 0 && <Button size="sm" onClick={() => setError(update((w) => confirmAnswerTreatment(w, month, q.id, "applied", said(`my answer “${q.answer}” is fully applied in the records`))))}>Yes, it is applied</Button>}
                          <Button size="sm" variant="ghost" onClick={() => setError(update((w) => confirmAnswerTreatment(w, month, q.id, "nothing_to_record", said(`my answer “${q.answer}” needs nothing recorded`))))}>Nothing to record</Button>
                          {(q.id === "mandatory:shared" || q.id === "mandatory:reimbursements" || q.id === "mandatory:other") && onGo && <Button size="sm" variant="ghost" onClick={() => onGo("classify")}>Record it in Transactions</Button>}
                        </>
                      )}
                      {q.treatment && <Button size="sm" variant="ghost" onClick={() => setError(update((w) => clearAnswerTreatment(w, month, q.id, said(`my answer to “${q.question}” is not fully applied yet`))))}>Not applied after all</Button>}
                    </div>
                  )}
                  {(q.id === "mandatory:manual_items" || q.id === "mandatory:additional_sources") && t?.status === "needs_confirmation" && !locked && <ManualEntry month={month} />}
                </>
              )}
              {isEditing && isHousing && <HousingAnswer month={month} onSaved={() => setEditing({ ...editing, [q.id]: false })} onCancel={isOpen ? undefined : () => setEditing({ ...editing, [q.id]: false })} />}
              {isEditing && !isHousing && (
                <>
                  <Textarea aria-label={`Answer: ${q.question}`} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} placeholder="Your answer in your own words" />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={!(answers[q.id] ?? "").trim()} onClick={() => save(q.id, answers[q.id] ?? "")}>Save answer</Button>
                    {q.kind === "mandatory" && <Button size="sm" variant="secondary" onClick={() => save(q.id, "No.")}>No</Button>}
                    {!isOpen && <Button size="sm" variant="ghost" onClick={() => setEditing({ ...editing, [q.id]: false })}>Cancel</Button>}
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        );
      })}
      <ErrorNote message={error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stage 5: transaction questions and classification
// ---------------------------------------------------------------------------

const KIND_TITLE: Record<string, string> = {
  ai_proposal: "AI proposals — accept or change", ai_confirm: "AI proposals that need your confirmation", rule_conflict: "Your rules disagree",
  classify: "What are these?", low_confidence: "Please check these suggestions", category: "Choose a category", housing_share: "Your personal housing amounts", housing_confirm: "Your personal housing amounts",
  fx_rate: "Foreign-currency amounts", duplicate: "Possible duplicates", date: "Posting dates", interpretation_conflict: "Conflicting readings", cross_document_duplicate: "Same payment in two documents?", fee_link: "Fees", shared_details: "Shared expenses", shared_suggestion: "Was this shared?", coverage: "Statements", housing_item: "Your housing amounts", housing_unmatched: "Housing payments not linked to your amounts",
};

export function ClassifyStage({ month, onGo }: { month: string; onGo?: (step: "documents" | "sources" | "questions" | "classify" | "preview", questionId?: string) => void }) {
  const { ws, views, update, decide, demo, ai, aiCode } = useFinance();
  const [editing, setEditing] = useState<TxnView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const questions = useMemo(() => generatedQuestions(ws!, month, views), [ws, month, views]);
  const byKind = new Map<string, typeof questions>();
  for (const q of questions) byKind.set(q.kind, [...(byKind.get(q.kind) ?? []), q]);
  const viewOf = (id: string) => views.find((v) => v.txn.id === id);
  const monthViews = views.filter((v) => v.month === month);
  const provisional = monthViews.filter((v) => v.classification.source === "ai_suggestion").length;
  const synthetic = demo && !!matchProfileContext(ws!);
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-muted">
        {monthViews.length} transactions · {questions.length === 0 ? "nothing left to decide" : `${questions.length} item(s) need you`}. Your corrections and rules apply first, then MoneyBhai&apos;s deterministic rules{demo && ai?.configured ? ", then optional AI suggestions" : ""}; anything still unclear is asked here.
        {provisional > 0 && ` ${provisional} AI proposal(s) are provisional until you accept them.`}
      </p>
      <SourcesSummary month={month} />
      {synthetic && <AiClassificationPanel month={month} />}
      {!synthetic && demo && ai?.configured && !aiAvailability(ws!, month, "classify").allowed && <AiGuidance text={aiAvailability(ws!, month, "classify").reason} />}
      {!synthetic && demo && ai?.configured && aiAvailability(ws!, month, "classify").allowed && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={async () => {
            const out = await aiClassifyMonth(new RemoteAiRunner({ accessCode: aiCode }), ws!, month, DEMO_ORIGIN);
            const r = describeAiResult(out);
            if (r.usable && r.data) { setError(update((w) => applyAiClassification(w, out))); setAiNote(`${r.label}: suggested ${r.data.suggestions.length} classification(s). They are marked “AI suggestion”.`); }
            else setAiNote(`${r.label}.`);
          }}><Bot className="size-4" aria-hidden /> Ask AI to suggest classifications</Button>
          {aiNote && <span className="text-xs text-ink-muted">{aiNote}</span>}
        </div>
      )}
      {[...byKind].map(([kind, list]) => (
        <Card key={kind}>
          <CardHeader className="flex flex-wrap items-center justify-between gap-2"><CardTitle>{KIND_TITLE[kind] ?? kind}</CardTitle>{kind === "ai_proposal" && <AcceptAllAiProposals txnIds={list.flatMap((q) => q.txnIds)} />}</CardHeader>
          <CardContent>
            <ul className="divide-y divide-line">
              {list.map((q) => {
                const v = q.txnIds[0] ? viewOf(q.txnIds[0]) : undefined;
                return (
                  <li key={q.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" data-testid="txn-question" data-kind={q.kind}>
                    <div className="min-w-0 text-sm">
                      {v && <p className="font-medium">{v.txn.description} <span className="text-xs font-normal text-ink-muted">· {fmtDate(v.txn.txnDate)}</span></p>}
                      <p className="text-ink-muted">{q.question}</p>
                      {v && (q.kind === "ai_proposal" || q.kind === "ai_confirm" || q.kind === "classify") && <AiProposalActions view={v} />}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {v && <Amount minor={v.txn.amountMinor} currency={v.txn.currency} />}
                      {q.kind === "duplicate" && v && (
                        <>
                          <Button size="sm" variant="secondary" onClick={() => setError(decide([{ kind: "duplicate", txnId: v.txn.id, decision: "keep", userStatement: said(`${v.txn.description} on ${v.txn.txnDate} is a separate payment`) }]))}>Separate payments</Button>
                          <Button size="sm" variant="secondary" onClick={() => setError(decide([{ kind: "duplicate", txnId: v.txn.id, decision: "exclude", userStatement: said(`${v.txn.description} on ${v.txn.txnDate} is a duplicate`) }]))}>Duplicate — leave out</Button>
                        </>
                      )}
                      {q.kind === "cross_document_duplicate" && (() => {
                        const later = views.find((x) => x.txn.id === q.id.slice("xdup:".length));
                        return later ? (
                          <>
                            <Button size="sm" variant="secondary" onClick={() => setError(decide([{ kind: "duplicate", txnId: later.txn.id, decision: "keep", userStatement: said(`${later.txn.description} on ${later.txn.txnDate} is a separate payment`) }]))}>Separate payments</Button>
                            <Button size="sm" variant="secondary" onClick={() => setError(decide([{ kind: "duplicate", txnId: later.txn.id, decision: "exclude", userStatement: said(`${later.txn.description} on ${later.txn.txnDate} is the same payment`) }]))}>Same payment — leave out the later one</Button>
                          </>
                        ) : null;
                      })()}
                      {q.kind === "shared_suggestion" && v && <Button size="sm" variant="secondary" onClick={() => setError(decide([{ kind: "not_shared", txnId: v.txn.id, userStatement: said(`${v.txn.description} on ${v.txn.txnDate} was mine alone, not shared`) }]))}>Not shared</Button>}
                      {q.kind === "date" && v && <Button size="sm" variant="secondary" onClick={() => setError(decide([{ kind: "confirm_date", txnId: v.txn.id, userStatement: said(`${v.txn.txnDate} is the right date for ${v.txn.description}`) }]))}>Date is right</Button>}
                      {(q.kind === "housing_item" || q.kind === "housing_unmatched") && onGo && <Button size="sm" variant="secondary" onClick={() => onGo("questions", "mandatory:housing")}>Edit housing amounts</Button>}
                      {v && <Button size="sm" onClick={() => setEditing(v)}>Decide</Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      ))}
      {questions.length === 0 && <Card className="flex items-center gap-2 p-5 text-sm text-brand-800"><CheckCircle2 className="size-4" aria-hidden /> Every transaction is classified. Review them in the preview.</Card>}
      <ErrorNote message={error} />
      <Dialog open={!!editing} onClose={() => setEditing(null)} title={editing ? editing.txn.description : ""} wide>
        {editing && <TxnEditor view={views.find((v) => v.txn.id === editing.txn.id) ?? editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stages 6–8: preview, approval and revisions
// ---------------------------------------------------------------------------

function Rows({ rows, value, onEdit }: { rows: PreviewRow[]; value: (r: PreviewRow) => number; onEdit: (id: string) => void }) {
  const { ws } = useFinance();
  const cur = ws!.engine.profile.baseCurrency;
  if (!rows.length) return <p className="text-xs text-ink-muted">None.</p>;
  return (
    <ul className="divide-y divide-line text-sm">
      {rows.map((r) => (
        <li key={r.txnId} className="flex items-center justify-between gap-2 py-1.5" data-testid="preview-row">
          <button type="button" className="min-w-0 flex-1 text-left hover:underline" onClick={() => onEdit(r.txnId)}>
            <span className="block truncate">{r.description}</span>
            <span className="text-xs text-ink-muted">
              {fmtDate(r.date)}{r.dateSource === "posting" ? " · posting date" : r.dateSource === "assigned" ? " · assigned accounting date" : ""} · {r.account}
              {r.personalShareMinor != null && ` · original ${fmt(-(r.baseAmountMinor ?? 0), cur)}`}
            </span>
          </button>
          <LayerBadge layer={r.layer} />
          <Amount minor={value(r)} currency={cur} className="w-24 shrink-0 text-right sm:w-28" />
        </li>
      ))}
    </ul>
  );
}

export function PreviewStage({ month, onGo }: { month: string; onGo?: (step: "documents" | "sources" | "questions" | "classify" | "preview", questionId?: string) => void }) {
  const { ws, views, update } = useFinance();
  const [editing, setEditing] = useState<string | null>(null);
  // The review confirmation belongs to one preview: any change to the records makes it outdated.
  const [reviewedHash, setReviewedHash] = useState<string | null>(null);
  const [statement, setStatement] = useState(`Yes, I approve this complete preview for ${fmtMonth(month)} as final.`);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const closure = ws!.engine.closures[month];
  const p: Preview = useMemo(() => buildPreview(ws!, month), [ws, month]);
  const blockers = useMemo(() => approvalBlockers(ws!, month, p, views), [ws, month, p, views]);
  const reviewed = reviewedHash === p.hash;
  const outdated = reviewedHash !== null && !reviewed;
  const cur = p.currency;
  const m = (minor: number) => fmt(minor, cur);
  if (closure?.state === "approved") {
    const v = closure.versions.at(-1)!;
    return (
      <Card data-testid="approved-card">
        <CardHeader><div><CardTitle>{fmtMonth(month)} is approved (version {v.version})</CardTitle><CardDescription>Its records are official in the Overview, All Transactions and reports.</CardDescription></div></CardHeader>
        <CardContent className="space-y-3">
          <dl className="grid gap-2 text-sm sm:grid-cols-4">
            <div><dt className="text-ink-muted">Income</dt><dd className="figure font-semibold">{m(v.totals.incomeMinor)}</dd></div>
            <div><dt className="text-ink-muted">Personal expenditure</dt><dd className="figure font-semibold">{m(v.totals.expensesMinor)}</dd></div>
            <div><dt className="text-ink-muted">Net savings</dt><dd className="figure font-semibold">{m(v.totals.netSavingsMinor)}</dd></div>
            <div><dt className="text-ink-muted">Savings rate</dt><dd className="figure font-semibold">{v.totals.savingsRatePercent === null ? "—" : `${v.totals.savingsRatePercent.toFixed(2)}%`}</dd></div>
          </dl>
          <details>
            <summary className="cursor-pointer text-sm font-medium">Revise this month</summary>
            <div className="mt-2 space-y-2">
              <p className="text-xs text-ink-muted">A revision is a separate draft. Version {v.version} stays official everywhere until you approve the revision; cancelling it leaves version {v.version} untouched.</p>
              <Field label="Why are you revising it?"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <Button size="sm" variant="secondary" disabled={!reason.trim()} onClick={() => setError(update((w) => reopenMonthWithReason(w, month, reason.trim(), said(`please reopen ${fmtMonth(month)} for revision: ${reason.trim()}`))))}>Start a revision</Button>
            </div>
          </details>
          <ErrorNote message={error} />
        </CardContent>
      </Card>
    );
  }
  const section = (title: string, rows: PreviewRow[], value: (r: PreviewRow) => number, extra?: string) => (
    <div className="min-w-0">
      <h3 className="mb-1 text-sm font-semibold">{title}{extra ? <span className="ml-1 font-normal text-ink-muted">{extra}</span> : null}</h3>
      <Rows rows={rows} value={value} onEdit={setEditing} />
    </div>
  );
  return (
    <div className="space-y-4" data-testid="preview">
      {p.revision && (
        <Card className="border-caution-200 bg-caution-50 p-4 text-sm text-caution-800" data-testid="revision-banner">
          Draft revision of version {p.revision.fromVersion}: {p.revision.reason}. Version {p.revision.fromVersion} remains official (income {m(p.revision.official.incomeMinor)}, expenditure {m(p.revision.official.expensesMinor)}) until you approve this revision.
          <div className="mt-2"><Button size="sm" variant="secondary" onClick={() => setError(update((w) => cancelRevisionWithReason(w, month, said(`cancel the revision of ${fmtMonth(month)} and keep the approved version`))))}>Cancel the revision</Button></div>
        </Card>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Income", p.totals.incomeMinor, "preview-income"], ["Personal expenditure", p.totals.expensesMinor, "preview-expenses"], ["Net savings", p.totals.netSavingsMinor, "preview-net"]].map(([l, v, id]) => (
          <Card key={l as string} className="p-4"><p className="text-[13px] text-ink-muted">{l}</p><p className="figure mt-1 text-xl font-semibold" data-testid={id as string}>{m(v as number)}</p></Card>
        ))}
        <Card className="p-4"><p className="text-[13px] text-ink-muted">Savings rate</p><p className="figure mt-1 text-xl font-semibold" data-testid="preview-rate">{p.totals.savingsRatePercent === null ? "—" : `${p.totals.savingsRatePercent.toFixed(2)}%`}</p></Card>
      </div>
      <Card>
        <CardHeader><CardTitle>Expenses by category</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <ul className="grid gap-1 text-sm sm:grid-cols-2" data-testid="category-totals">
            {p.categoryTotals.map((c) => (
              <li key={c.categoryId} className="flex justify-between rounded-lg bg-surface-muted px-3 py-1.5"><span>{c.name}{c.subcategories.length ? <span className="text-xs text-ink-muted"> (incl. {c.subcategories.map((x) => x.name).join(", ")})</span> : null}</span><span className="figure">{m(c.totalMinor)}</span></li>
            ))}
          </ul>
          {p.expensesByCategory.map((c) => <div key={c.categoryId} className="min-w-0">{section(`${c.name} — ${m(c.totalMinor)}`, c.rows, (r) => r.expenseMinor, c.reportsUnder !== c.name ? `(in ${c.reportsUnder})` : undefined)}</div>)}
        </CardContent>
      </Card>
      <Card>
        <CardContent className="grid gap-5 pt-5 lg:grid-cols-2">
          {section(`Income — ${m(p.totals.incomeMinor)}`, p.income, (r) => r.incomeMinor)}
          {section(`Other Entries – Received — ${m(p.totals.otherEntriesReceivedMinor)}`, p.otherReceived, (r) => r.otherReceivedMinor || r.reportedReceivedMinor)}
          {section(`Other Entries – Sent — ${m(p.totals.otherEntriesSentMinor)}`, p.otherSent, (r) => r.otherSentMinor || r.reportedSentMinor, p.totals.reportedSentMinor ? `(${m(p.totals.reportedSentMinor)} also counted as expenses, once)` : undefined)}
          {section(`Other Entries – Credits (rewards) — ${m(p.totals.rewardsMinor)}`, p.rewards, (r) => r.rewardsMinor)}
          {section(`Investments — net ${m(p.investments.netMinor)}`, [...p.investments.contributions, ...p.investments.withdrawals], (r) => r.investmentMinor)}
          {section("Transfers between your own accounts and card repayments (not counted)", p.neutral, (r) => r.baseAmountMinor ?? 0)}
        </CardContent>
      </Card>
      {p.personalShares.length > 0 && (
        <Card>
          <CardHeader><div><CardTitle>Personal amounts</CardTitle><CardDescription>Only your confirmed amount counts. No money owed is recorded.</CardDescription></div></CardHeader>
          <CardContent><ul className="divide-y divide-line text-sm">{p.personalShares.map((x) => <li key={x.txnId} className="flex justify-between gap-2 py-1.5"><span className="min-w-0 truncate">{x.description} <span className="text-xs text-ink-muted">· {x.reason}</span></span><span className="figure whitespace-nowrap">{m(x.originalMinor)} → {m(x.personalMinor)}</span></li>)}</ul></CardContent>
        </Card>
      )}
      <Card>
        <CardHeader><CardTitle>Left out, with reasons</CardTitle></CardHeader>
        <CardContent><ul className="divide-y divide-line text-sm">{p.exclusions.length ? p.exclusions.map((r) => <li key={r.txnId} className="py-1.5"><button type="button" className="text-left hover:underline" onClick={() => setEditing(r.txnId)}>{r.description} · {r.originalAmount} {r.originalCurrency}</button><p className="text-xs text-ink-muted">{r.reason}</p></li>) : <li className="text-xs text-ink-muted">Nothing excluded.</li>}</ul></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Checks</CardTitle></CardHeader>
        <CardContent>
          <ul className="space-y-1 text-sm" data-testid="validation">
            {p.validation.map((v) => <li key={v.check} className="flex items-start gap-2">{v.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-brand-700" aria-label="pass" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-negative-600" aria-label="fail" />}<span>{plain(v.check)}</span></li>)}
          </ul>
          {p.validation.filter((v) => !v.ok).map((v) => <p key={v.check} className="mt-1 text-xs text-negative-600" data-testid="failed-check">{plain(v.check)}: expected {v.unit === "money" ? m(Number(v.expected)) : v.expected}, actual {v.unit === "money" ? m(Number(v.actual)) : v.actual}.</p>)}
          {blockers.length > 0 && (
            <div className="mt-3 space-y-2" data-testid="open-items">
              <p className="text-sm font-medium text-caution-800">Still open before approval ({blockers.length}) — each with what to do:</p>
              <BlockerList month={month} blockers={blockers.map((b) => ({ ...b, title: plain(b.title.replace("The user has not yet confirmed", "You have not yet confirmed")) }))} onGo={onGo} />
            </div>
          )}
        </CardContent>
      </Card>
      <Card data-testid="approval">
        <CardHeader><div><CardTitle>Approve {fmtMonth(month)}</CardTitle><CardDescription>Approval makes this preview your official record. Only you can approve — never AI. Preview reference {p.hash}.</CardDescription></div></CardHeader>
        <CardContent className="space-y-3">
          {outdated && <p className="rounded-lg bg-caution-50 px-3 py-2 text-xs text-caution-800" data-testid="preview-outdated">The records changed after you reviewed the preview. It has been recalculated above — review it again before approving.</p>}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={reviewed} onChange={(e) => setReviewedHash(e.target.checked ? p.hash : null)} /> I have reviewed the complete preview above.</label>
          <Field label="Your approval"><Input aria-label="Approval statement" value={statement} onChange={(e) => setStatement(e.target.value)} /></Field>
          <Button disabled={!p.readyForApproval || blockers.length > 0 || !reviewed} onClick={() => setError(update((w) => { const fresh = buildPreview(w, month); if (fresh.hash !== p.hash) throw new Error("The records changed since this preview. Review the updated preview."); return approveMonthFromPreview(recordPreview(w, fresh), month, { previewHash: fresh.hash, userStatement: statement }); }))}>
            Approve {fmtMonth(month)}
          </Button>
          {(!p.readyForApproval || blockers.length > 0) && <p className="text-xs text-ink-muted" data-testid="approval-disabled">Approval is available once the {blockers.length || ""} open item(s) listed under Checks are resolved. Your decisions so far are kept.</p>}
          <ErrorNote message={error} />
        </CardContent>
      </Card>
      <Dialog open={!!editing} onClose={() => setEditing(null)} title="Edit transaction" wide>
        {editing && views.find((v) => v.txn.id === editing) && <TxnEditor view={views.find((v) => v.txn.id === editing)!} onDone={() => setEditing(null)} />}
      </Dialog>
    </div>
  );
}

