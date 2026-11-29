"use client";

import { Bot, Download, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { MonthBars } from "@/components/finance/charts";
import { Amount, EmptyState, Stat } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import { aiInsights, describeAiResult, RemoteAiRunner } from "@/lib/ai";
import { buildDemoInsightsContext } from "@/lib/app/demo-ledger";
import { describeDiagnostics, insightFigures, insightsContextFromModel } from "@/lib/app/insights-context";
import { overviewModel, type OverviewFilter } from "@/lib/app/overview";
import { DEMO_DATASET } from "@/lib/app/state";
import { fmt, fmtMonth } from "@/lib/format";
import { buildConsolidatedWorkbook, buildOfficialModel, validateConsolidatedWorkbook } from "@/lib/reconciliation";

const INCOME = "var(--color-brand-600)";
const EXPENSE = "var(--color-expense)";

function download(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function OverviewScreen() {
  const { ws, demo, ai, aiCode } = useFinance();
  const [f, setF] = useState<OverviewFilter>({ period: "lifetime" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // AI insights are bound to the exact approved context they were made for (figures, filters, ledger versions).
  const [aiItems, setAiItems] = useState<{ key: string; badge: string; label: string; items: { title: string; observation: string; action: string | null; figures: string[]; type: string }[] } | null>(null);
  const [aiNote, setAiNote] = useState<{ key: string; text: string } | null>(null);
  const model = useMemo(() => (ws ? overviewModel(ws, f) : null), [ws, f]);
  if (!ws || !model) return null;
  const cur = model.currency;
  const T = model.totals;
  const years = [...new Set(model.approvedMonths.map((m) => m.slice(0, 4)))];
  const ctx = insightsContextFromModel(model, f);
  // Outdated insights (another filter, period or approved ledger version) are hidden and never exported.
  const currentAi = aiItems && aiItems.key === ctx.key ? aiItems : null;
  const currentNote = aiNote && aiNote.key === ctx.key ? aiNote.text : null;
  const safe = ws.engine.profile.id.replace(/[^a-z0-9-]/gi, "-");

  if (model.approvedMonths.length === 0) {
    return (
      <>
        <PageHeader title="Overview" description="Your approved finances at a glance." />
        <EmptyState title="No approved months yet" action={<Link href="/reconcile" className="inline-flex h-10 items-center rounded-lg bg-brand-700 px-4 text-sm font-medium text-white hover:bg-brand-800">Go to Monthly Reconciliation</Link>}>
          The Overview shows only months you have reviewed and approved, so every figure is official.{model.draftMonths.length ? ` In progress: ${model.draftMonths.map((m) => fmtMonth(m)).join(", ")}.` : " Start by reconciling your first month."}
        </EmptyState>
      </>
    );
  }
  const excel = async () => {
    setBusy("excel");
    setError(null);
    try {
      const official = buildOfficialModel(ws);
      const bytes = await buildConsolidatedWorkbook(ws, official);
      const checks = await validateConsolidatedWorkbook(bytes, official);
      const bad = checks.filter((c) => !c.ok);
      if (bad.length) throw new Error(`The workbook failed ${bad.length} check(s): ${bad[0].check}. Nothing was downloaded.`);
      download(bytes, `MoneyBhai-${safe}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The workbook could not be built.");
    }
    setBusy(null);
  };
  const pdf = async () => {
    setBusy("pdf");
    setError(null);
    try {
      const { buildPdfReport } = await import("@/lib/reports/pdf");
      const insights = [...model.insights.map((x) => ({ ...x, source: "Calculated by MoneyBhai (no AI)" })), ...(currentAi?.items ?? []).map((x) => ({ title: x.title, text: `${x.observation}${x.figures.length ? ` Figures (verified by MoneyBhai): ${x.figures.join("; ")}.` : ""}${x.action ? ` Suggested action: ${x.action}` : ""}`, source: currentAi!.label }))];
      download(await buildPdfReport({ profileName: ws.engine.profile.name, generatedAt: new Date().toISOString(), model, insights }), `MoneyBhai-${safe}-report.pdf`, "application/pdf");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The PDF could not be built.");
    }
    setBusy(null);
  };
  const maxCat = Math.max(1, ...model.categories.map((c) => c.totalMinor));
  return (
    <>
      <PageHeader title="Overview" description={`${model.periodLabel} · approved figures only${model.draftMonths.length ? ` · not yet approved: ${model.draftMonths.map((m) => fmtMonth(m, "short")).join(", ")}` : ""}`}>
        <Button variant="secondary" onClick={excel} disabled={!!busy} data-testid="download-excel">{busy === "excel" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FileSpreadsheet className="size-4" aria-hidden />} Excel workbook</Button>
        <Button variant="secondary" onClick={pdf} disabled={!!busy} data-testid="download-pdf">{busy === "pdf" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FileText className="size-4" aria-hidden />} PDF report</Button>
      </PageHeader>
      <ErrorNote message={error} />
      <p className="-mt-3 mb-3 text-xs text-ink-muted">Downloads use MoneyBhai&apos;s standard workbook and report format (an imported workbook&apos;s own layout is not reproduced; it is never changed).</p>
      {model.revisionMonths.length > 0 && <p className="mb-3 rounded-lg bg-caution-50 px-3 py-2 text-sm text-caution-800">Revision in progress for {model.revisionMonths.map((m) => fmtMonth(m)).join(", ")} — the approved version is shown until you approve the revision.</p>}
      <Card className="mb-4">
        <CardContent className="grid gap-2 pt-4 sm:grid-cols-5">
          <Field label="Period"><Select aria-label="Period" value={f.period} onChange={(e) => setF({ ...f, period: e.target.value as OverviewFilter["period"], month: model.approvedMonths.at(-1), year: years.at(-1) })}><option value="lifetime">Lifetime</option><option value="year">Year</option><option value="month">Month</option><option value="range">Custom range</option></Select></Field>
          {f.period === "month" && <Field label="Month"><Select aria-label="Overview month" value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })}>{model.approvedMonths.map((m) => <option key={m} value={m}>{fmtMonth(m)}</option>)}</Select></Field>}
          {f.period === "year" && <Field label="Year"><Select value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })}>{years.map((y) => <option key={y}>{y}</option>)}</Select></Field>}
          {f.period === "range" && <><Field label="From"><Input type="month" value={f.from ?? ""} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field><Field label="To"><Input type="month" value={f.to ?? ""} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field></>}
          <Field label="Account"><Select aria-label="Account filter" value={f.accountId ?? ""} onChange={(e) => setF({ ...f, accountId: e.target.value || undefined })}><option value="">All accounts</option>{ws.engine.accounts.map((a) => <option key={a.id} value={a.id}>{a.alias}</option>)}</Select></Field>
          <Field label="Category"><Select aria-label="Category filter" value={f.categoryId ?? ""} onChange={(e) => setF({ ...f, categoryId: e.target.value || undefined })}><option value="">All categories</option>{ws.engine.categories.filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        </CardContent>
      </Card>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="kpis">
        <Stat label="Total income" value={fmt(T.incomeMinor, cur)} testId="kpi-income" />
        <Stat label="Personal expenditure" value={fmt(T.expensesMinor, cur)} testId="kpi-expenses" />
        <Stat label="Net savings" value={fmt(T.netSavingsMinor, cur)} testId="kpi-net" />
        <Stat label="Savings rate" value={T.savingsRatePercent === null ? "—" : `${T.savingsRatePercent.toFixed(2)}%`} testId="kpi-rate" />
        <Stat label="Investments (net)" value={fmt(T.investmentsMinor, cur)} testId="kpi-investments" />
        <Stat label="Transfers between your accounts" value={fmt(model.transfersMinor, cur)} sub="Not income or spending" />
        <Stat label="Money sent" value={fmt(T.otherEntriesSentMinor ?? T.otherSentMinor, cur)} testId="kpi-sent" sub={T.reportedSentMinor ? `${fmt(T.reportedSentMinor, cur)} also counted as expenses, once` : undefined} />
        <Stat label="Money received · other credits" value={fmt(T.otherEntriesReceivedMinor ?? T.otherReceivedMinor, cur)} testId="kpi-received" sub={`Credits (rewards): ${fmt(T.rewardsMinor, cur)}`} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader><CardTitle>Income and expenditure by month</CardTitle></CardHeader>
          <CardContent><MonthBars months={model.months.map((m) => m.month)} bases={model.months.map(() => "approved")} series={[{ key: "income", label: "Income", color: INCOME, values: model.months.map((m) => m.totals.incomeMinor) }, { key: "expenses", label: "Expenditure", color: EXPENSE, values: model.months.map((m) => m.totals.expensesMinor) }]} line={{ label: "Net savings", color: "var(--color-ink)", values: model.months.map((m) => m.totals.netSavingsMinor) }} currency={cur} label="Monthly income, expenditure and net savings" /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Where the money went</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-2" data-testid="overview-categories">
              {model.categories.map((c) => (
                <li key={c.id} className="text-sm">
                  <div className="flex justify-between"><span>{c.name}</span><Amount minor={c.totalMinor} currency={cur} /></div>
                  <div className="mt-1 h-2 rounded-full bg-surface-muted"><div className="h-2 rounded-full" style={{ width: `${Math.max(0, (c.totalMinor / maxCat) * 100)}%`, background: EXPENSE }} /></div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Cumulative savings</CardTitle></CardHeader>
          <CardContent><MonthBars months={model.months.map((m) => m.month)} bases={model.months.map(() => "approved")} series={[{ key: "net", label: "Net savings", color: INCOME, values: model.months.map((m) => m.totals.netSavingsMinor) }]} line={{ label: "Cumulative", color: "var(--color-ink)", values: model.months.map((m) => m.cumulativeSavingsMinor) }} currency={cur} label="Monthly and cumulative net savings" /></CardContent>
        </Card>
        <Card>
          <CardHeader><div><CardTitle>Insights</CardTitle><CardDescription>Calculated by MoneyBhai from your approved figures — no AI.</CardDescription></div></CardHeader>
          <CardContent className="space-y-2">
            {model.insights.map((x) => <p key={x.title} className="text-sm"><Badge className="mr-2">Calculated</Badge><strong>{x.title}:</strong> {x.text}</p>)}
            {demo && ai?.configured && (
              <>
                <Button size="sm" variant="secondary" onClick={async () => {
                  const at = ctx;
                  const request = buildDemoInsightsContext(ws, DEMO_DATASET, f);
                  if (!request.ok || request.local.hash !== at.hash) {
                    setAiItems(null);
                    setAiNote({ key: at.key, text: `AI insights are not offered for this view: ${request.ok ? "its figures changed." : request.reason} The calculated insights above use your approved figures.` });
                    return;
                  }
                  const out = await aiInsights(new RemoteAiRunner({ accessCode: aiCode }), ws, { kind: "approved_synthetic", datasetId: DEMO_DATASET.id }, f, request.context);
                  const r = describeAiResult(out);
                  if (r.usable && r.data && r.data.contextHash === at.hash) {
                    const items = r.data.insights.map((x) => ({ title: x.title, observation: x.observation, action: x.action, type: x.type, figures: insightFigures(x.metricIds, at.metrics, at.currency) }));
                    const d = r.data.diagnostics;
                    const why = describeDiagnostics(d);
                    setAiItems(items.length ? { key: at.key, badge: r.badge, label: r.label, items } : null);
                    setAiNote({
                      key: at.key,
                      text: items.length
                        ? `${r.label}. Grounded in this view's approved figures (${at.period}); every figure is inserted by MoneyBhai.${why ? ` ${d.received - d.kept} of ${d.received} AI insight(s) were not shown: ${why}.` : ""}`
                        : `${r.label} responded, but none of its ${d.received} insight(s) passed MoneyBhai's checks${why ? ` (${why})` : ""}. No AI insight is shown; the calculated insights above use your approved figures.`,
                    });
                  } else {
                    setAiItems(null);
                    setAiNote({ key: at.key, text: `${r.label}. The calculated insights above use your approved figures.` });
                  }
                }}><Bot className="size-4" aria-hidden /> Ask AI for more insights</Button>
                {currentNote && <p className="text-xs text-ink-muted" data-testid="ai-insights-note">{currentNote}</p>}
                {currentAi?.items.map((x, n) => (
                  <div key={`${n}-${x.title}`} className="space-y-1 rounded-lg border border-caution-200 p-2 text-sm" data-testid="ai-insight" data-type={x.type}>
                    <p><Badge tone="caution" className="mr-2">{currentAi.badge}</Badge><strong>{x.title}:</strong> {x.observation}</p>
                    {x.figures.length > 0 && <p className="text-xs text-ink-muted" data-testid="ai-insight-figures">Figures (verified by MoneyBhai): {x.figures.join(" · ")}</p>}
                    {x.action && <p className="text-xs"><strong>Suggested action:</strong> {x.action}</p>}
                  </div>
                ))}
              </>
            )}
          </CardContent>
        </Card>
      </div>
      <Card className="mt-4">
        <CardHeader><CardTitle>Category by month</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm" data-testid="category-matrix">
            <thead><tr className="text-left text-xs text-ink-muted"><th className="py-1 pr-3">Category</th>{model.matrix.months.map((m) => <th key={m} className="py-1 pr-3 text-right">{fmtMonth(m, "short")}</th>)}<th className="py-1 text-right">Total</th></tr></thead>
            <tbody>{model.matrix.rows.map((r) => <tr key={r.id} className="border-t border-line"><td className="py-1 pr-3">{r.name}</td>{r.cells.map((c, i) => <td key={i} className="figure py-1 pr-3 text-right">{fmt(c, cur)}</td>)}<td className="figure py-1 text-right font-medium">{fmt(r.totalMinor, cur)}</td></tr>)}</tbody>
          </table>
          {model.comparison && (
            <p className="mt-3 text-xs text-ink-muted">Compared with {fmtMonth(model.comparison.from)}: {model.comparison.rows.filter((r) => r.changeMinor !== 0).map((r) => `${r.name} ${r.changeMinor > 0 ? "+" : "−"}${fmt(Math.abs(r.changeMinor), cur)}`).join(" · ") || "no change by category"}.</p>
          )}
        </CardContent>
      </Card>
      <p className="mt-3 flex items-center gap-1 text-xs text-ink-muted"><Download className="size-3" aria-hidden /> Downloads use the same approved ledger ({model.validationOk ? `all ${model.validationCount} checks passed` : "validation failed"}).</p>
    </>
  );
}
