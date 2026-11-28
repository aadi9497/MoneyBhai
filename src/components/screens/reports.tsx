"use client";

import { CheckCircle2, FileSpreadsheet, FileText, Laptop, Loader2, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { Amount, LoadingState } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote } from "@/components/ui/field";
import { buildReportModel } from "@/lib/reports/model";
import { fmtMonth } from "@/lib/format";

function download(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReportsScreen() {
  const { ready, state, views } = useFinance();
  const [busy, setBusy] = useState<"xlsx" | "pdf" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Display model only (its timestamp is not shown); files get a fresh model when generated.
  const model = useMemo(() => buildReportModel(state, views, new Date(0)), [state, views]);

  if (!ready) return <LoadingState />;
  const currency = model.currency;
  const passed = model.validation.filter((v) => v.ok).length;
  const allOk = passed === model.validation.length;
  const hasData = model.months.length > 0;

  async function generate(kind: "xlsx" | "pdf") {
    const base = `moneybhai-${state.profile.id}-${new Date().toISOString().slice(0, 10)}`;
    setBusy(kind);
    setError(null);
    setDone(null);
    try {
      const fresh = buildReportModel(state, views);
      if (!fresh.validation.every((v) => v.ok)) throw new Error("Validation failed — the report was not generated. See the checks below.");
      if (kind === "xlsx") {
        const { buildExcelWorkbook } = await import("@/lib/reports/excel");
        download(await buildExcelWorkbook(fresh), `${base}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        setDone(`${base}.xlsx`);
      } else {
        const { buildPdfReport } = await import("@/lib/reports/pdf");
        download(await buildPdfReport(fresh), `${base}.pdf`, "application/pdf");
        setDone(`${base}.pdf`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not generate the report.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Reports" description="Download your consolidated Excel workbook and PDF BI report. Both contain approved months only." />

      <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900">
        <Laptop className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>Reports are generated in this browser from your local records and saved straight to your device. Nothing is uploaded or emailed.</p>
      </div>

      {!hasData ? (
        <Card className="p-6 text-sm text-ink-muted">No approved months yet. Approve a month in the Review Centre (or import a historical workbook) to generate reports.</Card>
      ) : (
        <>
          <section className="mb-4 grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <FileSpreadsheet className="size-4 text-brand-700" aria-hidden /> Excel workbook
                  </CardTitle>
                  <CardDescription className="mt-1">
                    Summary · Category Matrix · Master Data · Income · Other Entries · Outstanding Money · Bills &amp; Obligations · Assumptions &amp; Rules · {model.expensesByMonth.length} monthly expense sheets
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                <Button onClick={() => generate("xlsx")} disabled={busy !== null || !allOk}>
                  {busy === "xlsx" && <Loader2 className="size-4 animate-spin" aria-hidden />} Download Excel (.xlsx)
                </Button>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <FileText className="size-4 text-brand-700" aria-hidden /> PDF BI report
                  </CardTitle>
                  <CardDescription className="mt-1">KPIs, income vs expenses, savings trends, category breakdown and matrix, investments, outstanding money and validation.</CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                <Button onClick={() => generate("pdf")} disabled={busy !== null || !allOk}>
                  {busy === "pdf" && <Loader2 className="size-4 animate-spin" aria-hidden />} Download PDF report
                </Button>
              </CardContent>
            </Card>
          </section>
          <ErrorNote message={error} />
          {done && (
            <p className="mb-4 flex items-center gap-2 text-sm text-brand-800" role="status">
              <CheckCircle2 className="size-4" aria-hidden /> Downloaded {done}.
            </p>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle>What the reports contain</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                <p className="flex justify-between"><span className="text-ink-muted">Approved months</span><span data-testid="report-months">{model.months.length} ({fmtMonth(model.months[0].month, "short")} – {fmtMonth(model.months.at(-1)!.month, "short")})</span></p>
                <p className="flex justify-between"><span className="text-ink-muted">Transactions</span><span className="figure">{model.ledger.length}</span></p>
                <p className="flex justify-between"><span className="text-ink-muted">Income</span><Amount minor={model.lifetime.incomeMinor} currency={currency} /></p>
                <p className="flex justify-between"><span className="text-ink-muted">Expenses</span><Amount minor={model.lifetime.expensesMinor} currency={currency} /></p>
                <p className="flex justify-between"><span className="text-ink-muted">Net savings</span><Amount minor={model.lifetime.netSavingsMinor} currency={currency} /></p>
                <p className="flex justify-between"><span className="text-ink-muted">Investments</span><Amount minor={model.lifetime.investmentsMinor} currency={currency} /></p>
                {model.draftMonths.length > 0 && (
                  <p className="pt-2 text-xs text-caution-800">Not included (draft): {model.draftMonths.map((m) => fmtMonth(m, "short")).join(", ")}. Approve them to include them.</p>
                )}
              </CardContent>
            </Card>
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Validation</CardTitle>
                <Badge tone={allOk ? "brand" : "caution"} data-testid="validation-status">
                  {passed} / {model.validation.length} checks passed
                </Badge>
              </CardHeader>
              <CardContent>
                <p className="mb-2 text-sm text-ink-muted">Every total in both reports is recomputed from the approved master ledger and must match exactly before a file is generated.</p>
                <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
                  {model.validation.map((v) => (
                    <li key={v.check} className="flex items-start gap-2">
                      {v.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-brand-700" aria-label="Passed" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-negative-600" aria-label="Failed" />}
                      <span className="min-w-0 flex-1">{v.check}</span>
                      {v.unit === "count" ? <span className="figure text-ink-muted">{v.actualMinor}</span> : <Amount minor={v.actualMinor} currency={currency} className="text-ink-muted" />}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
