"use client";

import { CheckCircle2, Circle, CircleDot } from "lucide-react";
import { useState } from "react";
import { DocumentIntake } from "@/components/reconcile/documents";
import { ClassifyStage, PreviewStage, QuestionsStage, SourcesStage } from "@/components/reconcile/stages";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Field, Input } from "@/components/ui/field";
import { workflowState } from "@/lib/ai";
import { currentMonth } from "@/lib/app/state";
import { fmtMonth } from "@/lib/format";
import { ensureMonth, gateStatus } from "@/lib/reconciliation";
import { cn } from "@/lib/utils";

const STEPS = [
  { id: "documents", title: "Documents" },
  { id: "sources", title: "Sources" },
  { id: "questions", title: "Questions" },
  { id: "classify", title: "Transactions" },
  { id: "preview", title: "Preview & approve" },
] as const;
type StepId = (typeof STEPS)[number]["id"];

export function ReconcileScreen() {
  const { ws, month, setMonth, update, focus } = useFinance();
  const sessions = ws ? Object.keys(ws.months).sort().reverse() : [];
  const active = month && ws?.months[month] ? month : (sessions[0] ?? null);
  const [pick, setPick] = useState(currentMonth());
  // The step is chosen once when a month is opened and then changes only when the user moves.
  const [step, setStep] = useState<{ month: string; id: StepId } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [questionFocus, setQuestionFocus] = useState<string | null>(null);
  const [consumed, setConsumed] = useState<typeof focus>(null);

  const progress = (() => {
    if (!ws || !active) return null;
    const g = gateStatus(ws, active);
    const w = workflowState(ws, active);
    const s = ws.months[active];
    const hasDocs = ws.engine.transactions.some((t) => t.txnDate.startsWith(active)) || Object.values(s.inventory).some((i) => i.status === "no_activity");
    const mandatoryOpen = g.clarifications.unanswered.length;
    const done: Record<StepId, boolean> = { documents: hasDocs, sources: g.sources.ok, questions: !!s.sourceGate && mandatoryOpen === 0, classify: g.clarifications.generated.length === 0 && hasDocs, preview: w.step === "approved" };
    const next = STEPS.find((x) => !done[x.id])?.id ?? "preview";
    return { done, next, w };
  })();

  // A blocker elsewhere (e.g. the historical review) can ask for a step; otherwise the next open step is shown.
  if (active && focus && focus !== consumed && focus.month === active && STEPS.some((x) => x.id === focus.step)) {
    setConsumed(focus);
    setStep({ month: active, id: focus.step as StepId });
    setQuestionFocus(focus.questionId ?? null);
  } else if (active && progress && step?.month !== active) setStep({ month: active, id: progress.next });
  if (!ws) return null;
  const current = step?.month === active ? step.id : (progress?.next ?? "documents");
  const go = (id: StepId, questionId?: string) => {
    setStep({ month: active!, id });
    setQuestionFocus(questionId ?? null);
  };
  return (
    <>
      <PageHeader title="Monthly Reconciliation" description="Bring in this month's statements, confirm they are complete, answer what only you know, review every figure and approve.">
        <div className="flex items-end gap-2">
          <Field label="Month"><Input type="month" aria-label="Month to reconcile" value={pick} onChange={(e) => setPick(e.target.value)} /></Field>
          <Button onClick={() => { const err = update((w) => ensureMonth(w, pick)); setError(err); if (!err) { setMonth(pick); setStep(null); } }}>{ws.months[pick] ? "Open" : "Start month"}</Button>
        </div>
      </PageHeader>
      <ErrorNote message={error} />
      {sessions.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2" aria-label="Months">
          {sessions.map((m) => {
            const approved = ws.engine.closures[m]?.state === "approved";
            const revising = ws.engine.closures[m]?.state === "reopened";
            return (
              <button key={m} type="button" onClick={() => { setMonth(m); setStep(null); }} className={cn("rounded-lg border px-3 py-1.5 text-sm", m === active ? "border-brand-600 bg-brand-50 font-medium" : "border-line bg-surface hover:bg-surface-muted")}>
                {fmtMonth(m)} {approved ? <Badge tone="brand" className="ml-1">Approved</Badge> : revising ? <Badge tone="caution" className="ml-1">Revision</Badge> : <Badge className="ml-1">Draft</Badge>}
              </button>
            );
          })}
        </div>
      )}
      {!active || !progress ? (
        <Card><CardContent className="pt-5 text-sm">Choose a month above and press “Start month”.</CardContent></Card>
      ) : (
        <>
          <ol className="mb-4 grid grid-cols-5 gap-1" aria-label="Reconciliation progress">
            {STEPS.map((x, i) => {
              const done = progress.done[x.id];
              const isCurrent = x.id === current;
              const Icon = done ? CheckCircle2 : isCurrent ? CircleDot : Circle;
              return (
                <li key={x.id}>
                  <button type="button" onClick={() => go(x.id)} aria-current={isCurrent ? "step" : undefined} data-testid={`step-${x.id}`} data-done={done} className={cn("flex w-full flex-col items-center gap-1 rounded-lg px-1 py-2 text-center text-[11px] sm:flex-row sm:text-sm", isCurrent ? "bg-brand-50 font-medium text-brand-800" : "text-ink-muted hover:bg-surface-muted")}>
                    <Icon className={cn("size-4 shrink-0", done ? "text-brand-700" : "")} aria-hidden />
                    <span>{i + 1}. {x.title}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          <h2 className="mb-3 text-lg font-semibold">{fmtMonth(active)} · {STEPS.find((x) => x.id === current)!.title}</h2>
          {current === "documents" && <DocumentIntake key={active} month={active} />}
          {current === "sources" && <SourcesStage key={active} month={active} />}
          {current === "questions" && <QuestionsStage key={`${active}-${questionFocus ?? ""}`} month={active} focus={questionFocus} onGo={go} />}
          {current === "classify" && <ClassifyStage key={active} month={active} onGo={go} />}
          {current === "preview" && <PreviewStage key={active} month={active} onGo={go} />}
          <div className="mt-4 flex justify-between">
            <Button variant="ghost" disabled={current === "documents"} onClick={() => go(STEPS[Math.max(0, STEPS.findIndex((x) => x.id === current) - 1)].id)}>Back</Button>
            <Button variant="secondary" disabled={current === "preview"} onClick={() => go(STEPS[Math.min(STEPS.length - 1, STEPS.findIndex((x) => x.id === current) + 1)].id)}>Next step</Button>
          </div>
        </>
      )}
    </>
  );
}
