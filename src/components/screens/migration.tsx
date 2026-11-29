"use client";

import { CheckCircle2, FileSpreadsheet } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { OnboardingScreen } from "@/components/screens/onboarding";
import { BlockerList } from "@/components/reconcile/blockers";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import {
  ROLE_LABELS,
  applyAccountChoices,
  applyCategoryChoices,
  approveHistoricalMonths,
  approvedHistoricalRecords,
  confirmHistoricalHousing,
  dryRun,
  extractWrittenRules,
  historicalHousingRows,
  historicalMonths,
  importPlan,
  inspectWorkbook,
  layoutNeeds,
  learnPatterns,
  nextMonthAfterHistory,
  patternConflicts,
  plannedCategoryName,
  patternRuleDecision,
  planLabels,
  proposeCategories,
  suggestLabels,
  suggestLayouts,
  writtenRuleDecision,
  type CategoryChoice,
  type LayoutMapping,
  type MigrationPlan,
  type PatternProposal,
  type SheetInspection,
  type SheetRole,
} from "@/lib/app/migration";
import { STATEMENT_DATE_FORMATS, type StatementDateFormat } from "@/lib/dates";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import type { SheetGrid } from "@/lib/finance/workbook";
import type { TransactionType } from "@/lib/finance/types";
import { fmt, fmtMonth, TYPE_LABELS } from "@/lib/format";
import { ensureMonth, isMoneyBhaiWorkbook, TRANSACTION_TYPES, type Workspace } from "@/lib/reconciliation";

const STEPS = ["Workbook", "Sheets", "Columns", "Labels", "Categories", "Check & import", "Review & approve", "Rules"] as const;
const TYPES = TRANSACTION_TYPES.filter((t) => t !== "shared_expense" && t !== "reimbursement") as TransactionType[];
const said = (what: string) => `Confirmed in MoneyBhai historical migration: ${what}`;

interface Loaded {
  name: string;
  fingerprint: string;
  grids: SheetGrid[];
  inspection: SheetInspection[];
}

