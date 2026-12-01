"use client";

import { Bot, CheckCircle2, FileUp, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Amount } from "@/components/finance/bits";
import { activeCategories, CHOOSABLE_TYPES } from "@/components/finance/txn-editor";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Field, Input, Select, Textarea } from "@/components/ui/field";
import { aiInterpretText, describeAiResult, RemoteAiRunner } from "@/lib/ai";
import { DEMO_DATASET } from "@/lib/app/state";
import { readStatementLines } from "@/lib/app/line-reader";
import { STATEMENT_DATE_FORMATS, type StatementDateFormat } from "@/lib/dates";
import { mappingFromRoles, ROLE_LABELS, rolesFromMapping, type ColumnRole } from "@/lib/finance/columns";
import { applyMapping, parseCsvText } from "@/lib/finance/csv";
import { plainTextPages, type TextPage } from "@/lib/files/pdf";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { looksTabular, sheetRows, type SheetRows } from "@/lib/finance/workbook";
import type { TransactionType } from "@/lib/finance/types";
import { fmt, fmtDate, TYPE_LABELS } from "@/lib/format";
import { analyseTabular, extractInterpreted, extractTabular, validateInterpretedRows, type InterpretedDocument, type Workspace } from "@/lib/reconciliation";
import { reconcileNormalisation } from "@/lib/finance/schema-proposal";
import { SchemaAssist, type AppliedSchema } from "./schema-assist";

const MAX_BYTES = 10 * 1024 * 1024;
const ROLES = Object.keys(ROLE_LABELS) as ColumnRole[];
let seq = 0;

type Doc =
  | { id: string; name: string; fingerprint: string; kind: "tabular"; sheets: SheetRows[]; xlsx: boolean }
  | { id: string; name: string; fingerprint: string; kind: "text"; pages: TextPage[]; pdf: boolean };

async function toDoc(name: string, bytes: Uint8Array): Promise<Doc> {
  const fingerprint = await sha256HexBytes(bytes);
  const lower = name.toLowerCase();
  const id = `doc-${++seq}`;
  if (lower.endsWith(".xlsx")) {
    const sheets = (await readWorkbook(bytes)).map(sheetRows).filter((s) => s.rows.length > 1);
    return { id, name, fingerprint, kind: "tabular", sheets: sheets.filter((s) => looksTabular(s.rows)).length ? sheets.filter((s) => looksTabular(s.rows)) : sheets, xlsx: true };
  }
  if (lower.endsWith(".pdf")) {
    const { pdfTextPages } = await import("@/lib/files/pdf");
    return { id, name, fingerprint, kind: "text", pages: await pdfTextPages(bytes), pdf: true };
  }
  const text = new TextDecoder().decode(bytes);
  if (lower.endsWith(".txt")) return { id, name, fingerprint, kind: "text", pages: plainTextPages(text), pdf: false };
  return { id, name, fingerprint, kind: "tabular", sheets: [{ name, rows: parseCsvText(text).rows, summaryRowIndices: new Set() }], xlsx: false };
}

const linesOf = (pages: TextPage[]) => pages.flatMap((p) => p.lines.map((l) => l.text)).join("\n");
/** True only when the uploaded text statement IS MoneyBhai's built-in synthetic sample (by content, not by name). */
const isBuiltInSample = (doc: Extract<Doc, { kind: "text" }>) => !doc.pdf && linesOf(doc.pages) === linesOf(plainTextPages(DEMO_DATASET.text.text));

const guessAccount = (ws: Workspace, text: string) => {
  const hits = ws.engine.accounts.filter((a) => !a.archived && a.last4 && text.includes(a.last4));
  return hits.length === 1 ? hits[0].id : "";
};

