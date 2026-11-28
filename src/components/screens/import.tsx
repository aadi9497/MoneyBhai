"use client";

import { CheckCircle2, FileUp, Laptop, Loader2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Amount, LoadingState } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Field, Select } from "@/components/ui/field";
import { STATEMENT_DATE_FORMATS, type StatementDateFormat } from "@/lib/dates";
import { importStatement, type ImportOutcome } from "@/lib/finance/actions";
import { HistoricalImport } from "@/components/finance/historical-import";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { applyMapping, MAX_CSV_BYTES, parseCsvText, suggestMapping } from "@/lib/finance/csv";
import { looksTabular, MAX_XLSX_BYTES, sheetRows, type SheetRows } from "@/lib/finance/workbook";
import { sha256Hex } from "@/lib/finance/ids";
import { SAMPLE_STATEMENTS } from "@/lib/finance/state";
import type { ColumnMapping } from "@/lib/finance/types";
import { fmtDate, fmtMonth } from "@/lib/format";

/** Synthetic Excel statement: the October card statement as .xlsx (same rows as the CSV, plus a Total row). */
const XLSX_SAMPLES = [{ profileId: "demo-sam", accountId: "demo-card", file: "rewards-card-2026-10.xlsx", label: "Rewards Credit Card · Oct 2026 (Excel)" }];

interface LoadedFile {
  name: string;
  origin: "csv" | "xlsx";
  rows: string[][];
  summaryRowIndices: Set<number>;
  /** Excel only: every sheet, and the one being imported. */
  sheets: SheetRows[];
  sheetName: string | null;
  fileHash: string;
  fingerprint: string;
  warnings: string[];
  dateCandidates: StatementDateFormat[];
}

