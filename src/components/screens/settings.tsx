"use client";

import { useState } from "react";
import { LoadingState } from "@/components/finance/bits";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import { deleteRule, updateProfile, updateRule, upsertAccount, upsertCategory, upsertIncomeSource } from "@/lib/finance/actions";
import { categoryName } from "@/lib/finance/categories";
import { newId } from "@/lib/finance/ids";
import type { AccountKind, IncomeKind } from "@/lib/finance/types";
import { fmt, parseAmountInput, TYPE_LABELS } from "@/lib/format";
import { toDecimalString, money } from "@/lib/money";

const ACCOUNT_KINDS: [AccountKind, string][] = [
  ["bank", "Bank account"],
  ["credit_card", "Credit card"],
  ["debit_card", "Debit card"],
  ["forex_card", "Forex / travel card"],
  ["wallet", "Wallet / payment app"],
  ["savings", "Savings"],
  ["investment", "Investment"],
  ["loan", "Loan"],
  ["cash", "Cash"],
];

export function SettingsScreen() {
  const { ready, state, run, resetDemo, storage } = useFinance();
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [threshold, setThreshold] = useState<string | null>(null);
  if (!ready) return <LoadingState />;
  const p = state.profile;
  const act = (fn: Parameters<typeof run>[0]) => setError(run(fn));

  return (
    <>
      <PageHeader title="Settings" description={`${p.name} · settings apply to this profile only.`} />
      <div className="mb-4">
        <ErrorNote message={error} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Profile & accounting policies</CardTitle>
              <CardDescription className="mt-1">You approve every policy. Changes affect open months only — approved months keep their snapshot.</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Profile name">
                <Input defaultValue={p.name} onBlur={(e) => e.target.value.trim() && act((s) => updateProfile(s, { name: e.target.value.trim() }))} />
              </Field>
              <Field label="Base currency" hint="Changing it needs an audited migration (later phase).">
                <Input value={p.baseCurrency} disabled />
              </Field>
              <Field label="Country">
                <Input defaultValue={p.country} maxLength={2} onBlur={(e) => act((s) => updateProfile(s, { country: e.target.value.toUpperCase() }))} />
              </Field>
              <Field label="Home timezone">
                <Input defaultValue={p.timezone} onBlur={(e) => act((s) => updateProfile(s, { timezone: e.target.value.trim() }))} />
              </Field>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 accent-brand-700" checked={p.sharedHousing} onChange={(e) => act((s) => updateProfile(s, { sharedHousing: e.target.checked }))} />
              <span>
                I share my home — ask for my personal share of rent and utilities every month
              </span>
            </label>
            <fieldset>
              <legend className="mb-1 text-[13px] font-medium">Cash withdrawals</legend>
              {(
                [
                  ["withdrawal_expense", "Count ATM withdrawals as Miscellaneous spending"],
                  ["cash_wallet", "Treat withdrawals as transfers to a cash wallet (record cash purchases)"],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex items-center gap-2 text-sm">
                  <input type="radio" name="cash" className="accent-brand-700" checked={p.cashPolicy === value} onChange={() => act((s) => updateProfile(s, { cashPolicy: value }))} />
                  {label}
                </label>
              ))}
            </fieldset>
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = parseAmountInput(threshold ?? "", p.baseCurrency);
                if (!parsed.ok) return setError(parsed.error);
                act((s) => updateProfile(s, { sharedExpenseSuggestionMinor: parsed.minor }));
                setThreshold(null);
              }}
            >
              <Field label="Ask “was this shared?” for Food/Household purchases from">
                <Input inputMode="decimal" value={threshold ?? toDecimalString(money(p.sharedExpenseSuggestionMinor, p.baseCurrency))} onChange={(e) => setThreshold(e.target.value)} />
              </Field>
              <Button type="submit" size="sm" variant="secondary" className="mb-0.5">
                Save
              </Button>
            </form>
          </CardContent>
        </Card>

        <IncomeSources />
        <Accounts />
        <Categories />

        <Card className="lg:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>Financial rules</CardTitle>
              <CardDescription className="mt-1">
                Precedence: your correction → monthly adjustment → permanent rule → profile policy → known merchant → (AI, not configured) → needs review.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {state.rules.length === 0 ? (
              <p className="text-sm text-ink-muted">No permanent rules yet. Create one by choosing “Create a permanent rule” when you correct a transaction.</p>
            ) : (
              <ul className="divide-y divide-line">
                {state.rules.map((r) => (
                  <li key={r.id} className="flex flex-col gap-2 py-2.5 text-sm sm:flex-row sm:items-center">
                    <div className="flex-1">
                      <p className="font-medium">
                        {r.name} <Badge>v{r.version}</Badge> {!r.active && <Badge tone="dark">Disabled</Badge>}
                      </p>
                      <p className="text-xs text-ink-muted">
                        When merchant is {r.conditions.merchantEquals} ({r.conditions.direction === "money_in" ? "money in" : "money out"}) → {TYPE_LABELS[r.action.type]}
                        {r.action.categoryId ? ` · ${categoryName(state.categories, r.action.categoryId)}` : ""} · from {r.effectiveFrom}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="secondary" onClick={() => act((s) => updateRule(s, r.id, { active: !r.active }))}>
                        {r.active ? "Disable" : "Enable"}
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => act((s) => deleteRule(s, r.id))}>
                        Delete
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Demo data</CardTitle>
              <CardDescription className="mt-1">
                Saved only in this browser ({storage === "indexeddb" ? "IndexedDB" : storage === "memory" ? "memory only — will be lost on reload" : "…"}). Browser storage is not guaranteed permanent.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <Button variant="danger" onClick={() => setConfirmReset(true)}>
              Reset demo
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent activity (audit)</CardTitle>
          </CardHeader>
          <CardContent>
            {state.audit.length === 0 ? (
              <p className="text-sm text-ink-muted">Nothing yet.</p>
            ) : (
              <ul className="max-h-60 space-y-1 overflow-y-auto text-xs">
                {[...state.audit].reverse().slice(0, 30).map((e) => (
                  <li key={e.id}>
                    <span className="text-ink-muted">{new Date(e.at).toLocaleString()}</span> · <strong>{e.action.replace(/_/g, " ")}</strong> · {e.detail}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Coming later</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm text-ink-muted sm:grid-cols-2">
            <p>
              <Badge>Phase 3</Badge> Sign-in, private profiles, cloud sync, Gmail and Google Calendar integrations, notification preferences, data export and deletion.
            </p>
            <p>
              <Badge>Later</Badge> Installable app, push notifications, offline sync, password-encrypted backup and restore.
            </p>
          </CardContent>
        </Card>
      </div>

      <Dialog open={confirmReset} onClose={() => setConfirmReset(false)} title="Reset the demo?">
        <p className="text-sm text-ink-muted">All demo imports, decisions and approvals in this browser will be deleted. Sample statements stay available.</p>
        <div className="mt-4 flex gap-2">
          <Button
            variant="danger"
            onClick={async () => {
              await resetDemo();
              setConfirmReset(false);
            }}
          >
            Reset demo
          </Button>
          <Button variant="secondary" onClick={() => setConfirmReset(false)}>
            Cancel
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function IncomeSources() {
  const { state, run } = useFinance();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<IncomeKind>("salary");
  const [keywords, setKeywords] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Income sources</CardTitle>
          <CardDescription className="mt-1">Only money matching these is treated as income automatically.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="space-y-1 text-sm">
          {state.profile.incomeSources.map((s) => (
            <li key={s.id}>
              <strong>{s.name}</strong> <Badge>{s.kind}</Badge> <span className="text-xs text-ink-muted">matches: {s.keywords.join(", ") || "manual only"}</span>
            </li>
          ))}
        </ul>
        <form
          className="grid gap-2 sm:grid-cols-[1fr_auto_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            const err = run((s) => upsertIncomeSource(s, { id: newId("inc"), name, kind, keywords: keywords.split(",") }));
            setError(err);
            if (!err) {
              setName("");
              setKeywords("");
            }
          }}
        >
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Freelance — Pixelcraft" />
          </Field>
          <Field label="Kind">
            <Select value={kind} onChange={(e) => setKind(e.target.value as IncomeKind)}>
              {["salary", "freelance", "business", "rental", "other"].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </Select>
          </Field>
          <Field label="Description keywords">
            <Input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="PIXELCRAFT" />
          </Field>
          <Button type="submit" size="sm" variant="secondary" className="mb-0.5">
            Add
          </Button>
        </form>
        <ErrorNote message={error} />
      </CardContent>
    </Card>
  );
}

function Accounts() {
  const { state, run } = useFinance();
  const [alias, setAlias] = useState("");
  const [kind, setKind] = useState<AccountKind>("bank");
  const [currency, setCurrency] = useState(state.profile.baseCurrency);
  const [last4, setLast4] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Accounts</CardTitle>
          <CardDescription className="mt-1">Aliases and optional last four digits only. Never enter passwords or full numbers.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="divide-y divide-line text-sm">
          {state.accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <strong className={a.archived ? "text-ink-faint line-through" : ""}>{a.alias}</strong> {a.last4 && <span className="text-ink-muted">··{a.last4}</span>}{" "}
                <span className="text-xs text-ink-muted">
                  {ACCOUNT_KINDS.find(([k]) => k === a.kind)?.[1]} · {a.currency}
                </span>
              </span>
              <span className="flex items-center gap-3 text-xs">
                <label className="flex items-center gap-1">
                  <input type="checkbox" className="accent-brand-700" checked={a.requiresStatements} onChange={(e) => setError(run((s) => upsertAccount(s, { ...a, requiresStatements: e.target.checked })))} />
                  Statements required monthly
                </label>
                <button type="button" className="text-ink-muted underline" onClick={() => setError(run((s) => upsertAccount(s, { ...a, archived: !a.archived })))}>
                  {a.archived ? "Restore" : "Archive"}
                </button>
              </span>
            </li>
          ))}
        </ul>
        <form
          className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_auto_5rem_5rem_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            const err = run((s) =>
              upsertAccount(s, { id: newId("acct"), alias, kind, currency: currency.toUpperCase(), last4: last4 || null, requiresStatements: true, archived: false }),
            );
            setError(err);
            if (!err) {
              setAlias("");
              setLast4("");
            }
          }}
        >
          <Field label="Alias" className="col-span-2 sm:col-span-1">
            <Input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="Joint account" />
          </Field>
          <Field label="Type">
            <Select value={kind} onChange={(e) => setKind(e.target.value as AccountKind)}>
              {ACCOUNT_KINDS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Currency">
            <Input value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
          </Field>
          <Field label="Last 4">
            <Input value={last4} maxLength={4} inputMode="numeric" onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))} />
          </Field>
          <Button type="submit" size="sm" variant="secondary" className="mb-0.5">
            Add
          </Button>
        </form>
        <ErrorNote message={error} />
      </CardContent>
    </Card>
  );
}