export function DocumentIntake({ month }: { month: string }) {
  const { ws, demo, ai } = useFinance();
  const [docs, setDocs] = useState<Doc[]>([]);
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = async (files: { name: string; bytes: Uint8Array }[]) => {
    setError(null);
    try {
      const next: Doc[] = [];
      for (const f of files) {
        if (f.bytes.length > MAX_BYTES) throw new Error(`${f.name} is larger than 10 MB.`);
        next.push(await toDoc(f.name, f.bytes));
      }
      setDocs((d) => [...d, ...next]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "This file could not be read.");
    }
  };
  if (!ws) return null;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Add documents for this month</CardTitle>
            <CardDescription>CSV or Excel exports, text-based PDF statements, or pasted rows. Files are read in this browser and never uploaded.</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm hover:bg-surface-muted">
            <FileUp className="size-6 text-brand-700" aria-hidden />
            <span className="font-medium">Choose statement files</span>
            <span className="text-xs text-ink-muted">.csv · .xlsx · .pdf (text) · .txt — several at once</span>
            <input
              type="file"
              multiple
              accept=".csv,.xlsx,.pdf,.txt,text/csv"
              className="sr-only"
              data-testid="statement-files"
              onChange={async (e) => {
                const list = Array.from(e.target.files ?? []);
                e.target.value = "";
                await add(await Promise.all(list.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
              }}
            />
          </label>
          {demo && (
            <Button variant="secondary" size="sm" onClick={() => add([{ name: DEMO_DATASET.csv.fileName, bytes: new TextEncoder().encode(DEMO_DATASET.csv.text) }, { name: DEMO_DATASET.text.fileName, bytes: new TextEncoder().encode(DEMO_DATASET.text.text) }])}>
              Use the demo&apos;s synthetic statements
            </Button>
          )}
          <details>
            <summary className="cursor-pointer text-sm font-medium">Paste transactions instead</summary>
            <div className="mt-2 space-y-2">
              <Textarea aria-label="Pasted transactions" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"Date,Description,Amount\n03/01/2026,Corner shop,-12.50"} className="font-mono text-xs" />
              <Button size="sm" variant="secondary" disabled={!paste.trim()} onClick={() => { add([{ name: `pasted-${Date.now()}.csv`, bytes: new TextEncoder().encode(paste) }]); setPaste(""); }}>
                Read pasted rows
              </Button>
            </div>
          </details>
          <ErrorNote message={error} />
        </CardContent>
      </Card>
      {docs.map((d) => (
        <DocCard key={d.id} doc={d} month={month} aiOn={demo && !!ai?.configured} onRemove={() => setDocs((x) => x.filter((y) => y.id !== d.id))} />
      ))}
      <ManualEntry month={month} />
    </div>
  );
}

function AccountPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { ws } = useFinance();
  return (
    <Field label="Which account is this?">
      <Select aria-label="Account" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose the account…</option>
        {ws!.engine.accounts.filter((a) => !a.archived).map((a) => <option key={a.id} value={a.id}>{a.alias} · {a.currency}{a.last4 ? ` · …${a.last4}` : ""}</option>)}
      </Select>
    </Field>
  );
}

function Done({ text }: { text: string }) {
  return <p className="flex items-start gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-800" role="status"><CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />{text}</p>;
}

