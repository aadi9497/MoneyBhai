"use client";

import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorNote, Field, Input, Select, Textarea } from "@/components/ui/field";
import { fmt, fmtDate, fmtMonth } from "@/lib/format";
import { money, parseDecimalAmount, toDecimalString } from "@/lib/money";
import { HOUSING_QUESTION_ID, applyHousingAnswer, housingModel, readHousingText, suggestHousingLink, type HousingModel, type HousingTextReading } from "@/lib/reconciliation";

const said = (what: string) => `Confirmed in MoneyBhai: ${what}`;

interface LinkRow { target: string; amount: string; account: string; date: string; separate: boolean }
interface ItemRow { name: string; amount: string; links: LinkRow[]; added: boolean }

const MANUAL = "__manual__";

/** Structured, editable housing answer: one field per housing expense, the total calculated, each amount linked to its payment. */
export function HousingAnswer({ month, onSaved, onCancel }: { month: string; onSaved?: () => void; onCancel?: () => void }) {
  const { ws, views, update } = useFinance();
  const cur = ws!.engine.profile.baseCurrency;
  const q = ws!.months[month].clarifications.find((c) => c.id === HOUSING_QUESTION_ID)!;
  const model = useMemo(() => housingModel(ws!, month, views), [ws, month, views]);
  const dec = (minor: number) => toDecimalString(money(minor, cur));
  const accounts = ws!.engine.accounts.filter((a) => !a.archived);
  const initial = (): ItemRow[] => {
    // Never carried over: only this month's own answer, or empty fields for the configured expenses.
    if (q.housingItems) return q.housingItems.map((i) => ({ name: i.name, amount: dec(i.amountMinor), added: !(ws!.housingExpenses ?? []).includes(i.name), links: i.links.length ? i.links.map((l) => ({ target: l.txnId, amount: dec(l.shareMinor), account: "", date: "", separate: false })) : [{ target: "", amount: "", account: "", date: "", separate: false }] }));
    const taken = new Set<string>();
    return (ws!.housingExpenses ?? []).map((name) => {
      const suggested = suggestHousingLink(model, name, taken);
      if (suggested) taken.add(suggested);
      return { name, amount: "", added: false, links: [{ target: suggested ?? "", amount: "", account: "", date: "", separate: false }] };
    });
  };
  const [rows, setRows] = useState<ItemRow[]>(initial);
  const [text, setText] = useState(q.answer ?? "");
  const [reading, setReading] = useState<HousingTextReading | null>(null);
  const [error, setError] = useState<string | null>(null);

  const minor = (s: string) => {
    if (!s.trim()) return null;
    const p = parseDecimalAmount(s.trim(), cur);
    return p.ok && p.amountMinor >= 0 ? p.amountMinor : NaN;
  };
  const amounts = rows.map((r) => minor(r.amount));
  const invalid = amounts.some((a) => Number.isNaN(a));
  const totalMinor = amounts.reduce<number>((a, x) => a + (x && !Number.isNaN(x) ? x : 0), 0);
  const missing = rows.some((r) => !r.amount.trim());
  const set = (i: number, patch: Partial<ItemRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const setLink = (i: number, k: number, patch: Partial<LinkRow>) => set(i, { links: rows[i].links.map((l, j) => (j === k ? { ...l, ...patch } : l)) });
  const used = (i: number, k: number) => new Set(rows.flatMap((r, a) => r.links.filter((l, b) => !(a === i && b === k) && l.target && l.target !== MANUAL).map((l) => l.target)));

  const read = () => {
    const r = readHousingText(text, rows.map((x) => x.name), cur);
    setReading(r);
    const next = [...rows];
    for (const item of r.items) {
      const at = next.findIndex((x) => x.name.toLowerCase() === item.name.toLowerCase());
      if (at >= 0) next[at] = { ...next[at], amount: item.amount };
      else next.push({ name: item.name, amount: item.amount, added: true, links: [{ target: suggestHousingLink(model, item.name) ?? "", amount: "", account: "", date: "", separate: false }] });
    }
    setRows(next);
  };

  const save = () => {
    const items = rows.map((r) => {
      const links = r.links.filter((l) => l.target);
      const single = links.length === 1;
      return {
        name: r.name.trim(),
        amount: r.amount.trim(),
        links: links.map((l) => ({ amount: single ? r.amount.trim() : l.amount.trim(), ...(l.target === MANUAL ? { manual: { accountId: l.account, date: l.date, notDuplicateConfirmed: l.separate } } : { txnId: l.target }) })),
      };
    });
    const summary = items.map((i) => `${i.name} ${i.amount} ${cur}`).join(", ") || "none";
    const err = update((w) => applyHousingAnswer(w, month, { answer: text.trim(), items, userStatement: said(`my final personal housing amounts for ${fmtMonth(month)}: ${summary}; total ${dec(totalMinor)} ${cur}`) }));
    setError(err);
    if (!err) onSaved?.();
  };
  const linkReady = rows.every((r) => {
    const links = r.links.filter((l) => l.target);
    return links.every((l) => (l.target !== MANUAL || (l.account && l.date)) && (links.length === 1 || l.amount.trim()));
  });

  return (
    <div className="space-y-3" data-testid="housing-answer">
      <Field label="Your answer in your own words" hint="Optional: write the amounts (e.g. “Rent 1022, Electricity 58”) and press “Read the amounts” — you can always edit the fields below.">
        <Textarea aria-label={`Answer: ${q.question}`} value={text} onChange={(e) => setText(e.target.value)} placeholder="Your answer in your own words" />
      </Field>
      <Button size="sm" variant="ghost" disabled={!text.trim()} onClick={read}>Read the amounts from my text</Button>
      {reading && (
        <div className="rounded-lg bg-surface-muted p-2 text-xs" data-testid="housing-reading">
          <p>Read from your text: {reading.items.length ? reading.items.map((i) => `${i.name} ${i.amount}`).join(" · ") : "no amounts"}{reading.statedTotal ? ` · stated total ${reading.statedTotal}` : ""}. Check the fields below.</p>
          {reading.unread.length > 0 && <p>Not read (enter these yourself if they are amounts): {reading.unread.map((u) => `“${u}”`).join(", ")}</p>}
          {reading.warnings.map((w) => <p key={w} className="text-caution-800">{w}</p>)}
        </div>
      )}
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-line p-2" data-testid="housing-item" data-name={r.name}>
            <div className="flex flex-wrap items-end gap-2">
              {r.added ? <Field label="Housing expense" className="w-44"><Input aria-label="Housing expense name" value={r.name} onChange={(e) => set(i, { name: e.target.value })} /></Field> : <p className="w-44 pb-2 text-sm font-medium">{r.name}</p>}
              <Field label={`Your final personal amount (${cur})`} className="w-44"><Input aria-label={`${r.name || "Housing"} amount`} inputMode="decimal" value={r.amount} onChange={(e) => set(i, { amount: e.target.value })} placeholder="0.00" /></Field>
              {Number.isNaN(amounts[i]) && <span className="pb-2 text-xs text-negative-600">Use an amount such as 58.00 ({cur} allows {toDecimalString(money(1, cur)).split(".")[1]?.length ?? 0} decimals).</span>}
              {r.added && <Button size="sm" variant="ghost" aria-label={`Remove ${r.name}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 className="size-4" aria-hidden /></Button>}
            </div>
            {r.links.map((l, k) => (
              <div key={k} className="flex flex-wrap items-end gap-2 pl-2">
                <Field label="Paid by" className="min-w-0 flex-1">
                  <Select aria-label={`${r.name} payment`} value={l.target} onChange={(e) => setLink(i, k, { target: e.target.value })}>
                    <option value="">{minor(r.amount) === 0 ? "Nothing to count" : "Choose the payment…"}</option>
                    {model.candidates.filter((c) => !used(i, k).has(c.txnId)).map((c) => (
                      <option key={c.txnId} value={c.txnId}>{c.description} · {fmtDate(c.date)} · {fmt(c.recordedMinor, cur)} · {c.origin === "manual" ? "manual entry" : c.account}{c.category ? ` · ${c.category}` : ""}</option>
                    ))}
                    <option value={MANUAL}>Not on any statement — add a manual entry</option>
                  </Select>
                </Field>
                {r.links.length > 1 && <Field label="Your amount of this payment" className="w-36"><Input aria-label={`${r.name} payment ${k + 1} amount`} inputMode="decimal" value={l.amount} onChange={(e) => setLink(i, k, { amount: e.target.value })} /></Field>}
                {l.target === MANUAL && (
                  <>
                    <Field label="Account" className="w-40"><Select aria-label={`${r.name} manual account`} value={l.account} onChange={(e) => setLink(i, k, { account: e.target.value })}><option value="">Choose…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.alias}</option>)}</Select></Field>
                    <Field label="Date paid" className="w-40"><Input aria-label={`${r.name} manual date`} type="date" min={`${month}-01`} max={`${month}-31`} value={l.date} onChange={(e) => setLink(i, k, { date: e.target.value })} /></Field>
                    <label className="flex items-center gap-2 pb-2 text-xs"><input type="checkbox" checked={l.separate} onChange={(e) => setLink(i, k, { separate: e.target.checked })} /> Not already in my statements</label>
                  </>
                )}
                {r.links.length > 1 && <Button size="sm" variant="ghost" aria-label="Remove payment" onClick={() => set(i, { links: r.links.filter((_, j) => j !== k) })}><Trash2 className="size-4" aria-hidden /></Button>}
              </div>
            ))}
            <Button size="sm" variant="ghost" onClick={() => set(i, { links: [...r.links, { target: "", amount: "", account: "", date: "", separate: false }] })}><Plus className="size-4" aria-hidden /> Split across another payment</Button>
          </div>
        ))}
        <Button size="sm" variant="ghost" onClick={() => setRows([...rows, { name: "", amount: "", added: true, links: [{ target: "", amount: "", account: "", date: "", separate: false }] }])}><Plus className="size-4" aria-hidden /> Add another housing expense</Button>
      </div>
      <p className="text-sm font-medium" data-testid="housing-total">Total personal housing: <span className="figure">{invalid ? "—" : fmt(totalMinor, cur)}</span></p>
      <p className="text-xs text-ink-muted">Each amount counts only once, against the payment you choose. A payment counts at your amount; nothing is carried over from another month. Enter 0.00 for an expense you had no part in.</p>
      <ErrorNote message={error} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!text.trim() || invalid || missing || !linkReady || rows.some((r) => !r.name.trim())} onClick={save}>Save and apply housing amounts</Button>
        {onCancel && <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>}
      </div>
    </div>
  );
}

/** What was recorded, what you confirmed, and what is counted — so nothing is counted twice. */
export function HousingSummary({ model }: { model: HousingModel }) {
  const { ws } = useFinance();
  const cur = ws!.engine.profile.baseCurrency;
  const m = (x: number) => fmt(x, cur);
  return (
    <div className="space-y-2 text-sm" data-testid="housing-summary">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <div><dt className="text-xs text-ink-muted">In statements</dt><dd className="figure">{m(model.recordedStatementMinor)}</dd></div>
        <div><dt className="text-xs text-ink-muted">Manual entries</dt><dd className="figure">{m(model.recordedManualMinor)}</dd></div>
        <div><dt className="text-xs text-ink-muted">You confirmed</dt><dd className="figure" data-testid="housing-confirmed">{model.confirmedTotalMinor === null ? "—" : m(model.confirmedTotalMinor)}</dd></div>
        <div><dt className="text-xs text-ink-muted">Not counted (others&apos; part)</dt><dd className="figure">{m(model.adjustmentMinor)}</dd></div>
        <div><dt className="text-xs text-ink-muted">Counted as housing</dt><dd className="figure font-semibold" data-testid="housing-counted">{m(model.countedTotalMinor)}</dd></div>
      </dl>
      {model.items.length > 0 && (
        <ul className="divide-y divide-line">
          {model.items.map((i) => (
            <li key={i.name} className="flex flex-col gap-1 py-1.5 sm:flex-row sm:items-center sm:justify-between" data-testid="housing-item-status" data-status={i.status}>
              <span><span className="font-medium">{i.name}</span> {m(i.confirmedMinor)} <span className="text-xs text-ink-muted">{i.links.map((l) => `← ${l.description} (${l.origin === "manual" ? "manual entry" : "statement"}, recorded ${m(l.recordedMinor)})`).join(" ")}</span></span>
              <span className="flex items-center gap-2 text-xs">{i.status === "applied" ? <Badge tone="brand">Applied</Badge> : <Badge tone="caution">Needs action</Badge>}{i.status !== "applied" && <span className="text-caution-800">{i.message}</span>}</span>
            </li>
          ))}
        </ul>
      )}
      {model.structured && model.unmatched.length > 0 && (
        <div className="rounded-lg bg-caution-50 p-2 text-xs text-caution-800">
          <p className="font-medium">Housing payments not linked to any of your amounts</p>
          <ul>{model.unmatched.map((u) => <li key={u.txnId}>{u.description} · {fmtDate(u.date)} · recorded {m(u.recordedMinor)} · counted {m(u.countedMinor)}</li>)}</ul>
          <p>Link each to one of your housing expenses above, or set its personal amount (0.00 if none of it was yours) in Transactions.</p>
        </div>
      )}
    </div>
  );
}
