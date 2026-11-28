"use client";

import { CheckCircle2, FileUp, Laptop, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Amount } from "@/components/finance/bits";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Field, Select } from "@/components/ui/field";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { parseStatementDate, type StatementDateFormat } from "@/lib/dates";
import { importStatement, type ImportOutcome } from "@/lib/finance/actions";
import { mappingFromRoles, ROLE_LABELS, rolesFromMapping, type ColumnRole } from "@/lib/finance/columns";
import { applyMapping, checkSavedMapping, MAX_CSV_BYTES, parseCsvText, suggestMapping, type MappingSuggestion } from "@/lib/finance/csv";
import { sha256Hex } from "@/lib/finance/ids";
import { SAMPLE_STATEMENTS } from "@/lib/finance/state";
import type { ColumnMapping, ProfileState } from "@/lib/finance/types";
import { looksTabular, MAX_XLSX_BYTES, sheetRows } from "@/lib/finance/workbook";
import { fmtDate, fmtMonth } from "@/lib/format";

/** Synthetic Excel statement: the October card statement as .xlsx (same rows as the CSV, plus a Total row). */
const XLSX_SAMPLES = [{ profileId: "demo-sam", accountId: "demo-card", file: "rewards-card-2026-10.xlsx", label: "Rewards Credit Card · Oct 2026 (Excel)" }];
let seq = 0;
const nextId = () => `file-${++seq}`;
const SINGLE_ROLES: ColumnRole[] = ["date", "posting_date", "description", "amount", "debit", "credit", "direction", "bank_type", "bank_category", "memo", "reference", "balance", "currency"];

interface Decisions {
  dateFormat: boolean;
  sign: boolean;
  postingDate: boolean;
}

interface QueueItem {
  id: string;
  name: string;
  origin: "csv" | "xlsx";
  sheetName: string | null;
  rows: string[][];
  summaryRowIndices: Set<number>;
  fingerprint: string;
  accountId: string;
  suggestion: MappingSuggestion;
  mapping: ColumnMapping;
  roles: ColumnRole[];
  /** Explicit user confirmations for decisions the evidence could not settle. */
  confirmed: Decisions;
  savedNote: string | null;
  outcome: (ImportOutcome & { label: string }) | null;
  error: string | null;
}

const label = (item: Pick<QueueItem, "name" | "sheetName">) => (item.sheetName ? `${item.name} › ${item.sheetName}` : item.name);

function analyse(state: ProfileState, item: Omit<QueueItem, "suggestion" | "mapping" | "roles" | "confirmed" | "savedNote">): QueueItem {
  const account = state.accounts.find((a) => a.id === item.accountId);
  const options = { country: state.profile.country, accountKind: account?.kind, summaryRowIndices: item.summaryRowIndices };
  const suggestion = suggestMapping(item.rows, options);
  const saved = account ? checkSavedMapping(state.mappings[account.id], item.rows, account.currency, options) : null;
  if (saved?.ok) {
    const roles = rolesFromMapping(saved.mapping, suggestion.columns.length);
    return { ...item, suggestion, mapping: saved.mapping, roles, confirmed: { dateFormat: true, sign: true, postingDate: true }, savedNote: "Using the mapping you confirmed for this account — same columns, and every value reads correctly." };
  }
  return {
    ...item,
    suggestion,
    mapping: suggestion.mapping,
    roles: suggestion.roles,
    confirmed: { dateFormat: false, sign: false, postingDate: false },
    savedNote: saved && state.mappings[account!.id] ? `Saved mapping not used: ${saved.ok ? "" : saved.reason}` : null,
  };
}

/** What still needs an explicit decision before this file can be imported. */
function pending(item: QueueItem) {
  const m = item.mapping;
  const dateCols = [m.dateColumn, m.postingDateColumn].filter((c): c is number => c !== null);
  const formats = dateCols.length ? dateCols.map((c) => item.suggestion.columns[c]?.dateFormats ?? []).reduce((a, b) => a.filter((f) => b.includes(f))) : [];
  return {
    formats,
    dateFormat: formats.length > 1 && !item.confirmed.dateFormat,
    sign: m.amountMode === "signed" && !item.confirmed.sign && !(item.suggestion.sign?.certain && item.suggestion.sign.positiveMeans === m.positiveMeans && m.amountColumn === item.suggestion.mapping.amountColumn),
    postingDate: m.dateColumn === null && m.postingDateColumn !== null && !m.postingDateIsTransactionDate,
  };
}

