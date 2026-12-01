"use client";

import { Download, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { AiDiagnostics } from "@/components/finance/ai-diagnostics";
import { LoadingState } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { aiModeLabel } from "@/components/shell/top-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import { backupOf } from "@/lib/app/state";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { APPROVED_CLASSIFICATION_FIXTURES, APPROVED_PROFILE_CONTEXTS } from "@/lib/ai/approved-classification.generated";
import { matchProfileContext } from "@/lib/ai/classification-assist";
import { isMoneyBhaiWorkbook, restoreMoneyBhaiWorkbook } from "@/lib/reconciliation";
import { ACCOUNT_KINDS } from "@/lib/reconciliation/schemas";

const KIND_LABELS: Record<(typeof ACCOUNT_KINDS)[number], string> = {
  bank: "Bank account", credit_card: "Credit card", debit_card: "Debit card", forex_card: "Forex / travel card", wallet: "Wallet / payment app",
  savings: "Savings", investment: "Investment", loan: "Loan", cash: "Cash",
};
const INCOME_KINDS = ["salary", "freelance", "business", "rental", "other"] as const;
const said = (what: string) => `Chosen in MoneyBhai Settings: ${what}`;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SettingsScreen() {
  const { ready, ws, app, decide, demo, ai, aiCode, setAiCode, restore, resetDemo, deleteProfile, storage, startSynthetic } = useFinance();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | "reset" | "delete" | { restore: unknown }>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  if (!ready) return <LoadingState />;
  if (!ws) return null;
  const p = ws.engine.profile;
  const act = (d: unknown) => { const err = decide([d]); setError(err); if (!err) setNote("Saved."); return err; };

  return (
    <>
      <PageHeader title="Settings" description={`${p.name} · settings apply to this profile only.`} />
      <div className="mb-4 space-y-2">
        <ErrorNote message={error} />
        {note && !error && <p className="text-sm text-brand-700" role="status">{note}</p>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Card>
          <CardHeader><div><CardTitle>Profile</CardTitle><CardDescription>Set when the profile was created. The base currency is fixed because approved months are recorded in it.</CardDescription></div></CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-2 text-sm" data-testid="profile-facts">
              <dt className="text-ink-muted">Name</dt><dd>{p.name}{demo && <Badge tone="caution" className="ml-2">Synthetic demo</Badge>}</dd>
              <dt className="text-ink-muted">Country</dt><dd>{p.country}</dd>
              <dt className="text-ink-muted">Base currency</dt><dd>{p.baseCurrency}</dd>
              <dt className="text-ink-muted">Timezone</dt><dd>{p.timezone}</dd>
              <dt className="text-ink-muted">Approved months</dt><dd>{Object.keys(ws.engine.closures).length}</dd>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>Housing and cash</CardTitle><CardDescription>Housing questions are asked only when you list housing expenses. Changes apply to open months; approved months keep their snapshot.</CardDescription></div></CardHeader>
          <CardContent><Policies key={`${(ws.housingExpenses ?? []).join("|")}-${p.sharedHousing}-${p.cashPolicy}`} onSave={act} /></CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>Accounts</CardTitle><CardDescription>Only an alias and the last four digits are stored — never a full account or card number.</CardDescription></div></CardHeader>
          <CardContent className="space-y-2">
            <ul className="space-y-1 text-sm" data-testid="account-list">
              {ws.engine.accounts.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <span>{a.alias}{a.last4 ? ` ··${a.last4}` : ""} <span className="text-ink-muted">· {KIND_LABELS[a.kind as keyof typeof KIND_LABELS] ?? a.kind} · {a.currency}</span></span>
                  {a.archived && <Badge>Archived</Badge>}
                </li>
              ))}
              {ws.engine.accounts.length === 0 && <li className="text-ink-muted">No accounts yet. New accounts are also added when you upload a statement.</li>}
            </ul>
            <NewAccount currency={p.baseCurrency} taken={ws.engine.accounts.map((a) => a.id)} onSave={act} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>Income sources</CardTitle><CardDescription>Credits matching a source&apos;s keywords are suggested as that income; you confirm them in review.</CardDescription></div></CardHeader>
          <CardContent className="space-y-2">
            <ul className="space-y-1 text-sm">
              {p.incomeSources.map((s) => <li key={s.id} className="rounded-lg border border-line px-3 py-2">{s.name} <span className="text-ink-muted">· {s.kind}{s.keywords.length ? ` · matches ${s.keywords.join(", ")}` : ""}</span></li>)}
              {p.incomeSources.length === 0 && <li className="text-ink-muted">No income sources yet.</li>}
            </ul>
            <NewIncome taken={p.incomeSources.map((s) => s.id)} onSave={act} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>AI assistance</CardTitle><CardDescription>Optional. MoneyBhai works fully without it.</CardDescription></div></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p data-testid="ai-status"><Badge tone={aiModeLabel(ai, demo).tone}>{aiModeLabel(ai, demo).text}</Badge></p>
            <ul className="list-disc space-y-1 pl-5 text-ink-muted">
              <li>Calculations, reconciliation, approval and the ledger are always done by MoneyBhai&apos;s deterministic engine — never by AI.</li>
              <li>Your statements and records never leave this device. Private-data AI processing is disabled in this release{ai?.privateDataAllowed ? " by default; the server allows it but this app does not send private data" : ""}.</li>
              <li>Live AI, when the server owner has configured a free-tier provider, runs only on the built-in synthetic demo data. Every AI result is marked as a suggestion and needs your approval.</li>
            </ul>
            {(ai?.diagnosticsAvailable || (ai?.configured && ai.accessCodeRequired)) && (
              <Field label="Owner access code for live AI" hint="Kept in memory for this tab only; never saved. Without it, the server answers in local mode.">
                <Input type="password" autoComplete="off" value={aiCode} onChange={(e) => setAiCode(e.target.value)} aria-label="AI access code" />
              </Field>
            )}
            <AiDiagnostics />
          </CardContent>
        </Card>

        <Card data-testid="synthetic-profiles">
          <CardHeader><div><CardTitle>Synthetic AI classification profiles</CardTitle><CardDescription>Fictional profiles with different category set-ups, for trying AI transaction classification on MoneyBhai&apos;s approved synthetic statements. Your own profiles never use AI in this release.</CardDescription></div></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {demo && ws && (() => {
              const ctx = matchProfileContext(ws);
              return <p data-testid="synthetic-context-status" className={ctx ? "font-medium text-brand-800" : "text-ink-muted"}>{ctx ? `This profile matches the approved synthetic context “${ctx.label}”.` : "This profile is not an unchanged approved synthetic context — AI transaction classification is off for it."}</p>;
            })()}
            <ul className="space-y-2">
              {APPROVED_PROFILE_CONTEXTS.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line p-3">
                  <span className="min-w-0">{c.label}</span>
                  <Button size="sm" variant="secondary" data-testid={`synthetic-open-${c.id}`} onClick={() => { startSynthetic(c.id); router.push("/reconcile"); }}>Open</Button>
                </li>
              ))}
            </ul>
            <p className="break-words text-ink-muted">
              Approved synthetic statements to upload in Monthly Reconciliation (each to the synthetic account of its currency):{" "}
              {APPROVED_CLASSIFICATION_FIXTURES.map((f, i) => (
                <span key={f.id}>{i ? " · " : ""}<a className="break-all underline" href={f.id === "es" ? `/samples/statement-schemas/${f.fileName}` : `/samples/transaction-classification/${f.fileName}`} download>{f.fileName}</a> ({f.account.currency})</span>
              ))}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>Your data</CardTitle><CardDescription>Records are stored locally in this browser ({storage === "indexeddb" ? "IndexedDB" : storage === "memory" ? "memory only — storage is unavailable, so nothing survives a reload" : "checking…"}). There is no account and no cloud database; clearing site data deletes them.</CardDescription></div></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" data-testid="backup-download" onClick={() => { download(`moneybhai-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backupOf(app), null, 1)); setNote("Backup downloaded. It contains all profiles on this device — keep it private."); }}><Download className="size-4" aria-hidden /> Download backup</Button>
              <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}><Upload className="size-4" aria-hidden /> Restore from backup</Button>
              <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" data-testid="backup-file" onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try { setConfirm({ restore: JSON.parse(await f.text()) }); } catch { setError("This file is not valid JSON."); }
              }} />
            </div>
            <div className="space-y-2 rounded-xl border border-dashed border-line p-3">
              <p className="font-medium">Import historical financial workbook</p>
              <p className="text-ink-muted">Bring in your own Excel tracker (any layout): your history, categories and the way you classify money. Read on this device only; reviewed and approved by you.</p>
              <Link href="/migrate" className="inline-flex h-9 items-center rounded-lg border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-muted">Import historical financial workbook</Link>
            </div>
            <HistoryImport />
            <p className="text-ink-muted">A backup holds every profile on this device: settings, imported transactions, decisions and approved months. Original statement files are not included.</p>
            <div className="flex flex-wrap gap-2 border-t border-line pt-3">
              {demo && <Button size="sm" variant="secondary" onClick={() => setConfirm("reset")}>Reset demo</Button>}
              <Button size="sm" variant="danger" onClick={() => setConfirm("delete")}>Delete this profile</Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Dialog open={confirm !== null} onClose={() => setConfirm(null)} title={confirm === "reset" ? "Reset the demo?" : confirm === "delete" ? `Delete ${p.name}?` : "Restore this backup?"}>
        <p className="text-sm">
          {confirm === "reset" ? "The synthetic demo goes back to its starting state and the synthetic classification profiles are removed (you can open them again). Your own profiles are not touched."
            : confirm === "delete" ? `Every month, transaction, rule and approval in ${p.name} is removed from this device. This cannot be undone unless you have a backup.`
            : `Every profile currently on this device (${Object.keys(app.workspaces).length}) is replaced by the profiles in the backup.`}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button variant="danger" data-testid="confirm-destructive" onClick={() => {
            if (confirm === "reset") { resetDemo(); setNote("Demo reset."); router.push("/reconcile"); }
            else if (confirm === "delete") { deleteProfile(p.id); router.push("/"); }
            else if (confirm) { const err = restore(confirm.restore); setError(err); if (!err) setNote("Backup restored."); }
            setConfirm(null);
          }}>{confirm === "reset" ? "Reset demo" : confirm === "delete" ? "Delete profile" : "Replace with backup"}</Button>
        </div>
      </Dialog>
    </>
  );
}