function DocCard({ doc, month, aiOn, onRemove }: { doc: Doc; month: string; aiOn: boolean; onRemove: () => void }) {
  const { ws } = useFinance();
  const firstText = doc.kind === "tabular" ? doc.sheets[0]?.rows.slice(0, 8).flat().join(" ") ?? "" : doc.pages.flatMap((p) => p.lines.map((l) => l.text)).slice(0, 20).join(" ");
  const [accountId, setAccountId] = useState(() => guessAccount(ws!, `${doc.name} ${firstText}`));
  return (
    <Card data-testid="document-card">
      <CardHeader>
        <div className="min-w-0">
          <CardTitle className="truncate">{doc.name}</CardTitle>
          <CardDescription>{doc.kind === "tabular" ? (doc.xlsx ? "Excel workbook" : "CSV / pasted table") : doc.pdf ? "PDF statement" : "Text statement"} · sha256 {doc.fingerprint.slice(0, 10)}…</CardDescription>
        </div>
        <Button variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${doc.name}`}><Trash2 className="size-4" aria-hidden /></Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <AccountPicker value={accountId} onChange={setAccountId} />
        {!accountId ? (
          <p className="text-sm text-ink-muted">Choose the account first. If it is a new account, add it in the Sources step (or in Settings) and come back.</p>
        ) : doc.kind === "tabular" ? (
          // Keyed by account: a mapping verified for one account (currency, kind) is never carried to another.
          <TabularDoc key={accountId} doc={doc} accountId={accountId} month={month} aiOn={aiOn} />
        ) : (
          <TextDoc doc={doc} accountId={accountId} month={month} aiOn={aiOn} />
        )}
      </CardContent>
    </Card>
  );
}

function TabularDoc({ doc, accountId, month }: { doc: Extract<Doc, { kind: "tabular" }>; accountId: string; month: string; aiOn: boolean }) {
  const { ws, update } = useFinance();
  const account = ws!.engine.accounts.find((a) => a.id === accountId)!;
  const [sheetName, setSheetName] = useState(doc.sheets[0]?.name ?? "");
  const sheet = doc.sheets.find((s) => s.name === sheetName) ?? doc.sheets[0];
  const analysis = useMemo(() => (sheet ? analyseTabular(sheet.rows, { country: ws!.engine.profile.country, accountKind: account.kind, currency: account.currency, summaryRowIndices: sheet.summaryRowIndices }) : null), [sheet, ws, account]);
  const s = analysis?.suggestion;
  const [roles, setRoles] = useState<ColumnRole[] | null>(null);
  const current = roles ?? (s ? rolesFromMapping(s.mapping, s.headers.length) : []);
  const [dateFormat, setDateFormat] = useState<string>("");
  const [sign, setSign] = useState<"" | "money_in" | "money_out">("");
  const [posting, setPosting] = useState(false);
  const [applied, setApplied] = useState<AppliedSchema | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const excluded = useMemo(() => new Set([...(sheet?.summaryRowIndices ?? []), ...(applied?.final.excludedRowIndices ?? [])]), [sheet, applied]);
  if (!sheet || !s || !analysis) return <ErrorNote message="No table was found in this document." />;
  const mapping = applied ? applied.final.mapping : { ...mappingFromRoles(current, s.mapping, s.columns), ...(dateFormat ? { dateFormat: dateFormat as StatementDateFormat } : {}), ...(sign ? { positiveMeans: sign } : {}) };
  const preview = applyMapping(sheet.rows, mapping, account.currency, { summaryRowIndices: excluded });
  const rec = applied ? reconcileNormalisation(sheet.rows, mapping, account.currency, excluded) : null;
  const said = (what: string) => `Confirmed in MoneyBhai for ${doc.name}: ${what}`;
  const importIt = () => {
    setError(null);
    const err = update((w) => {
      const common = {
        fileName: doc.name, fingerprint: doc.fingerprint, kind: doc.xlsx ? ("xlsx" as const) : ("csv" as const), sheet: doc.xlsx ? sheet.name : null, rows: sheet.rows, summaryRowIndices: excluded,
        searchableText: sheet.rows.map((r) => r.join(",")).join("\n"), accountId, month, documentType: doc.xlsx ? "Excel statement" : "CSV statement",
      };
      const out = applied
        ? extractTabular(w, {
            ...common,
            mappingOverride: applied.final.mapping,
            mappingConfirmation: { value: { source: "ai_proposed", provider: applied.provider, model: applied.model }, userStatement: said(`use the AI-proposed column mapping (${applied.aiLabel}) after MoneyBhai verified it against every row${applied.statements.length ? `; answers: ${applied.statements.join("; ")}` : ""}`) },
            dateFormat: { value: applied.final.dateFormat, userStatement: said(`dates are ${applied.final.dateFormat}`) },
            ...(applied.final.mapping.amountMode === "signed" ? { positiveMeans: { value: applied.final.positiveMeans, userStatement: said(`a positive amount is ${applied.final.positiveMeans === "money_in" ? "money in" : "money out"}`) } } : {}),
            ...(applied.final.usePostingDates ? { usePostingDates: { value: true as const, userStatement: said("use the posting dates as transaction dates") } } : {}),
          })
        : extractTabular(w, {
            ...common,
            mappingOverride: roles ? mappingFromRoles(roles, s.mapping, s.columns) : undefined,
            ...(dateFormat ? { dateFormat: { value: dateFormat as StatementDateFormat, userStatement: said(`dates are ${dateFormat}`) } } : {}),
            ...(sign ? { positiveMeans: { value: sign, userStatement: said(`a positive amount is ${sign === "money_in" ? "money in" : "money out"}`) } } : {}),
            ...(posting ? { usePostingDates: { value: true as const, userStatement: said("use the posting dates as transaction dates") } } : {}),
          });
      setDone(`${out.document?.imported ?? 0} transactions imported into ${account.alias}${out.document?.skippedDuplicate ? ` · ${out.document.skippedDuplicate} duplicates from an overlapping document skipped` : ""}${out.document?.outsideMonthRows.length ? ` · ${out.document.outsideMonthRows.length} rows from other months kept as evidence` : ""}.${out.messages.length ? ` ${out.messages.join(" ")}` : ""}`);
      return out.ws;
    });
    setError(err);
  };
  if (done) return <Done text={done} />;
  const blocked = applied
    ? !rec || rec.unreadableRows > 0 || rec.transactions === 0 || !rec.everyRowAccountedFor || !rec.amountsMatchSource
    : (s.needs.dateFormat && !dateFormat) || (s.needs.sign && !sign) || (s.needs.postingDate && !posting);
  return (
    <div className="space-y-3">
      {doc.sheets.length > 1 && (
        <Field label="Sheet"><Select value={sheetName} onChange={(e) => { setSheetName(e.target.value); setRoles(null); setApplied(null); }}>{doc.sheets.map((x) => <option key={x.name}>{x.name}</option>)}</Select></Field>
      )}
      <SchemaAssist rows={sheet.rows} fingerprint={doc.fingerprint} accountId={accountId} currency={account.currency} accountKind={account.kind} summaryRowIndices={sheet.summaryRowIndices} applied={applied} onApply={setApplied} onDiscard={() => setApplied(null)} />
      {applied && rec ? (
        <div className="rounded-lg border border-line p-3 text-xs" data-testid="schema-reconciliation">
          <p className="mb-1 text-sm font-medium">Reconciliation with the original file</p>
          <ul className="space-y-0.5">
            <li>{rec.sourceRows} row(s) after the header = {rec.transactions} transaction(s) + {rec.nonTransactionRows} non-transaction row(s) + {rec.blankRows} blank + {rec.unreadableRows} unreadable — {rec.everyRowAccountedFor ? "every row accounted for" : "rows unaccounted for"}</li>
            <li>Money in {fmt(rec.moneyInMinor, rec.currency)} · money out {fmt(rec.moneyOutMinor, rec.currency)} · every amount equals its source cell: {rec.amountsMatchSource ? "yes" : `no (rows ${rec.amountMismatches.join(", ")})`}</li>
            <li>Running balance: {rec.balanceCheck === "passed" ? "reconciles" : rec.balanceCheck === "failed" ? "does not reconcile" : "not available in this file"}</li>
          </ul>
        </div>
      ) : (
        <>
          <p className="text-sm font-medium">Columns <span className="font-normal text-ink-muted">— MoneyBhai&apos;s local analysis (no AI); change any that are wrong.</span></p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-xs">
              <thead><tr className="text-ink-muted"><th className="py-1 pr-2">Column</th><th className="py-1 pr-2">Role</th><th className="py-1">Examples</th></tr></thead>
              <tbody>
                {s.columns.map((c, i) => (
                  <tr key={i} className="border-t border-line">
                    <td className="py-1 pr-2 font-medium">{c.header || `Column ${i + 1}`}</td>
                    <td className="py-1 pr-2">
                      <Select aria-label={`Role of column ${c.header || i + 1}`} className="h-8 text-xs" value={current[i]} onChange={(e) => { const next = [...current]; next[i] = e.target.value as ColumnRole; setRoles(next); }}>
                        {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                      </Select>
                    </td>
                    <td className="py-1 text-ink-muted">{c.samples.slice(0, 3).join(" · ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {s.needs.dateFormat && (
            <Field label="Which date format does this statement use?" hint={`The dates fit ${s.dateFormatCandidates.join(" or ")}. MoneyBhai will not guess.`}>
              <Select aria-label="Date format" value={dateFormat} onChange={(e) => setDateFormat(e.target.value)}><option value="">Choose…</option>{s.dateFormatCandidates.map((f) => <option key={f}>{f}</option>)}</Select>
            </Field>
          )}
          {s.needs.sign && (
            <Field label="Is a positive amount money in or money out?" hint="The file does not prove it (no balance, direction column or transaction types).">
              <Select aria-label="Positive amounts mean" value={sign} onChange={(e) => setSign(e.target.value as typeof sign)}><option value="">Choose…</option><option value="money_in">Money in</option><option value="money_out">Money out</option></Select>
            </Field>
          )}
          {s.needs.postingDate && (
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={posting} onChange={(e) => setPosting(e.target.checked)} className="mt-1" /> This file only has posting dates. Use them as the transaction dates (each row stays marked as posting-date based).</label>
          )}
        </>
      )}
      <div>
        <p className="mb-1 text-sm font-medium">Preview ({preview.rows.length} rows{preview.errors.length ? `, ${preview.errors.length} unreadable` : ""})</p>
        <ul className="divide-y divide-line rounded-lg border border-line text-xs" data-testid="tabular-preview">
          {preview.rows.slice(0, 6).map((r) => (
            <li key={r.rowRef} className="flex justify-between gap-2 px-2 py-1"><span className="truncate">{!applied && s.needs.dateFormat && !dateFormat ? "Date to confirm" : fmtDate(r.txnDate)} · {r.description}</span>{!applied && s.needs.sign && !sign ? <span className="tabular-nums text-ink-muted">{fmt(Math.abs(r.amountMinor), r.currency)} · in or out?</span> : <Amount minor={r.amountMinor} currency={r.currency} />}</li>
          ))}
          {preview.errors.slice(0, 3).map((e) => <li key={e.rowRef} className="px-2 py-1 text-negative-600">Row {e.rowRef}: {e.message}</li>)}
        </ul>
      </div>
      <ErrorNote message={error} />
      <Button onClick={importIt} disabled={blocked}>Import these transactions</Button>
    </div>
  );
}

function TextDoc({ doc, accountId, month, aiOn }: { doc: Extract<Doc, { kind: "text" }>; accountId: string; month: string; aiOn: boolean }) {
  const { ws, update, aiCode } = useFinance();
  const account = ws!.engine.accounts.find((a) => a.id === accountId)!;
  const [dateFormat, setDateFormat] = useState<StatementDateFormat | "">("");
  const [unsigned, setUnsigned] = useState<"" | "money_out" | "money_in">("");
  const [reading, setReading] = useState<{ doc: InterpretedDocument; source: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lines = doc.pages.flatMap((p) => p.lines);
  if (lines.length === 0) return <ErrorNote message="This PDF has no text layer (a scanned image). Scanned documents are not supported: export a CSV/Excel file or a text PDF, or enter the transactions manually below." />;
  const check = reading ? validateInterpretedRows(doc.pages, reading.doc, account.currency) : null;
  const importIt = () => {
    if (!reading) return;
    const err = update((w) => {
      const out = extractInterpreted(w, { fileName: doc.name, fingerprint: doc.fingerprint, kind: doc.pdf ? "pdf" : "text", pages: doc.pages, interpretation: reading.doc, accountId, month });
      setDone(`${out.document?.imported ?? 0} transactions imported into ${account.alias}, each checked against its line in the document.`);
      return out.ws;
    });
    setError(err);
  };
  if (done) return <Done text={done} />;
  return (
    <div className="space-y-3">
      <details>
        <summary className="cursor-pointer text-sm font-medium">Document text ({lines.length} lines)</summary>
        <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-surface-muted p-2 text-[11px]">{lines.map((l) => `${l.line}: ${l.text}`).join("\n")}</pre>
      </details>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Date format in this document"><Select aria-label="Document date format" value={dateFormat} onChange={(e) => setDateFormat(e.target.value as StatementDateFormat)}><option value="">Choose…</option>{STATEMENT_DATE_FORMATS.map((f) => <option key={f}>{f}</option>)}</Select></Field>
        <Field label="Amounts without a sign or DR/CR are…"><Select aria-label="Unsigned amounts are" value={unsigned} onChange={(e) => setUnsigned(e.target.value as typeof unsigned)}><option value="">Choose…</option><option value="money_out">Money out</option><option value="money_in">Money in</option></Select></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={!dateFormat || !unsigned} onClick={() => setReading({ doc: readStatementLines(doc.pages, { dateFormat: dateFormat as StatementDateFormat, currency: account.currency, unsigned: unsigned as "money_out" }), source: "Read by MoneyBhai's line reader (deterministic, no AI) — check every row." })}>Read transaction lines</Button>
        {aiOn && isBuiltInSample(doc) && (
          <Button size="sm" variant="secondary" onClick={async () => {
            const out = await aiInterpretText(new RemoteAiRunner({ accessCode: aiCode }), ws!, { fileName: doc.name, pages: doc.pages, accountId }, { kind: "approved_synthetic", datasetId: DEMO_DATASET.id });
            const r = describeAiResult(out);
            if (r.usable && r.data) { setError(null); setReading({ doc: r.data, source: `${r.label}; every row was checked against its line.` }); }
            else setError(`${r.label}. Use “Read transaction lines” instead (no AI).`);
          }}><Bot className="size-4" aria-hidden /> Ask AI to read the built-in sample</Button>
        )}
      </div>
      {aiOn && (
        <p className="text-xs text-ink-muted" data-testid="text-ai-note">
          {isBuiltInSample(doc)
            ? "Demonstration: live AI reads MoneyBhai's built-in synthetic sample statement (the server's own copy, identical to this file); every row it returns is checked against this file's lines."
            : "AI reading of PDF and text statements is planned for a later milestone. This file is read on this device by MoneyBhai's line reader (no AI); nothing is sent."}
        </p>
      )}
      {reading && (
        <div className="space-y-2">
          <Badge tone={reading.doc.by === "deterministic-line-reader" ? "neutral" : "caution"} className="max-w-full whitespace-normal rounded-lg">{reading.source}</Badge>
          <ul className="divide-y divide-line rounded-lg border border-line text-xs">
            {reading.doc.rows.map((r) => (
              <li key={`${r.page}-${r.line}`} className="flex justify-between gap-2 px-2 py-1"><span className="truncate">line {r.line} · {r.dateText} · {r.description}</span><span className={r.direction === "money_out" ? "text-ink" : "text-brand-700"}>{r.direction === "money_out" ? "out" : "in"} {r.amountText}</span></li>
            ))}
          </ul>
          {check && check.errors.length > 0 && <ErrorNote message={`Not importable: ${check.errors.slice(0, 4).join(" · ")}`} />}
        </div>
      )}
      <ErrorNote message={error} />
      <Button onClick={importIt} disabled={!reading || !!check?.errors.length || !reading.doc.rows.length}>Import these transactions</Button>
    </div>
  );
}

export function ManualEntry({ month }: { month: string }) {
  const { ws, decide } = useFinance();
  const cats = activeCategories(ws!);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ accountId: "", date: `${month}-01`, assigned: false, description: "", direction: "money_out", amount: "", type: "personal_expense" as TransactionType, categoryId: "", evidence: "" });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const acc = ws!.engine.accounts.find((a) => a.id === f.accountId);
  return (
    <Card data-testid="manual-entry">
      <CardHeader>
        <div><CardTitle>Add a transaction manually</CardTitle><CardDescription>For a payment that is on no statement (cash, a bill paid by someone else, a missing receipt).</CardDescription></div>
        <Button size="sm" variant="secondary" onClick={() => setOpen(!open)}>{open ? "Close" : "Add manually"}</Button>
      </CardHeader>
      {open && (
        <CardContent className="grid gap-2 sm:grid-cols-3">
          <Field label="Account"><Select aria-label="Manual account" value={f.accountId} onChange={(e) => setF({ ...f, accountId: e.target.value })}><option value="">Choose…</option>{ws!.engine.accounts.filter((a) => !a.archived).map((a) => <option key={a.id} value={a.id}>{a.alias}</option>)}</Select></Field>
          <Field label="Date"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={f.assigned} onChange={(e) => setF({ ...f, assigned: e.target.checked })} /> I don&apos;t know the exact date (accounting date)</label>
          <Field label="Description" className="sm:col-span-2"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <Field label={`Amount${acc ? ` (${acc.currency})` : ""}`}><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Direction"><Select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="money_out">Money out</option><option value="money_in">Money in</option></Select></Field>
          <Field label="Type"><Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as TransactionType })}>{CHOOSABLE_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}</Select></Field>
          {["personal_expense", "merchant_refund", "loan_interest_fees"].includes(f.type) && <Field label="Category"><Select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">Choose…</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
          <Field label="Where this comes from" hint="e.g. receipt, my note" className="sm:col-span-3"><Input value={f.evidence} onChange={(e) => setF({ ...f, evidence: e.target.value })} /></Field>
          <div className="sm:col-span-3">
            <ErrorNote message={error} />
            {saved && <Done text={saved} />}
            <Button size="sm" disabled={!f.accountId || !f.description || !f.amount || !f.evidence} onClick={() => {
              const statement = `Entered manually in MoneyBhai: ${f.description}, ${f.amount} ${acc?.currency ?? ""}, ${f.direction === "money_out" ? "money out" : "money in"}${f.assigned ? ", accounting date assigned because the exact date is unknown" : ""}.`;
              const err = decide([{ kind: "manual_entry", accountId: f.accountId, date: f.date, description: f.description, direction: f.direction, amount: f.amount, currency: acc?.currency ?? null, classification: { type: f.type, categoryId: ["personal_expense", "merchant_refund", "loan_interest_fees"].includes(f.type) ? f.categoryId || null : null, incomeSourceId: null }, baseAmount: null, evidence: f.evidence, note: null, notDuplicateConfirmed: false, dateBasis: f.assigned ? "assigned" : "actual", userStatement: statement }]);
              setError(err);
              if (!err) setSaved(`Added: ${f.description}.`);
            }}>Save manual transaction</Button>
          </div>
        </CardContent>
      )}
    </Card>
  );
}