export function StatementImport() {
  const { state, commit } = useFinance();
  const accounts = state.accounts.filter((a) => !a.archived);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const samples = [...SAMPLE_STATEMENTS, ...XLSX_SAMPLES].filter((s) => s.profileId === state.profile.id);

  async function addFile(name: string, data: { text: string } | { bytes: ArrayBuffer }, accountId = "") {
    setError(null);
    try {
      const base = { name, accountId, outcome: null, error: null };
      let items: Omit<QueueItem, "suggestion" | "mapping" | "roles" | "confirmed" | "savedNote">[];
      if ("text" in data) {
        items = [{ ...base, id: nextId(), origin: "csv", sheetName: null, rows: parseCsvText(data.text).rows, summaryRowIndices: new Set(), fingerprint: await sha256Hex(data.text) }];
      } else {
        if (data.bytes.byteLength > MAX_XLSX_BYTES) throw new Error(`${name} is larger than 10 MB.`);
        const hash = await sha256HexBytes(data.bytes);
        const sheets = (await readWorkbook(data.bytes)).map(sheetRows).filter((s) => s.rows.length > 1);
        const tabular = sheets.filter((s) => looksTabular(s.rows));
        // Each sheet that looks like a statement is analysed as its own file.
        items = (tabular.length ? tabular : sheets.slice(0, 1)).map((s) => ({ ...base, id: nextId(), origin: "xlsx" as const, sheetName: s.name, rows: s.rows, summaryRowIndices: s.summaryRowIndices, fingerprint: `${hash}#${s.name}` }));
        if (items.length === 0) throw new Error(`${name} has no rows.`);
      }
      setQueue((q) => [...q, ...items.map((i) => analyse(state, i))]);
    } catch (e) {
      setError(e instanceof Error ? `${name}: ${e.message}` : `Could not read ${name}.`);
    }
  }

  async function onFiles(files: FileList) {
    for (const f of Array.from(files)) {
      if (/\.xlsx$/i.test(f.name)) await addFile(f.name, { bytes: await f.arrayBuffer() });
      else if (/\.xls$/i.test(f.name)) setError(`${f.name}: old .xls files are not supported. Save it as .xlsx or CSV.`);
      else if (f.size > MAX_CSV_BYTES) setError(`${f.name} is larger than 5 MB.`);
      else if (/\.(csv|tsv|txt)$/i.test(f.name) || f.type === "text/csv") await addFile(f.name, { text: await f.text() });
      else setError(`${f.name}: choose CSV or Excel (.xlsx) files.`);
    }
  }

  async function onSample(file: string, accountId: string) {
    const response = await fetch(`/samples/${file}`);
    if (!response.ok) return setError("Could not load the sample statement.");
    await addFile(file, /\.xlsx$/.test(file) ? { bytes: await response.arrayBuffer() } : { text: await response.text() }, accountId);
  }

  const update = (id: string, fn: (item: QueueItem) => QueueItem) => setQueue((q) => q.map((i) => (i.id === id ? fn(i) : i)));

  function importItems(ids: string[]) {
    let next = state;
    const results = new Map<string, { outcome?: QueueItem["outcome"]; error?: string }>();
    for (const item of queue.filter((i) => ids.includes(i.id))) {
      const account = state.accounts.find((a) => a.id === item.accountId);
      try {
        if (!account) throw new Error("Choose the account this statement belongs to.");
        const preview = applyMapping(item.rows, item.mapping, account.currency, { summaryRowIndices: item.summaryRowIndices });
        const outcome = importStatement(next, {
          accountId: account.id,
          fileName: label(item),
          fileFingerprint: item.fingerprint,
          rows: preview.rows,
          balanceCheck: preview.balanceCheck,
          mapping: { ...item.mapping, headers: item.suggestion.mapping.headers },
          origin: item.origin,
        });
        next = outcome.state;
        results.set(item.id, { outcome: { ...outcome, label: label(item) } });
      } catch (e) {
        results.set(item.id, { error: e instanceof Error ? e.message : "Import failed." });
      }
    }
    commit(next);
    setQueue((q) => q.map((i) => (results.has(i.id) ? { ...i, outcome: results.get(i.id)!.outcome ?? null, error: results.get(i.id)!.error ?? null } : i)));
  }

  const readyIds = queue.filter((i) => !i.outcome && isReady(i, state)).map((i) => i.id);

  return (
    <>
      <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900">
        <Laptop className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          Processed on your device. Each file is analysed on its own: MoneyBhai recommends what every column means from its header and values, and asks you to confirm anything it cannot
          prove. Totals and balance lines are never imported as transactions.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>1. Add statements</CardTitle>
              <CardDescription className="mt-1">One or more CSV (up to 5 MB) or Excel .xlsx (up to 10 MB) files. Each sheet of a workbook is reviewed separately.</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <label className="flex h-12 cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-brand-300 px-3 text-sm font-medium text-brand-800 hover:bg-brand-50">
              <FileUp className="size-4" aria-hidden /> Choose statement files…
              <input
                type="file"
                multiple
                accept=".csv,.tsv,.txt,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                data-testid="file-input"
                onChange={(e) => {
                  const files = e.target.files;
                  if (files?.length) void onFiles(files);
                  e.target.value = "";
                }}
              />
            </label>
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
              {samples.map((s) => (
                <li key={s.file} className="flex items-center justify-between gap-2 text-sm">
                  <button type="button" className="truncate text-left font-medium text-brand-700 hover:underline" onClick={() => onSample(s.file, s.accountId)}>
                    {s.label}
                  </button>
                  <span className="flex shrink-0 items-center gap-2">
                    {state.batches.some((b) => b.fileName === s.file) && <Badge tone="brand">Imported</Badge>}
                    <a href={`/samples/${s.file}`} download className="text-xs text-ink-muted hover:text-ink" aria-label={`Download ${s.label}`}>
                      Download
                    </a>
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      <div className="mt-4">
        <ErrorNote message={error} />
      </div>

      {queue.length > 1 && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg bg-surface-muted px-3 py-2 text-sm">
          <span>
            {queue.length} files · {readyIds.length} ready · {queue.filter((i) => i.outcome).length} imported
          </span>
          <Button size="sm" disabled={readyIds.length === 0} onClick={() => importItems(readyIds)}>
            Import all ready files ({readyIds.length})
          </Button>
        </div>
      )}

      {queue.map((item) => (
        <QueueCard
          key={item.id}
          item={item}
          accounts={accounts}
          onAccount={(accountId) => update(item.id, (i) => analyse(state, { ...i, accountId }))}
          onChange={(fn) => update(item.id, fn)}
          onImport={() => importItems([item.id])}
          onRemove={() => setQueue((q) => q.filter((i) => i.id !== item.id))}
        />
      ))}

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
                  <th className="py-1.5 pl-3 font-medium">Fingerprint</th>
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

function isReady(item: QueueItem, state: ProfileState): boolean {
  const account = state.accounts.find((a) => a.id === item.accountId);
  if (!account) return false;
  const p = pending(item);
  if (p.dateFormat || p.sign || p.postingDate) return false;
  return applyMapping(item.rows, item.mapping, account.currency, { summaryRowIndices: item.summaryRowIndices }).rows.length > 0;
}

function QueueCard({
  item,
  accounts,
  onAccount,
  onChange,
  onImport,
  onRemove,
}: {
  item: QueueItem;
  accounts: ProfileState["accounts"];
  onAccount: (accountId: string) => void;
  onChange: (fn: (item: QueueItem) => QueueItem) => void;
  onImport: () => void;
  onRemove: () => void;
}) {
  const account = accounts.find((a) => a.id === item.accountId) ?? null;
  const m = item.mapping;
  const p = pending(item);
  const preview = applyMapping(item.rows, m, account?.currency ?? "USD", { summaryRowIndices: item.summaryRowIndices });
  const moneyIn = preview.rows.filter((r) => r.amountMinor > 0).reduce((a, r) => a + r.amountMinor, 0);
  const moneyOut = -preview.rows.filter((r) => r.amountMinor < 0).reduce((a, r) => a + r.amountMinor, 0);
  const currency = account?.currency ?? preview.rows[0]?.currency ?? "USD";
  const columns = item.suggestion.columns;
  const ready = !!account && !p.dateFormat && !p.sign && !p.postingDate && preview.rows.length > 0;
  const firstDates = (format: StatementDateFormat) =>
    item.rows
      .slice(m.headerRow + 1)
      .map((r) => r[(m.dateColumn ?? m.postingDateColumn)!] ?? "")
      .filter(Boolean)
      .slice(0, 2)
      .map((v) => {
        const parsed = parseStatementDate(v, format);
        return parsed.ok ? fmtDate(parsed.isoDate) + " " + parsed.isoDate.slice(0, 4) : "invalid";
      })
      .join(", ");

  function setRole(index: number, role: ColumnRole) {
    onChange((i) => {
      const roles = i.roles.map((r, j) => (j === index ? role : SINGLE_ROLES.includes(role) && r === role ? "ignore" : r));
      const mapping = mappingFromRoles(roles, i.mapping, i.suggestion.columns);
      // Keep the date format valid for the newly chosen date column(s).
      const formats = [mapping.dateColumn, mapping.postingDateColumn]
        .filter((c): c is number => c !== null)
        .map((c) => i.suggestion.columns[c]?.dateFormats ?? [])
        .reduce<StatementDateFormat[] | null>((acc, f) => (acc ? acc.filter((x) => f.includes(x)) : f), null);
      if (formats?.length && !formats.includes(mapping.dateFormat)) mapping.dateFormat = formats[0];
      const touched = (rs: ColumnRole[]) => rs.includes(role) || rs.includes(i.roles[index]);
      return {
        ...i,
        roles,
        mapping: { ...mapping, postingDateIsTransactionDate: mapping.dateColumn === null ? i.mapping.postingDateIsTransactionDate : false },
        confirmed: {
          dateFormat: touched(["date", "posting_date"]) ? false : i.confirmed.dateFormat,
          sign: touched(["amount", "debit", "credit", "direction"]) ? false : i.confirmed.sign,
          postingDate: i.confirmed.postingDate,
        },
      };
    });
  }

  if (item.outcome) {
    const o = item.outcome;
    return (
      <Card className="mt-4 border-brand-200">
        <CardContent className="flex flex-col gap-3 pt-5 sm:flex-row sm:items-start">
          <CheckCircle2 className="size-6 shrink-0 text-brand-700" aria-hidden />
          <div className="flex-1 text-sm" role="status">
            <p className="font-semibold text-ink">{o.alreadyImported ? `${o.label} was already imported — nothing changed.` : `Imported ${o.imported} transactions from ${o.label}.`}</p>
            {!o.alreadyImported && (
              <ul className="mt-1 space-y-0.5 text-ink-muted">
                <li>{o.skippedDuplicate} duplicate rows skipped</li>
                {o.skippedLockedMonth > 0 && (
                  <li className="text-caution-800">
                    {o.skippedLockedMonth} rows belong to approved {o.lockedMonths.map((x) => fmtMonth(x)).join(", ")} and were not added. Reopen the month to include them.
                  </li>
                )}
                <li>Balance check: {o.batch?.balanceCheck === "passed" ? "running balance reconciles" : o.batch?.balanceCheck === "failed" ? "running balance does NOT reconcile — review the statement" : "no balance column"}</li>
              </ul>
            )}
            <Link href="/review" className="mt-2 inline-flex font-medium text-brand-700 hover:text-brand-800">
              Go to Review Centre →
            </Link>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="mt-4" data-testid="queue-item">
      <CardHeader>
        <div className="min-w-0">
          <CardTitle className="truncate">{label(item)}</CardTitle>
          <CardDescription className="mt-1">
            {item.rows.length - m.headerRow - 1} rows below the header (row {m.headerRow + 1}) · {item.savedNote ?? "mapping recommended from headers and values — please check"}
          </CardDescription>
        </div>
        <button type="button" onClick={onRemove} className="rounded-md p-1 text-ink-muted hover:bg-surface-muted" aria-label={`Remove ${label(item)}`}>
          <X className="size-4" aria-hidden />
        </button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Account" error={account ? null : "Choose the account this statement belongs to"}>
            <Select aria-label="Account" value={item.accountId} onChange={(e) => onAccount(e.target.value)}>
              <option value="">Choose account…</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.alias} {a.last4 ? `··${a.last4}` : ""} ({a.currency})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Amount layout">
            <Select
              aria-label="Amount layout"
              value={m.amountMode}
              onChange={(e) => onChange((i) => ({ ...i, mapping: { ...i.mapping, amountMode: e.target.value as ColumnMapping["amountMode"] }, confirmed: { ...i.confirmed, sign: false } }))}
            >
              <option value="signed">One signed amount column</option>
              <option value="debit_credit">Separate debit and credit columns</option>
              <option value="unsigned_direction">Unsigned amount + debit/credit column</option>
            </Select>
          </Field>
          <Field label="Decimal separator">
            <Select aria-label="Decimal separator" value={m.decimalSeparator} onChange={(e) => onChange((i) => ({ ...i, mapping: { ...i.mapping, decimalSeparator: e.target.value as "." | "," } }))}>
              <option value=".">Point (1,234.56)</option>
              <option value=",">Comma (1.234,56)</option>
            </Select>
          </Field>
        </div>

        <div>
          <h3 className="mb-2 text-sm font-semibold">Columns in this file</h3>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[560px] text-sm" data-testid="column-roles">
              <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Column</th>
                  <th className="px-3 py-2 font-medium">Sample values</th>
                  <th className="px-3 py-2 font-medium">Means</th>
                </tr>
              </thead>
              <tbody>
                {columns.map((c) => (
                  <tr key={c.index} className="border-t border-line">
                    <td className="px-3 py-1.5 font-medium">{c.header || `Column ${c.index + 1}`}</td>
                    <td className="max-w-[260px] truncate px-3 py-1.5 text-ink-muted" title={c.samples.join(" · ")}>
                      {c.samples.slice(0, 3).join(" · ") || "(empty)"}
                    </td>
                    <td className="px-3 py-1">
                      <Select aria-label={`Column ${c.header || c.index + 1} means`} value={item.roles[c.index] ?? "ignore"} onChange={(e) => setRole(c.index, e.target.value as ColumnRole)} className="h-8">
                        {(Object.keys(ROLE_LABELS) as ColumnRole[]).map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </Select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {(item.suggestion.warnings.length > 0 || p.dateFormat || p.sign || p.postingDate || (m.amountMode === "signed" && item.suggestion.sign)) && (
          <div className="space-y-3 rounded-lg border border-caution-200 bg-caution-50 p-3 text-sm text-caution-800" data-testid="decisions">
            {item.suggestion.warnings.map((w) => (
              <p key={w} className="flex gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {w}
              </p>
            ))}
            {p.formats.length > 1 && (
              <fieldset>
                <legend className="font-semibold">Which date format does this statement use?</legend>
                {item.suggestion.dateFormatReason && <p className="mb-1 text-xs">{item.suggestion.dateFormatReason}</p>}
                {p.formats.map((f) => (
                  <label key={f} className="flex items-center gap-2 py-0.5">
                    <input
                      type="radio"
                      name={`fmt-${item.id}`}
                      checked={item.confirmed.dateFormat && m.dateFormat === f}
                      onChange={() => onChange((i) => ({ ...i, mapping: { ...i.mapping, dateFormat: f }, confirmed: { ...i.confirmed, dateFormat: true } }))}
                    />
                    {f} <span className="text-xs text-ink-muted">({firstDates(f)})</span>
                  </label>
                ))}
              </fieldset>
            )}
            {m.amountMode === "signed" && (p.sign || item.confirmed.sign) && (
              <fieldset>
                <legend className="font-semibold">What does a positive amount mean?</legend>
                {item.suggestion.sign && <p className="mb-1 text-xs">Suggestion: {item.suggestion.sign.positiveMeans === "money_in" ? "positive = money in" : "positive = money out"}. {item.suggestion.sign.reason}</p>}
                {(
                  [
                    ["money_in", "Positive = money in (negative amounts are spending)"],
                    ["money_out", "Positive = money out (charges are positive)"],
                  ] as const
                ).map(([v, text]) => (
                  <label key={v} className="flex items-center gap-2 py-0.5">
                    <input
                      type="radio"
                      name={`sign-${item.id}`}
                      checked={item.confirmed.sign && m.positiveMeans === v}
                      onChange={() => onChange((i) => ({ ...i, mapping: { ...i.mapping, positiveMeans: v }, confirmed: { ...i.confirmed, sign: true } }))}
                    />
                    {text}
                  </label>
                ))}
              </fieldset>
            )}
            {m.amountMode === "signed" && !p.sign && !item.confirmed.sign && item.suggestion.sign?.certain && (
              <p className="text-brand-800">Sign convention established: {m.positiveMeans === "money_in" ? "positive = money in" : "positive = money out"}. {item.suggestion.sign.reason}</p>
            )}
            {m.dateColumn === null && m.postingDateColumn !== null && (
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={!!m.postingDateIsTransactionDate}
                  onChange={(e) => onChange((i) => ({ ...i, mapping: { ...i.mapping, postingDateIsTransactionDate: e.target.checked } }))}
                />
                <span>
                  <strong>This statement only has posting dates.</strong> Use them as the transaction dates for this file (each transaction records that its date came from the posting date).
                </span>
              </label>
            )}
          </div>
        )}

        <div>
          <h3 className="mb-2 text-sm font-semibold">Preview</h3>
          <p className="mb-2 text-sm text-ink-muted" data-testid="preview-summary">
            {preview.rows.length} valid rows · {preview.errors.length} rows with errors
            {preview.summaryRows.length > 0 && ` · ${preview.summaryRows.length} totals/balance rows ignored`} · money in <Amount minor={moneyIn} currency={currency} /> · money out{" "}
            <Amount minor={moneyOut} currency={currency} /> · balance check:{" "}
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
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Row</th>
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Description</th>
                  <th className="px-3 py-2 font-medium">Bank type / category</th>
                  <th className="px-3 py-2 font-medium">Direction</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.slice(0, 8).map((r) => (
                  <tr key={r.rowRef} className="border-t border-line">
                    <td className="px-3 py-1.5 text-ink-muted">{r.rowRef}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      {r.txnDate}
                      {r.dateSource === "posting" && <span className="ml-1 text-xs text-ink-muted">(posting)</span>}
                    </td>
                    <td className="px-3 py-1.5">{r.description}</td>
                    <td className="px-3 py-1.5 text-ink-muted">{[r.bankType, r.bankCategory].filter(Boolean).join(" · ") || "—"}</td>
                    <td className="px-3 py-1.5">{r.amountMinor < 0 ? "Money out" : "Money in"}</td>
                    <td className="px-3 py-1.5 text-right">
                      <Amount minor={r.amountMinor} currency={r.currency} colored />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={onImport} disabled={!ready}>
            Import {preview.rows.length} transactions
          </Button>
          {!ready && (
            <span className="text-xs text-ink-muted">
              {!account ? "Choose the account first." : p.dateFormat || p.sign || p.postingDate ? "Answer the questions above first." : "No valid rows to import."}
            </span>
          )}
          {item.error && <ErrorNote message={item.error} />}
        </div>
      </CardContent>
    </Card>
  );
}