function Policies({ onSave }: { onSave: (d: unknown) => string | null }) {
  const { ws } = useFinance();
  const p = ws!.engine.profile;
  const [list, setList] = useState((ws!.housingExpenses ?? []).join(", "));
  const [shared, setShared] = useState(p.sharedHousing);
  const [cash, setCash] = useState(p.cashPolicy);
  const items = list.split(",").map((s) => s.trim()).filter(Boolean);
  return (
    <div className="space-y-3 text-sm">
      <Field label="Housing expenses you pay" hint="Comma-separated, e.g. Rent, Electricity. Leave empty if you have none.">
        <Input aria-label="Housing expenses" value={list} onChange={(e) => setList(e.target.value)} />
      </Field>
      <label className="flex items-center gap-2"><input type="checkbox" checked={shared} disabled={!items.length} onChange={(e) => setShared(e.target.checked)} /> I share my home and pay only part of these costs</label>
      <Field label="Cash withdrawals">
        <Select value={cash} onChange={(e) => setCash(e.target.value as typeof cash)}>
          <option value="withdrawal_expense">Count a withdrawal as spending when I take it out</option>
          <option value="cash_wallet">Track cash as a wallet; count spending when I record it</option>
        </Select>
      </Field>
      <Button size="sm" onClick={() => onSave({ kind: "update_policy", housingExpenses: items, sharedHousing: items.length ? shared : false, cashPolicy: cash, userStatement: said(`housing expenses: ${items.join(", ") || "none"}; shared home: ${items.length && shared ? "yes" : "no"}; cash: ${cash}`) })}>Save</Button>
    </div>
  );
}