export function ImportScreen() {
  const [mode, setMode] = useState<"statement" | "history">(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mode") === "history" ? "history" : "statement"));
  const { ready } = useFinance();
  if (!ready) return <LoadingState />;
  return (
    <>
      <PageHeader title="Import Statements" description="Bring in CSV or Excel statements and historical workbooks. Each file is read in this browser; the original file is never uploaded." />
      <div className="mb-4 flex gap-1 rounded-lg bg-surface-muted p-1 text-sm sm:w-fit" role="tablist" aria-label="Import type">
        {(
          [
            ["statement", "Statement (CSV or Excel)"],
            ["history", "Historical workbook (Excel)"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={mode === id} onClick={() => setMode(id)} className={`flex-1 rounded-md px-3 py-1.5 font-medium sm:flex-none ${mode === id ? "bg-surface shadow-sm" : "text-ink-muted"}`}>
            {label}
          </button>
        ))}
      </div>
      {mode === "history" ? <HistoricalImport /> : <StatementImport />}
    </>
  );
}

function StatementImport() {
  const { state, commit } = useFinance();
  const accounts = state.accounts.filter((a) => !a.archived);
  const [accountId, setAccountId] = useState("");
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [dateConfirmed, setDateConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<(ImportOutcome & { fileName: string }) | null>(null);

  const account = accounts.find((a) => a.id === accountId) ?? null;
  const samples = [...SAMPLE_STATEMENTS, ...XLSX_SAMPLES].filter((s) => s.profileId === state.profile.id);
  const preview = file && mapping && account ? applyMapping(file.rows, mapping, account.currency, { summaryRowIndices: file.summaryRowIndices }) : null;

  async function load(name: string, data: { text: string } | { bytes: ArrayBuffer }, forAccountId: string, sheetName?: string, known?: Pick<LoadedFile, "sheets" | "fileHash">) {
    setError(null);
    setOutcome(null);
    try {
      const target = accounts.find((a) => a.id === forAccountId);
      if (!target) throw new Error("Choose the account this statement belongs to.");
      let loaded: Omit<LoadedFile, "fingerprint" | "warnings" | "dateCandidates">;
      if ("text" in data) {
        loaded = { name, origin: "csv", rows: parseCsvText(data.text).rows, summaryRowIndices: new Set(), sheets: [], sheetName: null, fileHash: await sha256Hex(data.text) };
      } else {
        if (data.bytes.byteLength > MAX_XLSX_BYTES) throw new Error("This file is larger than 10 MB.");
        const sheets = known?.sheets ?? (await readWorkbook(data.bytes)).map(sheetRows);
        const sheet = sheets.find((s) => s.name === sheetName) ?? sheets.find((s) => looksTabular(s.rows)) ?? sheets[0];
        if (!sheet || sheet.rows.length === 0) throw new Error("The workbook has no rows.");
        loaded = { name, origin: "xlsx", rows: sheet.rows, summaryRowIndices: sheet.summaryRowIndices, sheets, sheetName: sheet.name, fileHash: known?.fileHash ?? (await sha256HexBytes(data.bytes)) };
      }
      const parsed = { rows: loaded.rows };
      const suggestion = suggestMapping(parsed.rows);
      const saved = state.mappings[forAccountId];
      const initial: ColumnMapping = saved ?? {
        ...suggestion.mapping,
        positiveMeans: target.kind === "credit_card" ? "money_out" : "money_in",
      };
      setFile({
        ...loaded,
        // Excel: one fingerprint per sheet, so each sheet is tracked (and deduplicated) separately.
        fingerprint: loaded.sheetName ? `${loaded.fileHash}#${loaded.sheetName}` : loaded.fileHash,
        warnings: saved ? [] : suggestion.warnings,
        dateCandidates: suggestion.dateFormatCandidates,
      });
      setMapping(initial);
      setDateConfirmed(Boolean(saved) || suggestion.dateFormatCandidates.length === 1);
    } catch (e) {
      setFile(null);
      setMapping(null);
      setError(e instanceof Error ? e.message : "Could not read this file.");
    }
  }

  async function onFile(f: File) {
    if (!accountId) return setError("Choose the account first.");
    if (/\.xlsx$/i.test(f.name)) return load(f.name, { bytes: await f.arrayBuffer() }, accountId);
    if (/\.xls$/i.test(f.name)) return setError("Old .xls files are not supported. Save the file as .xlsx (Excel Workbook) or CSV.");
    if (f.size > MAX_CSV_BYTES) return setError("This file is larger than 5 MB.");
    if (!/\.csv$/i.test(f.name) && f.type !== "text/csv") return setError("Choose a CSV or Excel (.xlsx) file.");
    await load(f.name, { text: await f.text() }, accountId);
  }

  async function onSample(sampleFile: string, sampleAccount: string) {
    setAccountId(sampleAccount);
    setBusy(true);
    const response = await fetch(`/samples/${sampleFile}`);
    setBusy(false);
    if (!response.ok) return setError("Could not load the sample statement.");
    await load(sampleFile, /\.xlsx$/.test(sampleFile) ? { bytes: await response.arrayBuffer() } : { text: await response.text() }, sampleAccount);
  }

  function doImport() {
    if (!file || !mapping || !account || !preview) return;
    setError(null);
    try {
      const result = importStatement(state, {
        accountId: account.id,
        fileName: file.name,
        fileFingerprint: file.fingerprint,
        rows: preview.rows,
        balanceCheck: preview.balanceCheck,
        mapping,
        origin: file.origin,
      });
      commit(result.state);
      setOutcome({ ...result, fileName: file.sheetName ? `${file.name} › ${file.sheetName}` : file.name });
      setFile(null);
      setMapping(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed.");
    }
  }

  const headers = file && mapping ? file.rows[mapping.headerRow] ?? [] : [];
  const columnSelect = (label: string, key: keyof ColumnMapping, optional = false) => (
    <Field label={label}>
      <Select
        aria-label={label}
        value={(mapping?.[key] as number | null) ?? ""}
        onChange={(e) => setMapping((m) => (m ? { ...m, [key]: e.target.value === "" ? null : Number(e.target.value) } : m))}
      >
        {optional && <option value="">— none —</option>}
        {headers.map((h, i) => (
          <option key={i} value={i}>
            {h || `Column ${i + 1}`}
          </option>
        ))}
      </Select>
    </Field>
  );

  return (
    <>
      <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900">
        <Laptop className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          Processed on your device. MoneyBhai keeps a fingerprint, row references and the structured transactions — not the file. Totals and balance lines are never imported
          as transactions.
        </p>
      </div>

      {outcome && (
        <Card className="mb-4 border-brand-200">
          <CardContent className="flex flex-col gap-3 pt-5 sm:flex-row sm:items-start">
            <CheckCircle2 className="size-6 shrink-0 text-brand-700" aria-hidden />
            <div className="flex-1 text-sm" role="status">
              <p className="font-semibold text-ink">
                {outcome.alreadyImported ? `${outcome.fileName} was already imported — nothing changed.` : `Imported ${outcome.imported} transactions from ${outcome.fileName}.`}
              </p>
              {!outcome.alreadyImported && (
                <ul className="mt-1 space-y-0.5 text-ink-muted">
                  <li>{outcome.skippedDuplicate} duplicate rows skipped</li>
                  {outcome.skippedLockedMonth > 0 && (
                    <li className="text-caution-800">
                      {outcome.skippedLockedMonth} rows belong to approved {outcome.lockedMonths.map((m) => fmtMonth(m)).join(", ")} and were not added. Reopen the month to include them.
                    </li>
                  )}
                  <li>Balance check: {outcome.batch?.balanceCheck === "passed" ? "running balance reconciles" : outcome.batch?.balanceCheck === "failed" ? "running balance does NOT reconcile — review the statement" : "no balance column"}</li>
                </ul>
              )}
              <Link href="/review" className="mt-2 inline-flex font-medium text-brand-700 hover:text-brand-800">
                Go to Review Centre →
              </Link>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>1. Choose account and file</CardTitle>
              <CardDescription className="mt-1">CSV up to 5 MB or Excel (.xlsx) up to 10 MB.</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field label="Account">
              <Select value={accountId} onChange={(e) => { setAccountId(e.target.value); setFile(null); setMapping(null); }} aria-label="Account">
                <option value="">Choose account…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.alias} {a.last4 ? `··${a.last4}` : ""} ({a.currency})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Statement file (CSV or Excel)">
              <label className={`flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 text-sm ${accountId ? "border-brand-300 text-ink" : "border-line text-ink-faint"}`}>
                <FileUp className="size-4" aria-hidden />
                <span className="truncate">{file?.name ?? "Choose file…"}</span>
                <input
                  type="file"
                  accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="sr-only"
                  data-testid="file-input"
                  disabled={!accountId}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onFile(f);
                    e.target.value = "";
                  }}
                />
              </label>
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Sample statements</CardTitle>
              <CardDescription className="mt-1">Synthetic files for this demo profile.</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1.5">
              {samples.map((s) => {
                const imported = state.batches.some((b) => b.fileName === s.file);
                return (
                  <li key={s.file} className="flex items-center justify-between gap-2 text-sm">
                    <button type="button" className="truncate text-left font-medium text-brand-700 hover:underline disabled:text-ink-faint" disabled={busy} onClick={() => onSample(s.file, s.accountId)}>
                      {s.label}
                    </button>
                    <span className="flex shrink-0 items-center gap-2">
                      {imported && <Badge tone="brand">Imported</Badge>}
                      <a href={`/samples/${s.file}`} download className="text-xs text-ink-muted hover:text-ink" aria-label={`Download ${s.label}`}>
                        Download
                      </a>
                    </span>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      </div>

      <div className="mt-4">
        <ErrorNote message={error} />
      </div>

      {file && mapping && account && preview && (
        <Card className="mt-4">
          <CardHeader>
            <div>
              <CardTitle>2. Check the column mapping</CardTitle>
              <CardDescription className="mt-1">
                {file.name}
                {file.sheetName ? ` › ${file.sheetName}` : ""} · {file.rows.length - mapping.headerRow - 1} rows · {state.mappings[account.id] ? "using the saved mapping for this account" : "suggested from the headers — please check"}
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {file.warnings.length > 0 && (
              <ul className="space-y-1 rounded-lg border border-caution-200 bg-caution-50 p-3 text-sm text-caution-800">
                {file.warnings.map((w) => (
                  <li key={w} className="flex gap-2">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {w}
                  </li>
                ))}
              </ul>
            )}
            {file.sheets.length > 1 && (
              <Field label="Sheet" className="sm:max-w-xs">
                <Select aria-label="Sheet" value={file.sheetName ?? ""} onChange={(e) => load(file.name, { bytes: new ArrayBuffer(0) }, account.id, e.target.value, file)}>
                  {file.sheets.map((s) => (
                    <option key={s.name}>{s.name}</option>
                  ))}
                </Select>
              </Field>
            )}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {columnSelect("Transaction date", "dateColumn")}
              <Field label="Date format" error={!dateConfirmed ? "Confirm the date format" : null}>
                <Select
                  aria-label="Date format"
                  value={mapping.dateFormat}
                  onChange={(e) => {
                    setMapping({ ...mapping, dateFormat: e.target.value as StatementDateFormat });
                    setDateConfirmed(true);
                  }}
                  onBlur={() => setDateConfirmed(true)}
                >
                  {STATEMENT_DATE_FORMATS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                      {file.dateCandidates.includes(f) ? " ✓" : ""}
                    </option>
                  ))}
                </Select>
              </Field>
              {columnSelect("Posting date", "postingDateColumn", true)}
              {columnSelect("Description", "descriptionColumn")}
              <Field label="Amount layout">
                <Select aria-label="Amount layout" value={mapping.amountMode} onChange={(e) => setMapping({ ...mapping, amountMode: e.target.value as ColumnMapping["amountMode"] })}>
                  <option value="debit_credit">Separate debit and credit columns</option>
                  <option value="signed">One signed amount column</option>
                </Select>
              </Field>
              {mapping.amountMode === "signed" ? (
                <>
                  {columnSelect("Amount", "amountColumn")}
                  <Field label="A positive amount means">
                    <Select aria-label="Positive amount means" value={mapping.positiveMeans} onChange={(e) => setMapping({ ...mapping, positiveMeans: e.target.value as ColumnMapping["positiveMeans"] })}>
                      <option value="money_out">Money out (a charge)</option>
                      <option value="money_in">Money in (a deposit)</option>
                    </Select>
                  </Field>
                </>
              ) : (
                <>
                  {columnSelect("Debit (money out)", "debitColumn")}
                  {columnSelect("Credit (money in)", "creditColumn")}
                </>
              )}
              <Field label="Decimal separator">
                <Select aria-label="Decimal separator" value={mapping.decimalSeparator} onChange={(e) => setMapping({ ...mapping, decimalSeparator: e.target.value as "." | "," })}>
                  <option value=".">Point (1,234.56)</option>
                  <option value=",">Comma (1.234,56)</option>
                </Select>
              </Field>
              {columnSelect("Reference", "referenceColumn", true)}
              {columnSelect("Running balance", "balanceColumn", true)}
              {columnSelect("Currency", "currencyColumn", true)}
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold">3. Preview</h3>
              <p className="mb-2 text-sm text-ink-muted">
                {preview.rows.length} valid rows · {preview.errors.length} rows with errors
                {preview.summaryRows.length > 0 && ` · ${preview.summaryRows.length} totals/balance rows ignored`} · balance check:{" "}
                {preview.balanceCheck === "passed" ? "reconciles" : preview.balanceCheck === "failed" ? `does not reconcile (rows ${preview.balanceMismatches.slice(0, 5).join(", ")})` : "not available"}
              </p>
              {preview.errors.length > 0 && (
                <ul className="mb-2 max-h-32 overflow-y-auto rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-negative-600">
                  {preview.errors.slice(0, 20).map((e) => (
                    <li key={e.rowRef}>
                      Row {e.rowRef}: {e.message}
                    </li>
                  ))}
                </ul>
              )}
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full min-w-[520px] text-sm">
                  <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                    <tr>
                      <th className="px-3 py-2 font-medium">Row</th>
                      <th className="px-3 py-2 font-medium">Date</th>
                      <th className="px-3 py-2 font-medium">Description</th>
                      <th className="px-3 py-2 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.slice(0, 8).map((r) => (
                      <tr key={r.rowRef} className="border-t border-line">
                        <td className="px-3 py-1.5 text-ink-muted">{r.rowRef}</td>
                        <td className="px-3 py-1.5 whitespace-nowrap">
                          {fmtDate(r.txnDate)}
                          {r.postingDate && r.postingDate !== r.txnDate && <span className="ml-1 text-xs text-ink-muted">(posted {fmtDate(r.postingDate)})</span>}
                        </td>
                        <td className="px-3 py-1.5">{r.description}</td>
                        <td className="px-3 py-1.5 text-right">
                          <Amount minor={r.amountMinor} currency={r.currency} colored />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-1 text-xs text-ink-muted">Negative = money out of the account, positive = money in.</p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={doImport} disabled={preview.rows.length === 0 || !dateConfirmed || busy}>
                {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
                Import {preview.rows.length} transactions
              </Button>
              <Button variant="ghost" onClick={() => { setFile(null); setMapping(null); }}>
                Cancel
              </Button>
              {preview.errors.length > 0 && <span className="text-xs text-ink-muted">Rows with errors are not imported. Add them manually if needed.</span>}
            </div>
          </CardContent>
        </Card>
      )}

      {state.batches.length > 0 && (
        <Card className="mt-4">
          <CardHeader>
            <CardTitle>Import history</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="text-left text-xs text-ink-muted">
                <tr>
                  <th className="py-1.5 font-medium">File</th>
                  <th className="py-1.5 font-medium">Account</th>
                  <th className="py-1.5 font-medium">Period</th>
                  <th className="py-1.5 text-right font-medium">Imported</th>
                  <th className="py-1.5 text-right font-medium">Skipped</th>
                  <th className="py-1.5 font-medium pl-3">Fingerprint</th>
                </tr>
              </thead>
              <tbody>
                {[...state.batches].reverse().map((b) => (
                  <tr key={b.id} className="border-t border-line">
                    <td className="py-1.5">{b.fileName}</td>
                    <td className="py-1.5">{state.accounts.find((a) => a.id === b.accountId)?.alias}</td>
                    <td className="py-1.5 whitespace-nowrap">{b.periodStart && b.periodEnd ? `${fmtDate(b.periodStart)} – ${fmtDate(b.periodEnd)}` : "—"}</td>
                    <td className="py-1.5 text-right figure">{b.rowsImported}</td>
                    <td className="py-1.5 text-right figure">{b.rowsSkippedDuplicate + b.rowsSkippedLockedMonth}</td>
                    <td className="py-1.5 pl-3 font-mono text-xs text-ink-muted">{b.fileFingerprint.slice(0, 12)}…</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </>
  );
}