export function MigrationScreen() {
  const { ws, update, decide, setMonth } = useFinance();
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<Loaded | null>(null);
  const [roles, setRoles] = useState<Record<string, SheetRole>>({});
  const [layouts, setLayouts] = useState<LayoutMapping[]>([]);
  const [labels, setLabels] = useState<MigrationPlan["labels"]>({ types: {}, categories: {}, accounts: {} });
  const [createAccounts, setCreateAccounts] = useState<string[]>([]);
  const [defaultAccountId, setDefaultAccountId] = useState("");
  const [categories, setCategories] = useState<CategoryChoice[]>([]);
  const [leftOut, setLeftOut] = useState<MigrationPlan["leftOut"]>([]);
  const [confirmed, setConfirmed] = useState<MigrationPlan["confirmedAmounts"]>([]);
  const [importOk, setImportOk] = useState(false);
  const [categoryOnly, setCategoryOnly] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Unfinished progress survives an accidental refresh (this tab only). The workbook itself is never stored:
  // choosing the same file again (same fingerprint) restores the choices.
  const draftKey = `moneybhai-migration-draft:${ws?.engine.profile.id ?? "none"}`;
  const [savedDraft] = useState<Draft | null>(() => readDraft(draftKey));
  useEffect(() => {
    // Only unfinished work before the import is kept; once imported, the records live in the profile itself.
    if (!file || step > 5) return;
    writeDraft(draftKey, { fingerprint: file.fingerprint, fileName: file.name, step, roles, layouts, labels, createAccounts, defaultAccountId, categories, leftOut, confirmed, categoryOnly });
  }, [draftKey, file, step, roles, layouts, labels, createAccounts, defaultAccountId, categories, leftOut, confirmed, categoryOnly]);

  const plan = useMemo<MigrationPlan | null>(() => (file ? { fileName: file.name, fingerprint: file.fingerprint, roles, layouts, labels, defaultAccountId, leftOut, confirmedAmounts: confirmed } : null), [file, roles, layouts, labels, defaultAccountId, leftOut, confirmed]);
  const counts = useMemo(() => (file && plan && ws ? planLabels(file.grids, plan) : null), [file, plan, ws]);
  const check = useMemo(() => (file && plan && ws && plan.defaultAccountId && step >= 5 ? safe(() => dryRun(ws, file.grids, plan)) : null), [file, plan, ws, step]);
  if (!ws) return <OnboardingScreen afterCreate="/migrate" intro="First, tell MoneyBhai about you: your currency and the accounts your workbook uses. Next you will choose your workbook; your categories come from it." />;

  const load = async (f: File) => {
    setError(null);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const grids = await readWorkbook(bytes);
      if (isMoneyBhaiWorkbook(grids)) return setError("This is a workbook exported by MoneyBhai. Use Settings → Your data → “Restore months from a MoneyBhai workbook” instead; it restores approved months exactly.");
      const inspection = inspectWorkbook(grids);
      const fingerprint = await sha256HexBytes(bytes);
      setFile({ name: f.name, fingerprint, grids, inspection });
      const d = readDraft(draftKey);
      if (d && d.fingerprint === fingerprint) {
        setRoles(d.roles);
        setLayouts(d.layouts);
        setLabels(d.labels);
        setCreateAccounts(d.createAccounts);
        setDefaultAccountId(d.defaultAccountId);
        setCategories(d.categories);
        setLeftOut(d.leftOut);
        setConfirmed(d.confirmed);
        setCategoryOnly(d.categoryOnly);
        setNotes([`Resumed your unfinished migration of “${f.name}” where you left off. Nothing was imported in the meantime unless you had already pressed Import.`]);
        setStep(Math.max(1, d.step));
        return;
      }
      setRoles(Object.fromEntries(inspection.map((s) => [s.name, s.suggestedRole])));
      setDefaultAccountId(ws.engine.accounts.find((a) => !a.archived)?.id ?? "");
      setStep(1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The workbook could not be read.");
    }
  };

  // Going forward again keeps every choice already made; only new sheets, labels or categories get suggestions.
  const goColumns = () => {
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
    setLayouts(suggestLayouts(file!.grids, file!.inspection, roles).map((f) => layouts.find((l) => same(l.sheets, f.sheets)) ?? f));
    setStep(2);
  };
  const goLabels = () => {
    let l = suggestLabels(ws, planLabels(file!.grids, { ...plan!, labels }), labels);
    l = suggestLabels(ws, planLabels(file!.grids, { ...plan!, labels: l }), l);
    setLabels(l);
    setStep(3);
  };
  const goCategories = () => {
    const defs = Object.fromEntries(file!.inspection.filter((s) => roles[s.name] === "categories").flatMap((s) => file!.grids.find((g) => g.name === s.name)!.rows.map((r) => [String(r[0] ?? "").trim(), String(r[1] ?? "").trim()])).filter(([k]) => k));
    setCategories(proposeCategories(ws, counts!.categories, labels, defs).map((p) => categories.find((c) => c.label === p.label) ?? p));
    setStep(4);
  };

  /** Apply accounts and categories (needed by both a full import and a category-only migration). */
  const prepare = (w: Workspace) => {
    const acc = applyAccountChoices(w, createAccounts, said(`add accounts for workbook labels ${createAccounts.join(", ")}`));
    const cat = applyCategoryChoices(acc.ws, categories, said(`migrate categories from ${file!.name}`));
    const nextLabels = { ...labels, accounts: { ...labels.accounts, ...acc.accounts }, categories: { ...labels.categories, ...cat.categories } };
    return { ws: cat.ws, labels: nextLabels, created: cat.created };
  };

  const doImport = () => {
    setError(null);
    let out: string[] = [];
    let nextLabels = labels;
    const err = update((w) => {
      const p = prepare(w);
      nextLabels = p.labels;
      const r = importPlan(p.ws, file!.grids, { ...plan!, labels: p.labels }, said(`import ${file!.name} (sheets ${Object.entries(roles).filter(([, r]) => r !== "skip" && r !== "rules" && r !== "categories").map(([n]) => n).join(", ")}) as draft historical months with the mapping shown; these are my final historical records`));
      out = [`Imported ${r.imported} transaction(s) as draft months: ${r.months.map((m) => fmtMonth(m)).join(", ") || "none"}.${p.created.length ? ` Categories created: ${p.created.join(", ")}.` : ""}`, ...r.notes];
      return r.ws;
    });
    setError(err);
    if (!err) {
      clearDraft(draftKey);
      setLabels(nextLabels);
      setCreateAccounts([]);
      setNotes(out);
      setStep(6);
    }
  };

  const doCategoryOnly = () => {
    setError(null);
    let created: string[] = [];
    let nextLabels = labels;
    const err = update((w) => {
      const p = prepare(w);
      created = p.created;
      nextLabels = p.labels;
      return p.ws;
    });
    setError(err);
    if (!err) {
      clearDraft(draftKey);
      setLabels(nextLabels);
      setCreateAccounts([]);
      setCategoryOnly(true);
      setNotes([`Categories migrated${created.length ? `: ${created.join(", ")}` : " (all mapped to existing categories)"}. No historical records were created, so the Overview has no historical figures.`]);
      setStep(7);
    }
  };

  return (
    <>
      <PageHeader title="Import existing finances" description="Bring your own financial workbook into MoneyBhai: your categories, your history and the way you classify money. The workbook is read in this browser, never uploaded, never sent to any AI service and never changed." />
      <ol className="mb-4 flex flex-wrap gap-1 text-xs" aria-label="Migration progress">
        {STEPS.map((s, i) => (
          <li key={s} className={`rounded-full px-2.5 py-1 ${i === step ? "bg-brand-50 font-medium text-brand-800" : i < step ? "text-brand-700" : "text-ink-muted"}`} data-testid={`migration-step-${i}`}>
            {i < step ? <CheckCircle2 className="mr-1 inline size-3.5" aria-hidden /> : null}
            {i + 1}. {s}
          </li>
        ))}
      </ol>
      <ErrorNote message={error} />
      {notes.length > 0 && (
        <div className="mb-3 space-y-1 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-800" role="status" data-testid="migration-notes">
          {notes.map((n) => <p key={n}>{n}</p>)}
        </div>
      )}

      {step === 0 && (
        <Card>
          <CardHeader><div><CardTitle>Choose your workbook</CardTitle><CardDescription>An Excel workbook (.xlsx) where you already keep your finances — monthly sheets, a ledger, income, other entries, categories or written rules. Macros and external links are never run; MoneyBhai reads the stored cell values.</CardDescription></div></CardHeader>
          <CardContent>
            {savedDraft && <p className="mb-2 text-sm text-ink-muted" data-testid="draft-note">You have an unfinished migration of “{savedDraft.fileName}”. Choose the same file to continue where you left off. <button type="button" className="underline" onClick={() => { clearDraft(draftKey); window.location.reload(); }}>Start over</button></p>}
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-line px-4 py-3 text-sm hover:bg-surface-muted">
              <FileSpreadsheet className="size-5" aria-hidden /> Choose a workbook
              <input type="file" accept=".xlsx" className="sr-only" data-testid="history-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void load(f); }} />
            </label>
          </CardContent>
        </Card>
      )}

      {step === 1 && file && (
        <Card>
          <CardHeader><div><CardTitle>What is in “{file.name}”</CardTitle><CardDescription>Choose what each sheet is. Summary and calculation sheets are not imported as transactions; their totals are only compared with the imported rows.</CardDescription></div></CardHeader>
          <CardContent className="space-y-2">
            {file.inspection.map((s) => (
              <div key={s.name} className="grid gap-2 rounded-xl border border-line p-3 text-sm sm:grid-cols-3" data-testid="sheet-row">
                <div className="min-w-0 sm:col-span-2">
                  <p className="font-medium">{s.name} <Badge className="ml-1">{s.shape === "table" ? "table" : s.shape === "text" ? "text / summary" : "empty"}</Badge></p>
                  <p className="text-xs text-ink-muted">{s.reason} {s.rows} non-empty row(s){s.summaryRows ? ` · ${s.summaryRows} total or formula summary row(s) never imported` : ""}{s.dateRange ? ` · ${s.dateRange.from} to ${s.dateRange.to}` : s.dateFormatNeedsChoice ? " · date format to confirm" : ""}</p>
                  {s.headers.length > 0 && <p className="truncate text-xs text-ink-muted">Columns: {s.headers.filter(Boolean).join(" · ")}</p>}
                  {s.categoryValues.length > 0 && <p className="truncate text-xs text-ink-muted">Categories: {s.categoryValues.join(", ")}</p>}
                  {s.currencyHint && s.currencyHint !== ws.engine.profile.baseCurrency && <p className="text-xs text-caution-800">Mentions {s.currencyHint}; this profile reports in {ws.engine.profile.baseCurrency}. Amounts are never converted — import only sheets in {ws.engine.profile.baseCurrency}.</p>}
                </div>
                <Field label="This sheet is"><Select aria-label={`Role of ${s.name}`} value={roles[s.name]} onChange={(e) => setRoles({ ...roles, [s.name]: e.target.value as SheetRole })}>{(Object.keys(ROLE_LABELS) as SheetRole[]).filter((r) => s.shape === "table" || !["transactions", "income", "other_entries"].includes(r)).map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}</Select></Field>
              </div>
            ))}
            <Button onClick={goColumns} disabled={!Object.values(roles).some((r) => r !== "skip")}>Next: columns</Button>
          </CardContent>
        </Card>
      )}

      {step === 2 && file && (
        <div className="space-y-3">
          {layouts.length === 0 && <Card className="p-5 text-sm">No transaction sheets selected. You can still migrate categories and rules: go back and mark a category or rules sheet, or continue.</Card>}
          {layouts.map((l, i) => <LayoutEditor key={l.sheets.join("|")} file={file} layout={l} onChange={(n) => setLayouts(layouts.map((x, j) => (j === i ? n : x)))} />)}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
            <Button onClick={goLabels} disabled={layouts.some((l) => layoutNeeds(l).length > 0)}>Next: labels</Button>
          </div>
        </div>
      )}

      {step === 3 && file && counts && (
        <Card>
          <CardHeader><div><CardTitle>What your labels mean</CardTitle><CardDescription>Each label in your workbook, how many rows use it, and what it is in MoneyBhai. Change any suggestion; “Let MoneyBhai ask” leaves those rows for your review.</CardDescription></div></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1">
              <p className="text-sm font-medium">Types</p>
              {[...counts.types.entries()].map(([label, n]) => (
                <div key={label} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="type-label">
                  <span>{label} <span className="text-xs text-ink-muted">· {n} row(s)</span></span>
                  <Select aria-label={`Type for ${label}`} className="h-8 w-56 text-xs" value={labels.types[label] ?? ""} onChange={(e) => setLabels({ ...labels, types: { ...labels.types, [label]: e.target.value as TransactionType | "" } })}>
                    <option value="">Let MoneyBhai ask</option>
                    {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                  </Select>
                </div>
              ))}
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium">Accounts</p>
              <Field label="Rows without an account label go to"><Select aria-label="Default account" value={defaultAccountId} onChange={(e) => setDefaultAccountId(e.target.value)}>{ws.engine.accounts.filter((a) => !a.archived).map((a) => <option key={a.id} value={a.id}>{a.alias}</option>)}</Select></Field>
              {[...counts.accounts.entries()].map(([label, n]) => (
                <div key={label} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="account-label">
                  <span>{label} <span className="text-xs text-ink-muted">· {n} row(s)</span></span>
                  <Select aria-label={`Account for ${label}`} className="h-8 w-56 text-xs" value={createAccounts.includes(label) ? "__create" : (labels.accounts[label] ?? "")} onChange={(e) => {
                    const v = e.target.value;
                    setCreateAccounts(v === "__create" ? [...new Set([...createAccounts, label])] : createAccounts.filter((x) => x !== label));
                    setLabels({ ...labels, accounts: { ...labels.accounts, [label]: v === "__create" ? "" : v } });
                  }}>
                    <option value="">The default account</option>
                    {ws.engine.accounts.filter((a) => !a.archived).map((a) => <option key={a.id} value={a.id}>{a.alias}</option>)}
                    <option value="__create">Create account “{label}”</option>
                  </Select>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setStep(2)}>Back</Button>
              <Button onClick={goCategories} disabled={!defaultAccountId}>Next: categories</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === 4 && (
        <Card>
          <CardHeader><div><CardTitle>Your categories</CardTitle><CardDescription>Keep your own category names, map them to existing ones, or nest them. Nothing changes until you import. Rent and Miscellaneous keep their housing and fallback roles.</CardDescription></div></CardHeader>
          <CardContent className="space-y-2">
            {categories.length === 0 && <p className="text-sm text-ink-muted">No expense categories found in the selected rows.</p>}
            {categories.map((c, i) => {
              const set = (patch: Partial<CategoryChoice>) => setCategories(categories.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              return (
                <div key={c.label} className="grid gap-2 rounded-xl border border-line p-3 text-sm sm:grid-cols-4" data-testid="category-choice">
                  <div className="sm:col-span-4"><strong>{c.label}</strong> <span className="text-xs text-ink-muted">· {c.count} row(s)</span></div>
                  <Field label="Action"><Select aria-label={`Action for ${c.label}`} value={c.action} onChange={(e) => set({ action: e.target.value as CategoryChoice["action"], targetId: e.target.value === "existing" ? (c.targetId || ws.engine.categories.find((x) => !x.archived)?.id || "") : c.targetId })}><option value="create">Keep as my own category</option><option value="existing">Use an existing category</option></Select></Field>
                  {c.action === "existing" ? (
                    <Field label="Existing category"><Select aria-label={`Existing category for ${c.label}`} value={c.targetId} onChange={(e) => set({ targetId: e.target.value })}>{ws.engine.categories.filter((x) => !x.archived).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
                  ) : (
                    <>
                      <Field label="Name"><Input aria-label={`Name for ${c.label}`} value={c.name} onChange={(e) => set({ name: e.target.value })} /></Field>
                      <Field label="Inside"><Select aria-label={`Parent for ${c.label}`} value={c.parentId ?? (c.parentName ? "__new" : "")} onChange={(e) => set({ parentId: e.target.value && e.target.value !== "__new" ? e.target.value : null, parentName: e.target.value === "__new" ? (c.parentName ?? c.label.split(" › ")[0]) : null })}>
                        <option value="">Its own category</option>
                        {c.parentName && <option value="__new">New: {c.parentName}</option>}
                        {ws.engine.categories.filter((x) => !x.archived && !ws.categoryMeta[x.id]?.parentId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </Select></Field>
                    </>
                  )}
                </div>
              );
            })}
            <p className="text-xs text-ink-muted" data-testid="category-preview">Preview: {categories.filter((c) => c.action === "create").map((c) => `${c.parentName ? `${c.parentName} › ` : c.parentId ? `${ws.engine.categories.find((x) => x.id === c.parentId)?.name} › ` : ""}${plannedCategoryName(ws, c)}`).join(", ") || "no new categories"} will be created (a name already used elsewhere gets its parent in brackets); {categories.filter((c) => c.action === "existing").length} label(s) use existing categories.</p>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setStep(3)}>Back</Button>
              <Button onClick={() => setStep(5)} disabled={categories.some((c) => (c.action === "create" ? !c.name.trim() : !c.targetId))}>Next: check</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === 5 && plan && (
        <CheckStep check={check} plan={plan} leftOut={leftOut} setLeftOut={setLeftOut} confirmed={confirmed} setConfirmed={setConfirmed} importOk={importOk} setImportOk={setImportOk} onImport={doImport} onCategoryOnly={doCategoryOnly} onBack={() => setStep(4)} />
      )}

      {step === 6 && <ReviewStep onDone={() => setStep(7)} />}

      {step === 7 && file && (
        <RulesStep file={file} roles={roles} categoryLabels={labels.categories} categoryOnly={categoryOnly} records={categoryOnly && plan ? safe(() => dryRun(ws, file.grids, plan).rows.filter((r) => r.hint).map((r) => ({ description: r.description, type: r.hint!.type, categoryId: r.hint!.categoryId, amountMinor: r.amountMinor }))) ?? [] : approvedHistoricalRecords(ws)} decide={decide} onNext={(month) => {
          const err = update((w) => ensureMonth(w, month));
          if (err) return setError(err);
          clearDraft(draftKey);
          setMonth(month);
          router.push("/reconcile");
        }} />
      )}
    </>
  );
}

interface Draft {
  fingerprint: string;
  fileName: string;
  step: number;
  roles: Record<string, SheetRole>;
  layouts: LayoutMapping[];
  labels: MigrationPlan["labels"];
  createAccounts: string[];
  defaultAccountId: string;
  categories: CategoryChoice[];
  leftOut: MigrationPlan["leftOut"];
  confirmed: MigrationPlan["confirmedAmounts"];
  categoryOnly: boolean;
}

function readDraft(key: string): Draft | null {
  try {
    const raw = typeof window === "undefined" ? null : window.sessionStorage.getItem(key);
    const d = raw ? (JSON.parse(raw) as Draft) : null;
    return d && typeof d.fingerprint === "string" && Array.isArray(d.layouts) ? d : null;
  } catch {
    return null;
  }
}
function writeDraft(key: string, d: Draft) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(d));
  } catch {
    // Storage unavailable or full: progress simply isn't kept across a refresh.
  }
}
function clearDraft(key: string) {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function safe<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

function LayoutEditor({ file, layout, onChange }: { file: Loaded; layout: LayoutMapping; onChange: (l: LayoutMapping) => void }) {
  const headers = file.inspection.find((s) => s.name === layout.sheets[0])!.headers;
  const b = layout.mapping.base;
  const col = (label: string, value: number | null, set: (v: number | null) => void, aria: string) => (
    <Field label={label}><Select aria-label={aria} value={value ?? ""} onChange={(e) => set(e.target.value === "" ? null : Number(e.target.value))}><option value="">Not in this sheet</option>{headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}</Select></Field>
  );
  const setBase = (patch: Partial<typeof b>) => onChange({ ...layout, mapping: { ...layout.mapping, base: { ...b, ...patch } } });
  const setMap = (patch: Partial<LayoutMapping["mapping"]>) => onChange({ ...layout, mapping: { ...layout.mapping, ...patch } });
  const needs = layoutNeeds(layout);
  return (
    <Card data-testid="layout-card">
      <CardHeader><div><CardTitle>Columns in {layout.sheets.map((s) => `“${s}”`).join(", ")}</CardTitle><CardDescription>Detected from the header row (row {b.headerRow + 1}); correct anything that is wrong.</CardDescription></div></CardHeader>
      <CardContent className="grid gap-2 sm:grid-cols-3">
        {col("Date", b.dateColumn, (v) => setBase({ dateColumn: v }), "Date column")}
        {col("Description", b.descriptionColumn, (v) => setBase({ descriptionColumn: v }), "Description column")}
        <Field label="Amounts are in"><Select aria-label="Amount layout" value={b.amountMode} onChange={(e) => setBase({ amountMode: e.target.value as typeof b.amountMode })}><option value="signed">One amount column</option><option value="debit_credit">Separate debit and credit columns</option></Select></Field>
        {b.amountMode === "debit_credit" ? (
          <>
            {col("Debit (money out)", b.debitColumn, (v) => setBase({ debitColumn: v }), "Debit column")}
            {col("Credit (money in)", b.creditColumn, (v) => setBase({ creditColumn: v }), "Credit column")}
          </>
        ) : (
          col("Amount", b.amountColumn, (v) => setBase({ amountColumn: v }), "Amount column")
        )}
        {col("Type", layout.mapping.typeColumn, (v) => setMap({ typeColumn: v, signFromType: v === null ? false : layout.mapping.signFromType }), "Type column")}
        {col("Category", layout.mapping.categoryColumn, (v) => setMap({ categoryColumn: v }), "Category column")}
        {col("Subcategory", layout.subcategoryColumn, (v) => onChange({ ...layout, subcategoryColumn: v }), "Subcategory column")}
        {col("Account", layout.mapping.accountColumn, (v) => setMap({ accountColumn: v }), "Account column")}
        {layout.dateFormatNeedsChoice && <Field label="Date format"><Select aria-label="Date format" value={layout.dateFormatConfirmed ? b.dateFormat : ""} onChange={(e) => onChange({ ...layout, dateFormatConfirmed: e.target.value !== "", mapping: { ...layout.mapping, base: { ...b, dateFormat: (e.target.value || b.dateFormat) as StatementDateFormat } } })}><option value="">Choose…</option>{STATEMENT_DATE_FORMATS.map((f) => <option key={f}>{f}</option>)}</Select></Field>}
        {b.amountMode === "signed" && (
          <div className="space-y-1 text-sm sm:col-span-3">
            {layout.mapping.typeColumn !== null && (
              <label className="flex items-center gap-2"><input type="checkbox" checked={layout.mapping.signFromType} onChange={(e) => setMap({ signFromType: e.target.checked })} /> All amounts are positive; the Type column decides money in or out</label>
            )}
            {!layout.mapping.signFromType && (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="A positive amount in these sheets is"><Select aria-label="Positive amounts are" value={layout.signConfirmed ? b.positiveMeans : ""} onChange={(e) => onChange({ ...layout, signConfirmed: e.target.value !== "", mapping: { ...layout.mapping, base: { ...b, positiveMeans: (e.target.value || "money_in") as typeof b.positiveMeans } } })}><option value="">Choose…</option><option value="money_out">Money out (spending)</option><option value="money_in">Money in (income, refunds)</option></Select></Field>
                <span className="pb-2 text-xs text-ink-muted">MoneyBhai never guesses signs.</span>
              </div>
            )}
          </div>
        )}
        {needs.length > 0 && <p className="text-xs text-caution-800 sm:col-span-3">{needs.join(" ")}</p>}
      </CardContent>
    </Card>
  );
}

function CheckStep({ check, plan, leftOut, setLeftOut, confirmed, setConfirmed, importOk, setImportOk, onImport, onCategoryOnly, onBack }: {
  check: ReturnType<typeof dryRun> | null;
  plan: MigrationPlan;
  leftOut: MigrationPlan["leftOut"];
  setLeftOut: (x: MigrationPlan["leftOut"]) => void;
  confirmed: MigrationPlan["confirmedAmounts"];
  setConfirmed: (x: MigrationPlan["confirmedAmounts"]) => void;
  importOk: boolean;
  setImportOk: (v: boolean) => void;
  onImport: () => void;
  onCategoryOnly: () => void;
  onBack: () => void;
}) {
  const { ws } = useFinance();
  const [editing, setEditing] = useState<Record<string, string>>({});
  if (!ws) return null;
  const cur = ws.engine.profile.baseCurrency;
  const nav = (
    <div className="flex flex-wrap gap-2">
      <Button variant="ghost" onClick={onBack}>Back</Button>
      {check && <Button onClick={onImport} disabled={check.errors.length > 0 || check.statementOverlap.length > 0 || check.rows.length === 0 || !importOk}>Import as draft months</Button>}
      <Button variant="secondary" onClick={onCategoryOnly}>Migrate categories and rules only</Button>
    </div>
  );
  if (!check) return <Card className="space-y-2 p-5 text-sm"><p>The mapping could not be applied to these sheets. Go back and check the columns, the default account and the category choices.</p>{nav}</Card>;
  const key = (sheet: string, row: number) => `${sheet}|${row}`;
  const override = (sheet: string, row: number, cellValue: string, amount: string) =>
    setConfirmed([...confirmed.filter((c) => !(c.sheet === sheet && c.row === row)), { sheet, row, amount: amount.trim(), userStatement: `The amount for “${sheet}” row ${row} (cell ${cellValue}) is ${amount.trim()}.` }]);
  const undoOverride = (sheet: string, row: number) => setConfirmed(confirmed.filter((c) => !(c.sheet === sheet && c.row === row)));
  const confirmedAt = (sheet: string, row: number) => confirmed.find((c) => c.sheet === sheet && c.row === row);
  const byMonth = check.months.map((m) => {
    const rows = check.rows.filter((r) => r.txnDate.startsWith(m));
    return { m, n: rows.length, inMinor: rows.filter((r) => r.amountMinor > 0).reduce((a, r) => a + r.amountMinor, 0), outMinor: rows.filter((r) => r.amountMinor < 0).reduce((a, r) => a - r.amountMinor, 0) };
  });
  const prerequisites = [
    ...(check.errors.length ? [`${check.errors.length} row(s) below need attention: correct the amount, undo a confirmation, or leave the row out.`] : []),
    ...(check.statementOverlap.length ? [`${check.statementOverlap.map((m) => fmtMonth(m)).join(", ")} is being reconciled from statements: leave those rows out first.`] : []),
    ...(check.rows.length === 0 ? ["No importable rows: go back and check the sheet roles and columns."] : []),
    ...(!importOk ? ["Tick the confirmation that these are your final historical records."] : []),
  ];
  const editor = (k: string, sheet: string, row: number, cellValue: string, initial: string) => (
    <span className="inline-flex flex-wrap items-end gap-1">
      <Input aria-label={`Amount for ${sheet} row ${row}`} className="h-8 w-28 text-xs" value={editing[k] ?? initial} onChange={(e) => setEditing({ ...editing, [k]: e.target.value })} />
      <Button size="sm" variant="secondary" disabled={!(editing[k] ?? initial).trim()} onClick={() => { override(sheet, row, cellValue, editing[k] ?? initial); const n = { ...editing }; delete n[k]; setEditing(n); }}>Save</Button>
      <Button size="sm" variant="ghost" onClick={() => { const n = { ...editing }; delete n[k]; setEditing(n); }}>Cancel</Button>
    </span>
  );
  return (
    <Card>
      <CardHeader><div><CardTitle>Check before importing</CardTitle><CardDescription>Nothing is written yet; every change below is re-checked at once. Imported months become drafts for your review and are official only after you approve them.</CardDescription></div></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p data-testid="dry-run-summary">{check.rows.length} transaction(s) across {check.months.length} month(s) · {check.summaryRows} total/summary row(s) not counted · {plan.leftOut.length} row(s) left out by you{check.formulaAmounts ? ` · ${check.formulaAmounts} amount(s) computed by a formula (kept with the formula as provenance)` : ""}.</p>
        <ul className="divide-y divide-line rounded-lg border border-line" data-testid="dry-run-months">
          {byMonth.map((x) => <li key={x.m} className="flex justify-between gap-2 px-3 py-1.5"><span>{fmtMonth(x.m)} · {x.n} row(s)</span><span className="text-xs text-ink-muted">in {fmt(x.inMinor, cur)} · out {fmt(x.outMinor, cur)}</span></li>)}
        </ul>

        {check.rounded.length > 0 && (
          <details className="rounded-lg border border-line p-2" data-testid="rounding-summary" open={check.rounded.length <= 12}>
            <summary className="cursor-pointer">{check.rounded.length} amount(s) had more decimal places than {cur} allows and were rounded half-up to {cur} precision (net difference {check.roundingNet} {cur}). Originals are kept for audit; change any amount if it is wrong.</summary>
            <ul className="mt-2 space-y-1 text-xs">
              {check.rounded.map((r) => {
                const k = key(r.sheet, r.row);
                return (
                  <li key={k} className="flex flex-wrap items-center justify-between gap-2" data-testid="rounded-row">
                    <span>“{r.sheet}” row {r.row} · {r.description}: {r.cellValue} → <strong>{r.amount}</strong> (difference {r.difference})</span>
                    {k in editing ? editor(k, r.sheet, r.row, r.cellValue, r.amount) : <Button size="sm" variant="ghost" onClick={() => setEditing({ ...editing, [k]: r.amount })}>Change</Button>}
                  </li>
                );
              })}
            </ul>
          </details>
        )}

        {confirmed.length > 0 && (
          <div className="rounded-lg border border-line p-2 text-xs" data-testid="overrides">
            <p className="font-medium">Amounts you set</p>
            <ul className="space-y-1">
              {confirmed.map((c) => {
                const k = key(c.sheet, c.row);
                const cell = check.overridden.find((o) => o.sheet === c.sheet && o.row === c.row)?.cellValue;
                return (
                  <li key={k} className="flex flex-wrap items-center justify-between gap-2" data-testid="override-row">
                    <span>“{c.sheet}” row {c.row}: {cell ? `${cell} → ` : ""}<strong>{c.amount}</strong></span>
                    <span className="flex gap-1">
                      {k in editing ? editor(k, c.sheet, c.row, cell ?? "", c.amount) : <Button size="sm" variant="ghost" onClick={() => setEditing({ ...editing, [k]: c.amount })}>Edit</Button>}
                      <Button size="sm" variant="ghost" onClick={() => undoOverride(c.sheet, c.row)}>Undo</Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {check.totalsChecks.length > 0 && (
          <div data-testid="totals-checks">
            <p className="font-medium">Your workbook&apos;s own totals</p>
            <ul className="text-xs">{check.totalsChecks.map((t) => <li key={`${t.sheet}-${t.rowRef}`} className={t.ok ? "text-brand-700" : "text-caution-800"}>“{t.sheet}”: stated {fmt(t.statedMinor, cur)}, imported rows {fmt(t.computedMinor, cur)} — {t.ok ? "matches (within the rounding of its rows)" : `differs by ${fmt(t.computedMinor - t.statedMinor, cur)} (shown, never balanced with an invented row)`}</li>)}</ul>
          </div>
        )}
        {check.approvedOverlap.length > 0 && <p className="text-caution-800">{check.approvedOverlap.map((m) => fmtMonth(m)).join(", ")} {check.approvedOverlap.length === 1 ? "is" : "are"} already approved here: those rows are not imported and the approved records stay unchanged. Use a revision to change an approved month.</p>}

        {check.errors.slice(0, 40).map((e) => {
          const k = key(e.sheet, e.excelRow ?? 0);
          const c = e.excelRow ? confirmedAt(e.sheet, e.excelRow) : undefined;
          const frac = check.fractional.find((f) => f.sheet === e.sheet && f.row === e.excelRow);
          return (
            <div key={`${k}-${e.message}`} className="space-y-1 rounded-lg border border-caution-200 bg-caution-50 p-2 text-xs" data-testid="row-error">
              <p>“{e.sheet}” row {e.excelRow}: {e.message}</p>
              {e.excelRow ? (
                <div className="flex flex-wrap items-center gap-2">
                  {c && <Button size="sm" variant="secondary" onClick={() => undoOverride(e.sheet, e.excelRow!)}>Undo my amount ({c.amount})</Button>}
                  {frac && !c && (k in editing ? editor(k, e.sheet, e.excelRow, frac.cellValue, frac.artefactOf ?? "") : <Button size="sm" variant="secondary" onClick={() => setEditing({ ...editing, [k]: frac.artefactOf ?? "" })}>Enter the exact amount</Button>)}
                  <Button size="sm" variant="ghost" onClick={() => setLeftOut([...leftOut, { sheet: e.sheet, row: e.excelRow!, reason: "could not be read" }])}>Leave this row out</Button>
                </div>
              ) : null}
            </div>
          );
        })}

        {leftOut.length > 0 && (
          <div className="rounded-lg border border-line p-2 text-xs" data-testid="left-out">
            <p className="font-medium">Rows you left out (recorded with the import)</p>
            <ul>{leftOut.map((x) => <li key={key(x.sheet, x.row)} className="flex items-center justify-between gap-2">“{x.sheet}” row {x.row} — {x.reason}<Button size="sm" variant="ghost" onClick={() => setLeftOut(leftOut.filter((y) => !(y.sheet === x.sheet && y.row === x.row)))}>Undo</Button></li>)}</ul>
          </div>
        )}

        <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={importOk} onChange={(e) => setImportOk(e.target.checked)} /> These are my final historical records, and the mapping above is correct.</label>
        {prerequisites.length > 0 && (
          <div className="rounded-lg bg-surface-muted p-2 text-xs" data-testid="prerequisites">
            <p className="font-medium">Before importing:</p>
            <ul className="ml-4 list-disc">{prerequisites.map((x) => <li key={x}>{x}</li>)}</ul>
          </div>
        )}
        {nav}
        <p className="text-xs text-ink-muted">“Categories and rules only” creates your categories and lets you approve rules, without any historical records — the Overview then has no historical figures.</p>
      </CardContent>
    </Card>
  );
}

function ReviewStep({ onDone }: { onDone: () => void }) {
  const { ws, update } = useFinance();
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [housingOk, setHousingOk] = useState(false);
  const [statement, setStatement] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!ws) return null;
  const cur = ws.engine.profile.baseCurrency;
  const months = historicalMonths(ws);
  const drafts = months.filter((m) => !m.approved);
  const housing = historicalHousingRows(ws, drafts.map((m) => m.month));
  const selected = chosen ?? drafts.filter((m) => m.ready).map((m) => m.month);
  return (
    <Card>
      <CardHeader><div><CardTitle>Review your historical months</CardTitle><CardDescription>Every imported month, itemised. Correct anything in Monthly Reconciliation (choose the month there — its Transactions and Preview steps work as usual), then approve. Monthly questionnaires are not repeated for history; you confirm its treatment here.</CardDescription></div></CardHeader>
      <CardContent className="space-y-3 text-sm">
        {months.map((m) => (
          <div key={m.month} className="rounded-xl border border-line p-3" data-testid="history-month">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{fmtMonth(m.month)} <Badge className="ml-1">Historical import</Badge> {m.approved ? <Badge tone="brand">Approved</Badge> : m.ready ? <Badge tone="brand">Ready</Badge> : <Badge tone="caution">{m.open.length} open item(s)</Badge>}</p>
              {!m.approved && m.ready && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={selected.includes(m.month)} onChange={(e) => setChosen(e.target.checked ? [...selected, m.month] : selected.filter((x) => x !== m.month))} /> Approve</label>}
            </div>
            <p className="text-xs text-ink-muted">{m.transactions} transaction(s) · income {fmt(m.totals.incomeMinor, cur)} · personal expenditure {fmt(m.totals.expensesMinor, cur)} · net savings {fmt(m.totals.netSavingsMinor, cur)} · investments {fmt(m.totals.investmentsMinor, cur)} · Other Entries sent {fmt(m.totals.otherEntriesSentMinor ?? m.totals.otherSentMinor, cur)}, received {fmt(m.totals.otherEntriesReceivedMinor ?? m.totals.otherReceivedMinor, cur)}</p>
            <p className="text-xs text-ink-muted">{m.categories.filter((c) => c.totalMinor !== 0).map((c) => `${c.name} ${fmt(c.totalMinor, cur)}`).join(" · ")}</p>
            {m.blockers.length > 0 && <div className="mt-2"><BlockerList month={m.month} blockers={m.blockers} limit={6} /></div>}
          </div>
        ))}
        {housing.length > 0 && (
          <div className="rounded-lg border border-caution-200 bg-caution-50 p-3" data-testid="history-housing">
            <p className="font-medium">Housing amounts in your history</p>
            <ul className="text-xs">{housing.map((h) => <li key={h.txnId}>{fmtMonth(h.month)} · {h.description} · {fmt(Math.abs(h.amountMinor), cur)}</li>)}</ul>
            <label className="mt-1 flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5" checked={housingOk} onChange={(e) => setHousingOk(e.target.checked)} /> Each amount above is what I personally paid (as recorded in my workbook).</label>
            <Button size="sm" className="mt-1" disabled={!housingOk} onClick={() => setError(update((w) => confirmHistoricalHousing(w, housing.map((h) => h.txnId), "Confirmed in MoneyBhai historical migration: the recorded housing amount was my personal amount")))}>Confirm housing amounts</Button>
            <p className="mt-1 text-xs text-ink-muted">If you shared these costs, set your exact share per row in Monthly Reconciliation instead. Nothing is carried forward to future months.</p>
          </div>
        )}
        {drafts.length > 0 && (
          <div className="space-y-2 rounded-lg border border-line p-3" data-testid="history-approval">
            <Field label="Your approval"><Input aria-label="Historical approval statement" value={statement} onChange={(e) => setStatement(e.target.value)} placeholder={`Yes, I approve ${selected.map((m) => fmtMonth(m)).join(", ")} as final.`} /></Field>
            <Button disabled={!selected.length || !statement.trim()} onClick={() => setError(update((w) => approveHistoricalMonths(w, selected, statement.trim())))}>Approve {selected.length} historical month(s)</Button>
          </div>
        )}
        <ErrorNote message={error} />
        <Button variant="secondary" onClick={onDone} disabled={drafts.length > 0 && months.every((m) => !m.approved)}>Next: rules</Button>
      </CardContent>
    </Card>
  );
}

function RulesStep({ file, roles, categoryLabels, categoryOnly, records, decide, onNext }: {
  file: Loaded;
  roles: Record<string, SheetRole>;
  categoryLabels: Record<string, string>;
  categoryOnly: boolean;
  records: Parameters<typeof learnPatterns>[0];
  decide: (d: unknown[]) => string | null;
  onNext: (month: string) => void;
}) {
  const { ws } = useFinance();
  const written = useMemo(() => (ws ? extractWrittenRules(file.grids, Object.entries(roles).filter(([, r]) => r === "rules").map(([n]) => n), ws, categoryLabels) : []), [file, roles, ws, categoryLabels]);
  const patterns = useMemo(() => learnPatterns(records), [records]);
  const [writtenChoice, setWrittenChoice] = useState<Record<number, { keep: boolean; text: string }>>({});
  const [patternChoice, setPatternChoice] = useState<Record<number, { keep: boolean; pattern: string; income: string }>>({});
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const next = ws ? nextMonthAfterHistory(ws) : null;
  const [month, setMonthPick] = useState<string>(next ?? "");
  if (!ws) return null;
  const cats = ws.engine.categories;
  const catName = (id: string | null) => (id ? (cats.find((c) => c.id === id)?.name ?? id) : "—");
  // Written rules the user is keeping (unedited, automatic): explicit, so they take precedence over learned patterns.
  const keptWritten = written.flatMap((r, i) => (writtenChoice[i]?.keep && writtenChoice[i].text === r.text && r.structured ? [r.structured] : []));
  const from = next ?? month;
  const approve = () => {
    const decisions = [
      ...written.flatMap((r, i) => (writtenChoice[i]?.keep ? [writtenRuleDecision(r, { text: writtenChoice[i].text, structured: writtenChoice[i].text === r.text ? r.structured : null }, from || "2000-01", cats)] : [])),
      ...patterns.flatMap((p, i) => {
        const c = patternChoice[i];
        if (!c?.keep || !c.pattern.trim()) return [];
        if (p.type === "income" && !c.income) return [];
        return [patternRuleDecision({ ...p, pattern: c.pattern.trim().toUpperCase() }, p.type === "income" ? c.income : null, from || "2000-01", cats)];
      }),
    ];
    if (!decisions.length) return setDone("No rules selected — nothing was added.");
    const err = decide(decisions);
    setError(err);
    if (!err) setDone(`${decisions.length} rule(s) added to your Rulebook (this profile only).`);
  };
  return (
    <div className="space-y-3">
      <Card>
        <CardHeader><div><CardTitle>Rules written in your workbook</CardTitle><CardDescription>Your own words, with where they came from. Only a plain “X is Category” is read as an automatic rule; anything else is kept as guidance in your words — never given an invented meaning.</CardDescription></div></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {written.length === 0 && <p className="text-ink-muted">No rules or notes sheet selected.</p>}
          {written.map((r, i) => {
            const c = writtenChoice[i] ?? { keep: false, text: r.text };
            return (
              <div key={`${r.sheet}-${r.row}`} className="grid gap-2 rounded-lg border border-line p-2 sm:grid-cols-4" data-testid="written-rule">
                <p className="text-xs sm:col-span-4">Original (“{r.sheet}” row {r.row}): <q>{r.text}</q></p>
                <label className="flex items-start gap-2 sm:col-span-1"><input type="checkbox" aria-label={`Keep rule from row ${r.row}`} className="mt-1" checked={c.keep} onChange={(e) => setWrittenChoice({ ...writtenChoice, [i]: { ...c, keep: e.target.checked } })} /> <span className="text-xs text-ink-muted">Keep</span></label>
                <Input aria-label={`Rule text ${i + 1}`} className="sm:col-span-2" value={c.text} onChange={(e) => setWrittenChoice({ ...writtenChoice, [i]: { ...c, text: e.target.value } })} />
                <span className="text-xs">{r.structured && c.text === r.text ? <>Automatic (explicit rule): description contains “{r.structured.pattern}” → {catName(r.structured.categoryId)}</> : "Guidance in your words — not applied automatically; build a rule in the Rulebook to apply it."}</span>
              </div>
            );
          })}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><div><CardTitle>Patterns in your {categoryOnly ? "mapped rows" : "approved history"}</CardTitle><CardDescription>Repeated, consistent classifications only (at least two records, 80% agreement). Approved patterns become learned rules, which always rank below your explicit rules. Transfers, person-to-person payments, reimbursements, shared or housing amounts are never learned. Edit the matching text if your bank describes the merchant differently.</CardDescription></div></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {patterns.length === 0 && <p className="text-ink-muted">No reliable recurring pattern found.</p>}
          {patterns.map((p: PatternProposal, i) => {
            const c = patternChoice[i] ?? { keep: false, pattern: p.pattern, income: ws.engine.profile.incomeSources[0]?.id ?? "" };
            return (
              <div key={`${p.pattern}-${p.direction}`} className="space-y-1 rounded-lg border border-line p-2" data-testid="pattern-rule">
                <div className="flex flex-wrap items-center gap-2">
                  <input type="checkbox" aria-label={`Approve pattern ${p.pattern}`} checked={c.keep} onChange={(e) => setPatternChoice({ ...patternChoice, [i]: { ...c, keep: e.target.checked } })} />
                  <span>Description contains</span>
                  <Input aria-label={`Pattern ${i + 1}`} className="h-8 w-48" value={c.pattern} onChange={(e) => setPatternChoice({ ...patternChoice, [i]: { ...c, pattern: e.target.value } })} />
                  <span>({p.direction === "money_out" ? "money out" : "money in"}) → <strong>{TYPE_LABELS[p.type]}{p.categoryId ? ` / ${catName(p.categoryId)}` : ""}</strong></span>
                  {p.type === "income" && <Select aria-label={`Income source for ${p.pattern}`} className="h-8 w-44 text-xs" value={c.income} onChange={(e) => setPatternChoice({ ...patternChoice, [i]: { ...c, income: e.target.value } })}><option value="">Choose income source…</option>{ws.engine.profile.incomeSources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}
                </div>
                {patternConflicts(ws, { ...p, pattern: c.pattern.trim().toUpperCase() || p.pattern }, keptWritten).map((x) => (
                  <p key={`${x.source}-${x.name}`} className="rounded bg-caution-50 px-2 py-1 text-xs text-caution-800" data-testid="pattern-conflict">
                    Conflicts with your explicit rule “{x.name}” ({TYPE_LABELS[x.type]}{x.categoryId ? ` / ${catName(x.categoryId)}` : ""}{x.source === "written_rule_in_this_import" ? ", from your workbook" : ""}). Your explicit rule always takes precedence; this pattern would apply only where no explicit rule matches.
                  </p>
                ))}
                <p className="text-xs text-ink-muted">{p.support} of {p.total} record(s) agree ({p.consistency}%){p.conflicts.length ? ` · conflicts: ${p.conflicts.map((x) => `${x.count} as ${TYPE_LABELS[x.type]}${x.categoryId ? ` / ${catName(x.categoryId)}` : ""}`).join(", ")}` : ""} · e.g. {p.examples.join("; ")}</p>
              </div>
            );
          })}
          <Button onClick={approve} disabled={!!done && !error}>Add the selected rules</Button>
          {done && <p className="text-brand-700" role="status">{done}</p>}
          <ErrorNote message={error} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader><div><CardTitle>Next: reconcile a new month</CardTitle><CardDescription>Your approved categories and rules apply automatically; every monthly question (housing, shared expenses, reimbursements…) is still asked, and no amount is carried forward.</CardDescription></div></CardHeader>
        <CardContent className="flex flex-wrap items-end gap-2">
          <Field label="Month"><Input type="month" aria-label="Next month to reconcile" value={month} onChange={(e) => setMonthPick(e.target.value)} /></Field>
          <Button onClick={() => month && onNext(month)} disabled={!month}>Reconcile {month ? fmtMonth(month) : "a month"}</Button>
        </CardContent>
      </Card>
    </div>
  );
}