function NewAccount({ currency, taken, onSave }: { currency: string; taken: string[]; onSave: (d: unknown) => string | null }) {
  const [alias, setAlias] = useState("");
  const [kind, setKind] = useState<(typeof ACCOUNT_KINDS)[number]>("bank");
  const [cur, setCur] = useState(currency);
  const [last4, setLast4] = useState("");
  const id = slug(alias);
  return (
    <div className="grid gap-2 rounded-xl border border-dashed border-line p-3 sm:grid-cols-4">
      <Field label="Account alias"><Input aria-label="Account alias" value={alias} onChange={(e) => setAlias(e.target.value)} /></Field>
      <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>{ACCOUNT_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}</Select></Field>
      <Field label="Currency"><Input value={cur} maxLength={3} onChange={(e) => setCur(e.target.value.toUpperCase())} /></Field>
      <Field label="Last 4 digits (optional)"><Input inputMode="numeric" maxLength={4} value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))} /></Field>
      <div className="sm:col-span-4"><Button size="sm" disabled={!id || taken.includes(id) || !/^[A-Z]{3}$/.test(cur) || (last4.length > 0 && last4.length !== 4)} onClick={() => { if (!onSave({ kind: "add_account", account: { id, alias: alias.trim(), kind, currency: cur, last4: last4 || null }, userStatement: said(`add the account ${alias.trim()} (${KIND_LABELS[kind]}, ${cur})`) })) { setAlias(""); setLast4(""); } }}>Add account</Button></div>
    </div>
  );
}