function Categories() {
  const { state, run } = useFinance();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Expense categories</CardTitle>
          <CardDescription className="mt-1">Stable IDs keep history intact when you rename. Foundation categories can be renamed, not archived.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="grid gap-2 sm:grid-cols-2">
          {state.categories.map((c) => (
            <li key={c.id} className="flex items-center gap-2">
              <Input
                aria-label={`Rename ${c.name}`}
                defaultValue={c.name}
                disabled={c.archived}
                onBlur={(e) => e.target.value.trim() !== c.name && setError(run((s) => upsertCategory(s, { ...c, name: e.target.value })))}
              />
              {!c.foundation && (
                <Button size="sm" variant="ghost" onClick={() => setError(run((s) => upsertCategory(s, { ...c, archived: !c.archived })))}>
                  {c.archived ? "Restore" : "Archive"}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const err = run((s) => upsertCategory(s, { id: newId("cat"), name, foundation: false, archived: false }));
            setError(err);
            if (!err) setName("");
          }}
        >
          <Field label="New category" hint="Suggestions: Healthcare, Travel, Subscriptions, Fitness…" className="flex-1">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Button type="submit" size="sm" variant="secondary" className="mb-5">
            Add
          </Button>
        </form>
        <ErrorNote message={error} />
        <p className="text-xs text-ink-muted">Shared-expense suggestion threshold: {fmt(state.profile.sharedExpenseSuggestionMinor, state.profile.baseCurrency)}</p>
      </CardContent>
    </Card>
  );
}
