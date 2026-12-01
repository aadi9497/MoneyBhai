"use client";

import { Bot } from "lucide-react";
import { useState } from "react";
import { CHOOSABLE_TYPES } from "@/components/finance/txn-editor";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Field, Input, Select, Textarea } from "@/components/ui/field";
import { aiProposeRule, describeAiResult, RemoteAiRunner, type RuleProposal } from "@/lib/ai";
import { currentMonth, DEMO_DATASET } from "@/lib/app/state";
import { updateRule } from "@/lib/finance/actions";
import { ruleOverlaps } from "@/lib/finance/classify";
import { SYSTEM_CATEGORY_IDS } from "@/lib/finance/categories";
import type { TransactionType } from "@/lib/finance/types";
import { TYPE_LABELS } from "@/lib/format";
import { applyCategoryOp } from "@/lib/reconciliation";

const said = (what: string) => `Chosen in MoneyBhai Rulebook: ${what}`;
const CATEGORY_TYPES = new Set<TransactionType>(["personal_expense", "merchant_refund", "loan_interest_fees", "cash_withdrawal"]);

export function RulebookScreen() {
  const { ws, update, decide, demo, ai, aiCode } = useFinance();
  const [error, setError] = useState<string | null>(null);
  if (!ws) return null;
  const meta = ws.categoryMeta;
  const cats = ws.engine.categories;
  const top = cats.filter((c) => !c.archived && !meta[c.id]?.parentId);
  const op = (o: unknown) => setError(update((w) => applyCategoryOp(w, o as Parameters<typeof applyCategoryOp>[1])));
  return (
    <>
      <PageHeader title="Rulebook" description="Your categories and the rules that classify your transactions. Rules apply only to this profile." />
      <ErrorNote message={error} />
      <div className="space-y-4">
        <Card>
          <CardHeader><div><CardTitle>Categories</CardTitle><CardDescription>The six starting categories are editable defaults. Rent and Miscellaneous are used for housing and as the fallback category, so they can be renamed or nested but not removed. You never need spending in any category.</CardDescription></div></CardHeader>
          <CardContent className="space-y-2">
            {cats.map((c) => <CategoryRow key={c.id} id={c.id} onOp={op} />)}
            <NewCategory top={top.map((c) => ({ id: c.id, name: c.name }))} onOp={op} />
          </CardContent>
        </Card>
        <OverlappingRules />
        <Card>
          <CardHeader><div><CardTitle>Rules</CardTitle><CardDescription>Structured rules run automatically every month. Rules in your own words guide suggestions; you still confirm every result. Corrections you make on a single transaction never become rules unless you choose “from now on”.</CardDescription></div></CardHeader>
          <CardContent className="space-y-2">
            {ws.rulebook.length === 0 && ws.engine.rules.length === 0 && <p className="text-sm text-ink-muted">No rules yet.</p>}
            {ws.rulebook.map((r) => {
              const engine = ws.engine.rules.find((x) => x.id === r.engineRuleId);
              return (
                <div key={r.id} className="flex flex-col gap-1 rounded-xl border border-line p-3 sm:flex-row sm:items-center sm:justify-between" data-testid="rule-row">
                  <div className="min-w-0 text-sm">
                    <p className="font-medium">{r.text}</p>
                    <p className="text-xs text-ink-muted">{engine ? `Automatic: when ${Object.entries(engine.conditions).filter(([, v]) => v).map(([k, v]) => `${k.replace(/([A-Z])/g, " $1").toLowerCase()} “${v}”`).join(" and ")} → ${TYPE_LABELS[engine.action.type]}${engine.action.categoryId ? ` / ${cats.find((c) => c.id === engine.action.categoryId)?.name ?? engine.action.categoryId}` : ""} · from ${engine.effectiveFrom}${engine.tier === "learned" ? " · learned from your history: ranks below your explicit rules" : ""}` : "Guidance in your words — not applied automatically. To apply it, build a rule below."}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={r.status === "active" ? "brand" : "neutral"}>{r.status === "active" ? (r.enforcement === "deterministic" ? (engine?.tier === "learned" ? "Learned" : "Automatic") : "Guidance") : "Archived"}</Badge>
                    {r.status === "active" && <Button size="sm" variant="ghost" onClick={() => setError(decide([{ kind: "archive_rule", ruleId: r.id, userStatement: said(`archive the rule “${r.text}”`) }]))}>Archive</Button>}
                  </div>
                </div>
              );
            })}
            {ws.engine.rules.filter((er) => !ws.rulebook.some((r) => r.engineRuleId === er.id)).map((er) => (
              <div key={er.id} className="flex flex-col gap-1 rounded-xl border border-line p-3 sm:flex-row sm:items-center sm:justify-between" data-testid="rule-row">
                <div className="min-w-0 text-sm">
                  <p className="font-medium">{er.name}</p>
                  <p className="text-xs text-ink-muted">Created from your “from now on” correction · when {Object.entries(er.conditions).filter(([, v]) => v).map(([k, v]) => `${k.replace(/([A-Z])/g, " $1").toLowerCase()} “${v}”`).join(" and ")} → {TYPE_LABELS[er.action.type]}{er.action.categoryId ? ` / ${cats.find((c) => c.id === er.action.categoryId)?.name ?? er.action.categoryId}` : ""} · from {er.effectiveFrom}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={er.active ? "brand" : "neutral"}>{er.active ? "Automatic" : "Off"}</Badge>
                  <Button size="sm" variant="ghost" onClick={() => setError(update((w) => ({ ...w, engine: updateRule(w.engine, er.id, { active: !er.active }) })))}>{er.active ? "Turn off" : "Turn on"}</Button>
                </div>
              </div>
            ))}
            <RuleBuilder />
            {demo && ai?.configured && (
              <AiRule onPropose={async () => aiProposeRule(new RemoteAiRunner({ accessCode: aiCode }), ws, DEMO_DATASET.ruleTexts[0], currentMonth(), { kind: "approved_synthetic", datasetId: DEMO_DATASET.id })} />
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}

function CategoryRow({ id, onOp }: { id: string; onOp: (o: unknown) => void }) {
  const { ws } = useFinance();
  const c = ws!.engine.categories.find((x) => x.id === id)!;
  const m = ws!.categoryMeta[id];
  const [name, setName] = useState(c.name);
  const [def, setDef] = useState(m?.description ?? "");
  const [into, setInto] = useState("");
  const parent = m?.parentId ? ws!.engine.categories.find((x) => x.id === m.parentId)?.name : null;
  const protectedCat = SYSTEM_CATEGORY_IDS.has(id);
  return (
    <details className="rounded-xl border border-line px-3 py-2" data-testid="category-row">
      <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm">
        <span><strong>{c.name}</strong>{parent ? <span className="text-ink-muted"> · in {parent}</span> : null}{m?.mergedInto ? <span className="text-ink-muted"> · merged</span> : null}</span>
        <span className="flex gap-1">{c.foundation && <Badge>Default</Badge>}{protectedCat && <Badge>Used for {id === "rent" ? "housing" : "fallback"}</Badge>}{c.archived && <Badge tone="dark">Archived</Badge>}</span>
      </summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <p className="text-xs text-ink-muted sm:col-span-2">{m?.description || "No definition yet."}</p>
        {!c.archived && (
          <>
            <div className="flex items-end gap-2"><Field label="Name" className="flex-1"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field><Button size="sm" variant="secondary" disabled={!name.trim() || name === c.name} onClick={() => onOp({ op: "rename", id, name: name.trim(), userStatement: said(`rename ${c.name} to ${name.trim()}`) })}>Rename</Button></div>
            <div className="flex items-end gap-2"><Field label="Definition" className="flex-1"><Input value={def} onChange={(e) => setDef(e.target.value)} /></Field><Button size="sm" variant="secondary" disabled={!def.trim()} onClick={() => onOp({ op: "redefine", id, description: def.trim(), userStatement: said(`${c.name} means: ${def.trim()}`) })}>Save</Button></div>
            {!protectedCat && (
              <>
                <div className="flex items-end gap-2"><Field label="Merge into" className="flex-1"><Select value={into} onChange={(e) => setInto(e.target.value)}><option value="">Choose…</option>{ws!.engine.categories.filter((x) => !x.archived && x.id !== id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field><Button size="sm" variant="secondary" disabled={!into} onClick={() => onOp({ op: "merge", id, into, userStatement: said(`merge ${c.name} into ${ws!.engine.categories.find((x) => x.id === into)?.name}`) })}>Merge</Button></div>
                <div className="flex items-end"><Button size="sm" variant="danger" onClick={() => onOp({ op: "archive", id, userStatement: said(`archive ${c.name}`) })}>Archive</Button></div>
              </>
            )}
          </>
        )}
      </div>
    </details>
  );
}

function NewCategory({ top, onOp }: { top: { id: string; name: string }[]; onOp: (o: unknown) => void }) {
  const { ws } = useFinance();
  const [name, setName] = useState("");
  const [def, setDef] = useState("");
  const [parent, setParent] = useState("");
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return (
    <div className="grid gap-2 rounded-xl border border-dashed border-line p-3 sm:grid-cols-4">
      <Field label="New category"><Input aria-label="New category name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="What belongs here" className="sm:col-span-2"><Input aria-label="New category definition" value={def} onChange={(e) => setDef(e.target.value)} /></Field>
      <Field label="Inside"><Select aria-label="New category parent" value={parent} onChange={(e) => setParent(e.target.value)}><option value="">Its own category</option>{top.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <div className="sm:col-span-4"><Button size="sm" disabled={!id || ws!.engine.categories.some((c) => c.id === id)} onClick={() => { onOp({ op: "add", id, name: name.trim(), description: def.trim(), parentId: parent || null, userStatement: said(`add the category ${name.trim()}${def ? `: ${def.trim()}` : ""}`) }); setName(""); setDef(""); setParent(""); }}>Add category</Button></div>
    </div>
  );
}

function RuleBuilder() {
  const { ws, decide } = useFinance();
  const cats = ws!.engine.categories.filter((c) => !c.archived);
  const [mode, setMode] = useState<"structured" | "words">("structured");
  const [match, setMatch] = useState<"descriptionContains" | "merchantEquals">("descriptionContains");
  const [text, setText] = useState("");
  const [direction, setDirection] = useState("");
  const [account, setAccount] = useState("");
  const [type, setType] = useState<TransactionType>("personal_expense");
  const [category, setCategory] = useState("");
  const [income, setIncome] = useState("");
  const [from, setFrom] = useState(currentMonth());
  const [words, setWords] = useState("");
  const [ok, setOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = `When the ${match === "merchantEquals" ? "merchant is" : "description contains"} “${text.trim().toUpperCase()}”${direction ? ` (${direction === "money_in" ? "money in" : "money out"})` : ""}${account ? ` on ${ws!.engine.accounts.find((a) => a.id === account)?.alias}` : ""}, it is ${TYPE_LABELS[type]}${CATEGORY_TYPES.has(type) && category ? ` / ${cats.find((c) => c.id === category)?.name}` : ""}${type === "income" && income ? ` (${ws!.engine.profile.incomeSources.find((s) => s.id === income)?.name})` : ""}.`;
  return (
    <div className="space-y-2 rounded-xl border border-dashed border-line p-3">
      <div className="flex gap-2 text-sm">
        <Button size="sm" variant={mode === "structured" ? "primary" : "secondary"} onClick={() => setMode("structured")}>Build a rule</Button>
        <Button size="sm" variant={mode === "words" ? "primary" : "secondary"} onClick={() => setMode("words")}>Write a rule in your words</Button>
      </div>
      {mode === "structured" ? (
        <div className="grid gap-2 sm:grid-cols-4">
          <Field label="Match"><Select value={match} onChange={(e) => setMatch(e.target.value as typeof match)}><option value="descriptionContains">Description contains</option><option value="merchantEquals">Merchant is exactly</option></Select></Field>
          <Field label="Text"><Input aria-label="Rule text" value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <Field label="Direction"><Select value={direction} onChange={(e) => setDirection(e.target.value)}><option value="">Either</option><option value="money_out">Money out</option><option value="money_in">Money in</option></Select></Field>
          <Field label="Account"><Select value={account} onChange={(e) => setAccount(e.target.value)}><option value="">Any</option>{ws!.engine.accounts.map((a) => <option key={a.id} value={a.id}>{a.alias}</option>)}</Select></Field>
          <Field label="Then it is"><Select aria-label="Rule type" value={type} onChange={(e) => setType(e.target.value as TransactionType)}>{CHOOSABLE_TYPES.filter((t) => t !== "excluded").map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}</Select></Field>
          {CATEGORY_TYPES.has(type) && <Field label="Category"><Select aria-label="Rule category" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Choose…</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
          {type === "income" && <Field label="Income source"><Select value={income} onChange={(e) => setIncome(e.target.value)}><option value="">Choose…</option>{ws!.engine.profile.incomeSources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>}
          <Field label="From month"><Input type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <p className="text-sm sm:col-span-4">{text.trim() ? summary : "Fill in the text to match."}</p>
          <label className="flex items-center gap-2 text-sm sm:col-span-4"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> Yes, apply this rule automatically from now on</label>
          <div className="sm:col-span-4"><Button size="sm" disabled={!text.trim() || !ok || (CATEGORY_TYPES.has(type) && !category) || (type === "income" && !income)} onClick={() => {
            const err = decide([{ kind: "add_rule", rule: { text: summary, userStatement: said(summary), structured: { name: summary.slice(0, 80), conditions: { [match]: match === "merchantEquals" ? text.trim().toUpperCase() : text.trim(), ...(direction ? { direction } : {}), ...(account ? { accountId: account } : {}) }, action: { type, categoryId: CATEGORY_TYPES.has(type) ? category : null, incomeSourceId: type === "income" ? income : null }, priority: 100, effectiveFrom: from } } }]);
            setError(err);
            if (!err) { setText(""); setOk(false); }
          }}>Save rule</Button></div>
        </div>
      ) : (
        <div className="space-y-2">
          <Textarea aria-label="Rule in your words" value={words} onChange={(e) => setWords(e.target.value)} placeholder="e.g. Anything from the farmers' market is Household" />
          <p className="text-xs text-ink-muted">Saved as guidance in your words. It never changes a figure on its own: matching transactions are still shown for your confirmation.</p>
          <Button size="sm" disabled={!words.trim()} onClick={() => { const err = decide([{ kind: "add_rule", rule: { text: words.trim(), userStatement: words.trim(), structured: null } }]); setError(err); if (!err) setWords(""); }}>Save guidance</Button>
        </div>
      )}
      <ErrorNote message={error} />
    </div>
  );
}

function AiRule({ onPropose }: { onPropose: () => Promise<Awaited<ReturnType<typeof aiProposeRule>>> }) {
  const { decide } = useFinance();
  const [proposal, setProposal] = useState<RuleProposal | null>(null);
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="space-y-2 rounded-xl border border-caution-200 bg-caution-50 p-3 text-sm">
      <p>Synthetic demo: let live AI turn the demo&apos;s sample rule “{DEMO_DATASET.ruleTexts[0]}” into a structured rule for you to review.</p>
      <Button size="sm" variant="secondary" onClick={async () => { const out = await onPropose(); const r = describeAiResult(out); if (r.usable && r.data) { setProposal(r.data); setNote(`${r.label}: proposal — nothing is saved until you approve it.`); } else setNote(`${r.label}.`); }}><Bot className="size-4" aria-hidden /> Ask AI</Button>
      {note && <p className="text-xs">{note}</p>}
      {proposal && (
        <>
          <p><Badge tone="caution">AI proposal</Badge> {proposal.enforcement === "deterministic" ? "Automatic rule" : "Guidance"} — {proposal.explanation}</p>
          <Button size="sm" onClick={() => { const err = decide([proposal.decision]); setNote(err ?? "Saved after your approval."); setProposal(null); }}>Approve and save this rule</Button>
        </>
      )}
    </div>
  );
}

/** Rules that match the same transactions with different outcomes, and how each overlap is settled. */
function OverlappingRules() {
  const { ws } = useFinance();
  const overlaps = ruleOverlaps(ws!.engine.rules, ws!.engine.transactions);
  if (!overlaps.length) return null;
  const outcome = (r: (typeof overlaps)[number]["winner"]) => `${TYPE_LABELS[r.action.type]}${r.action.categoryId ? ` / ${ws!.engine.categories.find((c) => c.id === r.action.categoryId)?.name ?? r.action.categoryId}` : ""}`;
  return (
    <Card data-testid="rule-overlaps">
      <CardHeader><div><CardTitle>Overlapping rules</CardTitle><CardDescription>Rules that match the same transactions but classify them differently. Your priorities decide; where they do not, MoneyBhai asks you in Monthly Reconciliation.</CardDescription></div></CardHeader>
      <CardContent className="space-y-2 text-sm">
        {overlaps.map((o) => (
          <div key={`${o.winner.id}|${o.other.id}`} className="rounded-xl border border-line p-3" data-testid="rule-overlap" data-resolution={o.resolution}>
            <p>“{o.winner.name}” ({outcome(o.winner)}, priority {o.winner.priority}) and “{o.other.name}” ({outcome(o.other)}, priority {o.other.priority}) both match {o.count} transaction(s), e.g. “{o.example}”.</p>
            <p className="text-xs text-ink-muted">
              {o.resolution === "priority" ? `Settled by your priority: “${o.winner.name}” applies.` : o.resolution === "explicit_over_learned" ? `Settled: your explicit rule “${o.winner.name}” outranks a rule learned from history.` : "Not settled by your priorities (same priority): MoneyBhai applies the newer rule and asks you to confirm each affected transaction. Give one rule a higher priority to settle it permanently."}
            </p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