function NewIncome({ taken, onSave }: { taken: string[]; onSave: (d: unknown) => string | null }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<(typeof INCOME_KINDS)[number]>("salary");
  const [keywords, setKeywords] = useState("");
  const id = slug(name);
  const kw = keywords.split(",").map((s) => s.trim().toUpperCase()).filter((s) => s.length >= 2);
  return (
    <div className="grid gap-2 rounded-xl border border-dashed border-line p-3 sm:grid-cols-3">
      <Field label="Income source"><Input aria-label="Income source name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>{INCOME_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</Select></Field>
      <Field label="Statement keywords"><Input value={keywords} placeholder="e.g. ACME PAYROLL" onChange={(e) => setKeywords(e.target.value)} /></Field>
      <div className="sm:col-span-3"><Button size="sm" disabled={!id || taken.includes(id)} onClick={() => { if (!onSave({ kind: "add_income_source", source: { id, name: name.trim(), kind, keywords: kw }, userStatement: said(`add the income source ${name.trim()}`) })) { setName(""); setKeywords(""); } }}>Add income source</Button></div>
    </div>
  );
}

/** Restores approved months from a MoneyBhai consolidated workbook (the Excel download), e.g. on another device. */
function HistoryImport() {
  const { update } = useFinance();
  const [file, setFile] = useState<{ name: string; fingerprint: string; sheets: Awaited<ReturnType<typeof readWorkbook>> } | null>(null);
  const [ok, setOk] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isOurs = file ? isMoneyBhaiWorkbook(file.sheets) : false;
  return (
    <div className="space-y-2 rounded-xl border border-dashed border-line p-3">
      <p className="font-medium">Restore months from a MoneyBhai workbook</p>
      <p className="text-ink-muted">Choose an Excel workbook downloaded from MoneyBhai&apos;s Overview. Its approved months are restored exactly as approved; nothing is recalculated or guessed. The file is read in this browser and not changed.</p>
      <input type="file" accept=".xlsx" aria-label="MoneyBhai workbook" data-testid="workbook-file" className="text-sm" onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        setMsg(null); setError(null); setOk(false); setFile(null);
        if (!f) return;
        try {
          const bytes = new Uint8Array(await f.arrayBuffer());
          setFile({ name: f.name, fingerprint: await sha256HexBytes(bytes), sheets: await readWorkbook(bytes) });
        } catch { setError("This file could not be read as an Excel workbook."); }
      }} />
      {file && !isOurs && <p className="text-caution-800">“{file.name}” is not a MoneyBhai workbook. Importing another layout needs every column and label confirmed; that mapping review is available through the reconciliation skill (<code>npm run skill -- history</code>) and is not yet in the app.</p>}
      {file && isOurs && (
        <>
          <p>“{file.name}” · sheets: {file.sheets.map((x) => x.name).join(", ")}</p>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={ok} onChange={(e) => setOk(e.target.checked)} /> Restore the approved months in this workbook into this profile.</label>
          <Button size="sm" disabled={!ok} onClick={() => {
            let out: ReturnType<typeof restoreMoneyBhaiWorkbook> | null = null;
            const err = update((w) => { out = restoreMoneyBhaiWorkbook(w, { fileName: file.name, fingerprint: file.fingerprint, sheets: file.sheets, userStatement: `Confirmed in MoneyBhai Settings: restore the approved months in ${file.name}.` }); return out.ws; });
            setError(err);
            const o = out as ReturnType<typeof restoreMoneyBhaiWorkbook> | null;
            if (!err && o) { setMsg(`Restored ${o.restoredMonths.length ? o.restoredMonths.join(", ") : "no months"}.${o.skippedMonths.map((x) => ` Skipped ${x.month}: ${x.reason}`).join("")}`); setFile(null); }
          }}>Restore months</Button>
        </>
      )}
      {msg && <p className="text-brand-700" role="status">{msg}</p>}
      <ErrorNote message={error} />
    </div>
  );
}
