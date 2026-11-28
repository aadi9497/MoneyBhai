"use client";

import { CheckCircle2, FileUp, Loader2, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { Amount, MonthStatusBadge } from "@/components/finance/bits";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote, Field, Select } from "@/components/ui/field";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { STATEMENT_DATE_FORMATS, type StatementDateFormat } from "@/lib/dates";
import { approveMonth, confirmHistoricalMonths, importHistoricalWorkbook, type WorkbookImportOutcome } from "@/lib/finance/actions";
import { categoryName } from "@/lib/finance/categories";
import { buildMonthView } from "@/lib/finance/reconcile";
import type { ColumnMapping, TransactionType } from "@/lib/finance/types";
import {
  applyHistoricalMapping,
  looksTabular,
  MAX_XLSX_BYTES,
  sheetRows,
  suggestHistoricalMapping,
  suggestLabelMaps,
  type HistoricalMapping,
  type LabelMaps,
  type SheetRows,
} from "@/lib/finance/workbook";
import { CHOOSABLE_TYPES, fmtDate, fmtMonth, TYPE_LABELS } from "@/lib/format";

export const DEMO_HISTORY_FILE = "history-workbook-2026-h1.xlsx";

interface Loaded {
  name: string;
  fingerprint: string;
  sheets: SheetRows[];
  selected: Set<string>;
}

export function HistoricalImport() {
  const { state, commit } = useFinance();
  const accounts = state.accounts.filter((a) => !a.archived);
  const [defaultAccount, setDefaultAccount] = useState(accounts.find((a) => a.currency === state.profile.baseCurrency)?.id ?? "");
  const [file, setFile] = useState<Loaded | null>(null);
  const [mapping, setMapping] = useState<HistoricalMapping | null>(null);
  const [maps, setMaps] = useState<LabelMaps | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<(WorkbookImportOutcome & { fileName: string }) | null>(null);

  const chosen = useMemo(() => file?.sheets.filter((s) => file.selected.has(s.name)) ?? [], [file]);
  const preview = useMemo(() => {
    if (!file || !mapping || !maps || !defaultAccount || chosen.length === 0) return null;
    try {
      return applyHistoricalMapping(chosen, mapping, maps, { defaultAccountId: defaultAccount, accounts: state.accounts });
    } catch (e) {
      return e instanceof Error ? e.message : "Could not read the workbook.";
    }
  }, [file, mapping, maps, defaultAccount, chosen, state.accounts]);

  async function load(name: string, data: ArrayBuffer) {
    setError(null);
    setOutcome(null);
    try {
      if (data.byteLength > MAX_XLSX_BYTES) throw new Error("This workbook is larger than 10 MB.");
      const sheets = (await readWorkbook(data)).map(sheetRows);
      const tabular = sheets.filter((s) => looksTabular(s.rows));
      if (tabular.length === 0) throw new Error("No sheet in this workbook looks like a transaction table (a header row with Date and Amount columns).");
      const m = suggestHistoricalMapping(tabular[0].rows);
      setFile({ name, fingerprint: await sha256HexBytes(data), sheets, selected: new Set(tabular.map((s) => s.name)) });
      setMapping(m);
      setMaps(suggestLabelMaps(tabular, m, { categories: state.categories, accounts: state.accounts, typeLabels: TYPE_LABELS }));
    } catch (e) {
      setFile(null);
      setError(e instanceof Error ? e.message : "Could not read this file.");
    }
  }

  function remap(next: HistoricalMapping, selected = file?.selected) {
    setMapping(next);
    if (file && selected) setMaps(suggestLabelMaps(file.sheets.filter((s) => selected.has(s.name)), next, { categories: state.categories, accounts: state.accounts, typeLabels: TYPE_LABELS }));
  }

  function doImport() {
    if (!file || !preview || typeof preview === "string") return;
    setError(null);
    try {
      const result = importHistoricalWorkbook(state, { fileName: file.name, fileFingerprint: file.fingerprint, rows: preview.rows });
      commit(result.state);
      setOutcome({ ...result, fileName: file.name });
      setFile(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed.");
    }
  }

  const headers = file && mapping ? (chosen[0]?.rows[mapping.base.headerRow] ?? []) : [];
  const colSelect = (label: string, value: number | null, onChange: (v: number | null) => void, optional = false) => (
    <Field label={label}>
      <Select aria-label={label} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>
        {optional && <option value="">— none —</option>}
        {headers.map((h, i) => (
          <option key={i} value={i}>
            {h || `Column ${i + 1}`}
          </option>
        ))}
      </Select>
    </Field>
  );
  const setBase = (patch: Partial<ColumnMapping>) => mapping && remap({ ...mapping, base: { ...mapping.base, ...patch } });
  const typeOptions: (TransactionType | "")[] = ["", "shared_expense", ...CHOOSABLE_TYPES];

  return (
    <>
      {outcome && (
        <Card className="mb-4 border-brand-200">
          <CardContent className="flex gap-3 pt-5 text-sm" role="status">
            <CheckCircle2 className="size-6 shrink-0 text-brand-700" aria-hidden />
            <div>
              <p className="font-semibold">
                {outcome.imported === 0 && outcome.alreadyImportedSheets.length ? `${outcome.fileName} was already imported — nothing changed.` : `Imported ${outcome.imported} historical transactions from ${outcome.fileName}.`}
              </p>
              <p className="text-ink-muted">
                {outcome.skippedDuplicate} duplicates skipped
                {outcome.skippedLockedMonth > 0 ? ` · ${outcome.skippedLockedMonth} rows in approved months (${outcome.lockedMonths.join(", ")}) not added` : ""}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <HistoricalMonths />

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Historical workbook</CardTitle>
            <CardDescription className="mt-1">
              Bring in a finance tracker you kept in Excel. Rows go through the same validation, duplicate checks and review as statements; totals rows and summary sheets are never counted.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3">
          <Field label="Default account">
            <Select aria-label="Default account" value={defaultAccount} onChange={(e) => setDefaultAccount(e.target.value)}>
              <option value="">Choose account…</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.alias} ({a.currency})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Workbook (.xlsx)">
            <label className="flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-brand-300 px-3 text-sm">
              <FileUp className="size-4" aria-hidden />
              <span className="truncate">{file?.name ?? "Choose workbook…"}</span>
              <input
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                data-testid="workbook-input"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) await load(f.name, await f.arrayBuffer());
                }}
              />
            </label>
          </Field>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Demo data</span>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const response = await fetch(`/samples/${DEMO_HISTORY_FILE}`);
                setBusy(false);
                if (!response.ok) return setError("Could not load the demo workbook.");
                await load(DEMO_HISTORY_FILE, await response.arrayBuffer());
              }}
            >
              {busy && <Loader2 className="size-4 animate-spin" aria-hidden />} Load demo history (Jan–Jul 2026)
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="mt-4">
        <ErrorNote message={error} />
      </div>

      {file && mapping && maps && (
        <Card className="mt-4">
          <CardHeader>
            <div>
              <CardTitle>Map the workbook</CardTitle>
              <CardDescription className="mt-1">{file.name} · suggested from the headers — please check every mapping.</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            <fieldset>
              <legend className="mb-2 text-sm font-semibold">Sheets</legend>
              <ul className="flex flex-wrap gap-2">
                {file.sheets.map((s) => {
                  const tabular = looksTabular(s.rows);
                  return (
                    <li key={s.name}>
                      <label className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${tabular ? "border-line" : "border-dashed border-line text-ink-faint"}`}>
                        <input
                          type="checkbox"
                          disabled={!tabular}
                          checked={file.selected.has(s.name)}
                          onChange={(e) => {
                            const selected = new Set(file.selected);
                            if (e.target.checked) selected.add(s.name);
                            else selected.delete(s.name);
                            setFile({ ...file, selected });
                            remap(mapping, selected);
                          }}
                        />
                        {s.name}
                        {!tabular && <span className="text-xs">(summary — ignored)</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </fieldset>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {colSelect("Date", mapping.base.dateColumn, (v) => setBase({ dateColumn: v ?? 0 }))}
              <Field label="Date format">
                <Select aria-label="Date format" value={mapping.base.dateFormat} onChange={(e) => setBase({ dateFormat: e.target.value as StatementDateFormat })}>
                  {STATEMENT_DATE_FORMATS.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </Select>
              </Field>
              {colSelect("Description", mapping.base.descriptionColumn, (v) => setBase({ descriptionColumn: v ?? 0 }))}
              {colSelect("Amount", mapping.base.amountColumn, (v) => setBase({ amountColumn: v, amountMode: "signed" }))}
              <Field label="Direction of amounts">
                <Select
                  aria-label="Direction of amounts"
                  value={mapping.signFromType ? "type" : mapping.base.positiveMeans}
                  onChange={(e) =>
                    e.target.value === "type" ? remap({ ...mapping, signFromType: true }) : remap({ ...mapping, signFromType: false, base: { ...mapping.base, positiveMeans: e.target.value as ColumnMapping["positiveMeans"] } })
                  }
                >
                  <option value="type">Amounts are positive; Type decides in or out</option>
                  <option value="money_in">Positive = money in, negative = money out</option>
                  <option value="money_out">Positive = money out (spending)</option>
                </Select>
              </Field>
              {colSelect("Type", mapping.typeColumn, (v) => remap({ ...mapping, typeColumn: v }), true)}
              {colSelect("Category", mapping.categoryColumn, (v) => remap({ ...mapping, categoryColumn: v }), true)}
              {colSelect("Account", mapping.accountColumn, (v) => remap({ ...mapping, accountColumn: v }), true)}
              {colSelect("My share (housing)", mapping.shareColumn, (v) => remap({ ...mapping, shareColumn: v }), true)}
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <LabelTable title="Types" entries={maps.types} onChange={(k, v) => setMaps({ ...maps, types: { ...maps.types, [k]: v as TransactionType | "" } })} options={typeOptions.map((t) => [t, t ? TYPE_LABELS[t] : "Let MoneyBhai classify"])} />
              <LabelTable title="Categories" entries={maps.categories} onChange={(k, v) => setMaps({ ...maps, categories: { ...maps.categories, [k]: v } })} options={[["", "Choose in review"], ...state.categories.filter((c) => !c.archived).map((c) => [c.id, c.name] as [string, string])]} />
              <LabelTable title="Accounts" entries={maps.accounts} onChange={(k, v) => setMaps({ ...maps, accounts: { ...maps.accounts, [k]: v } })} options={[["", "Default account"], ...accounts.map((a) => [a.id, a.alias] as [string, string])]} />
            </div>

            {typeof preview === "string" && <ErrorNote message={preview} />}
            {preview && typeof preview !== "string" && (
              <div>
                <h3 className="mb-2 text-sm font-semibold">Preview and validation</h3>
                <ul className="mb-2 space-y-0.5 text-sm text-ink-muted" data-testid="workbook-preview">
                  <li>
                    {preview.rows.length} valid rows across {chosen.length} sheets · {preview.errors.length} rows with errors · {preview.summaryRows} totals rows ignored
                  </li>
                  <li>Months: {preview.months.map((m) => fmtMonth(m, "short")).join(", ") || "—"}</li>
                  <li className={preview.totalsChecks.every((c) => c.ok) ? "text-brand-800" : "text-caution-800"}>
                    Workbook totals check:{" "}
                    {preview.totalsChecks.length === 0
                      ? "no totals rows to compare"
                      : `${preview.totalsChecks.filter((c) => c.ok).length} of ${preview.totalsChecks.length} stated totals match the rows`}
                  </li>
                </ul>
                {preview.errors.length > 0 && (
                  <ul className="mb-2 max-h-32 overflow-y-auto rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-negative-600">
                    {preview.errors.slice(0, 20).map((e) => (
                      <li key={`${e.sheet}-${e.rowRef}`}>
                        {e.sheet} row {e.rowRef}: {e.message}
                      </li>
                    ))}
                  </ul>
                )}
                {preview.totalsChecks.some((c) => !c.ok) && (
                  <p className="mb-2 flex gap-2 text-sm text-caution-800">
                    <TriangleAlert className="size-4 shrink-0" aria-hidden /> A stated total does not match its rows. Check the workbook before importing.
                  </p>
                )}
                <div className="overflow-x-auto rounded-lg border border-line">
                  <table className="w-full min-w-[600px] text-sm">
                    <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                      <tr>
                        <th className="px-3 py-2 font-medium">Sheet / row</th>
                        <th className="px-3 py-2 font-medium">Date</th>
                        <th className="px-3 py-2 font-medium">Description</th>
                        <th className="px-3 py-2 font-medium">Classified as</th>
                        <th className="px-3 py-2 text-right font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.slice(0, 8).map((r) => (
                        <tr key={`${r.sheet}-${r.rowRef}`} className="border-t border-line">
                          <td className="px-3 py-1.5 text-ink-muted whitespace-nowrap">
                            {r.sheet} · {r.rowRef}
                          </td>
                          <td className="px-3 py-1.5 whitespace-nowrap">{fmtDate(r.txnDate)}</td>
                          <td className="px-3 py-1.5">{r.description}</td>
                          <td className="px-3 py-1.5">{r.hint ? `${TYPE_LABELS[r.hint.type]}${r.hint.categoryId ? ` · ${categoryName(state.categories, r.hint.categoryId)}` : ""}` : "MoneyBhai rules"}</td>
                          <td className="px-3 py-1.5 text-right">
                            <Amount minor={r.amountMinor} currency={r.currency} colored />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={doImport} disabled={!preview || typeof preview === "string" || preview.rows.length === 0}>
                Import {preview && typeof preview !== "string" ? preview.rows.length : 0} historical transactions
              </Button>
              <Button variant="ghost" onClick={() => setFile(null)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </>
  );
}

function LabelTable({ title, entries, options, onChange }: { title: string; entries: Record<string, string>; options: [string, string][]; onChange: (key: string, value: string) => void }) {
  const keys = Object.keys(entries);
  if (keys.length === 0) return null;
  return (
    <div>
      <p className="mb-1.5 text-sm font-semibold">{title} in the workbook</p>
      <ul className="space-y-1.5">
        {keys.map((k) => (
          <li key={k} className="grid grid-cols-2 items-center gap-2 text-sm">
            <span className="truncate" title={k}>
              {k}
            </span>
            <Select aria-label={`${title}: ${k}`} value={entries[k]} onChange={(e) => onChange(k, e.target.value)} className="h-8">
              {options.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Open months that came from a historical workbook. The user confirms the
 * workbook is the complete record (coverage + month-end checks), then approves.
 */
function HistoricalMonths() {
  const { state, views, run } = useFinance();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const months = [...new Set(views.filter((v) => v.txn.hint && !v.locked).map((v) => v.month))].sort();
  if (months.length === 0) return null;
  const monthViews = months.map((m) => buildMonthView(state, m, views));
  const unconfirmed = monthViews.filter((mv) => mv.issues.some((i) => i.kind === "coverage" || i.kind === "question")).map((mv) => mv.month);
  const ready = monthViews.filter((mv) => mv.ready).map((mv) => mv.month);
  const currency = state.profile.baseCurrency;

  return (
    <Card className="mb-4 border-brand-200" data-testid="historical-months">
      <CardHeader>
        <div>
          <CardTitle>Historical months to approve</CardTitle>
          <CardDescription className="mt-1">Draft figures from your workbook. They enter Master Data, dashboards and reports only after you approve them.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead className="text-left text-xs text-ink-muted">
              <tr>
                <th className="py-1.5 font-medium">Month</th>
                <th className="py-1.5 font-medium">Status</th>
                <th className="py-1.5 text-right font-medium">Income</th>
                <th className="py-1.5 text-right font-medium">Expenses</th>
                <th className="py-1.5 text-right font-medium">Net savings</th>
                <th className="py-1.5 text-right font-medium">Open items</th>
              </tr>
            </thead>
            <tbody>
              {monthViews.map((mv) => (
                <tr key={mv.month} className="border-t border-line">
                  <td className="py-1.5">{fmtMonth(mv.month, "short")}</td>
                  <td className="py-1.5"><MonthStatusBadge status={mv.status} /></td>
                  <td className="py-1.5 text-right"><Amount minor={mv.draftTotals.incomeMinor} currency={currency} /></td>
                  <td className="py-1.5 text-right"><Amount minor={mv.draftTotals.expensesMinor} currency={currency} /></td>
                  <td className="py-1.5 text-right"><Amount minor={mv.draftTotals.netSavingsMinor} currency={currency} /></td>
                  <td className="py-1.5 text-right figure">{mv.issues.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ErrorNote message={error} />
        <div className="flex flex-wrap gap-2">
          {unconfirmed.length > 0 && (
            <Button variant="secondary" onClick={() => setError(run((s) => confirmHistoricalMonths(s, unconfirmed)))}>
              Confirm workbook covers {unconfirmed.length} month{unconfirmed.length === 1 ? "" : "s"}
            </Button>
          )}
          {ready.length > 0 && (
            <Button onClick={() => setConfirming(true)}>
              Approve {ready.length} ready month{ready.length === 1 ? "" : "s"}
            </Button>
          )}
        </div>
        {unconfirmed.length > 0 && (
          <p className="text-xs text-ink-muted">
            Confirming records that this workbook is your complete record for those months (statement coverage) and answers the four month-end checks with “No”. Months with other open items
            stay in the Review Centre.
          </p>
        )}
      </CardContent>
      <Dialog open={confirming} onClose={() => setConfirming(false)} title={`Approve ${ready.length} historical months?`}>
        <p className="text-sm text-ink-muted">
          {ready.map((m) => fmtMonth(m, "short")).join(", ")} will be approved and closed as official records. You can reopen any month later; every version is kept.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              setError(run((s) => ready.reduce((acc, m) => approveMonth(acc, m, "Approved after historical workbook import."), s)));
              setConfirming(false);
            }}
          >
            Approve months
          </Button>
        </div>
      </Dialog>
    </Card>
  );
}
