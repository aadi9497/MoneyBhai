"use client";

import { Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Field, Input, Select, Textarea } from "@/components/ui/field";
import { currentMonth } from "@/lib/app/state";
import { FOUNDATION_CATEGORIES } from "@/lib/finance/categories";
import { ACCOUNT_KINDS, FOUNDATION_DEFINITIONS, onboardingInput } from "@/lib/reconciliation";

const KIND_LABEL: Record<(typeof ACCOUNT_KINDS)[number], string> = {
  bank: "Bank account (checking / current)",
  savings: "Savings account",
  credit_card: "Credit card",
  debit_card: "Debit card",
  forex_card: "Forex or travel card",
  wallet: "Digital wallet",
  investment: "Investment account",
  loan: "Loan",
  cash: "Cash",
};
const INCOME_KINDS = [
  ["salary", "Salary"],
  ["freelance", "Freelance"],
  ["business", "Business"],
  ["rental", "Rental income"],
  ["other", "Other"],
] as const;

const slug = (text: string, used: Set<string>, fallback: string) => {
  const base = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || fallback;
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
};

function supported(kind: "currency" | "timeZone"): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf(kind);
  } catch {
    return kind === "currency" ? ["AUD", "CAD", "CHF", "EUR", "GBP", "INR", "JPY", "SGD", "USD"] : ["UTC"];
  }
}

interface AccountRow { alias: string; kind: (typeof ACCOUNT_KINDS)[number]; currency: string; institution: string; last4: string; requiresStatements: boolean }
interface IncomeRow { name: string; kind: (typeof INCOME_KINDS)[number][0]; keywords: string }
interface CategoryRow { name: string; definition: string; parentId: string }

export function OnboardingScreen({ afterCreate = "/reconcile", intro }: { afterCreate?: string; intro?: string } = {}) {
  const { startPersonal, startDemo, app } = useFinance();
  const router = useRouter();
  const currencies = useMemo(() => supported("currency"), []);
  const zones = useMemo(() => supported("timeZone"), []);
  const [alias, setAlias] = useState("");
  const [country, setCountry] = useState("");
  const [currency, setCurrency] = useState("");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [month, setMonth] = useState(currentMonth());
  const [accounts, setAccounts] = useState<AccountRow[]>([{ alias: "", kind: "bank", currency: "", institution: "", last4: "", requiresStatements: true }]);
  const [incomes, setIncomes] = useState<IncomeRow[]>([]);
  const [hasHousing, setHasHousing] = useState<"" | "yes" | "no">("");
  const [housing, setHousing] = useState("");
  const [shared, setShared] = useState(false);
  const [cash, setCash] = useState<"withdrawal_expense" | "cash_wallet">("withdrawal_expense");
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [rules, setRules] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    setError(null);
    if (!hasHousing) return setError("Tell us whether you have any housing expenses (you can answer “no”).");
    const accIds = new Set<string>();
    const incIds = new Set<string>();
    const catIds = new Set<string>(FOUNDATION_CATEGORIES.map((c) => c.id));
    const statement = "Entered in the MoneyBhai onboarding form.";
    const input = {
      profile: {
        id: slug(alias, new Set(), "profile"),
        alias: alias.trim(),
        country: country.trim().toUpperCase(),
        baseCurrency: currency,
        timezone,
        sharedHousing: hasHousing === "yes" && shared,
        cashPolicy: cash,
        sharedExpenseQuestionThreshold: null,
        housingExpenses: hasHousing === "yes" ? housing.split(/[\n,]/).map((s) => s.trim()).filter(Boolean) : [],
      },
      accounts: accounts.map((a) => ({ id: slug(a.alias, accIds, "account"), alias: a.alias.trim(), kind: a.kind, currency: a.currency || currency, institution: a.institution.trim() || null, last4: a.last4.trim() || null, documentTypes: [], requiresStatements: a.requiresStatements, note: null })),
      incomeSources: incomes.filter((i) => i.name.trim()).map((i) => ({ id: slug(i.name, incIds, "income"), name: i.name.trim(), kind: i.kind, keywords: i.keywords.split(",").map((k) => k.trim().toUpperCase()).filter((k) => k.length >= 2) })),
      categories: categories.filter((c) => c.name.trim()).map((c) => ({ op: "add" as const, id: slug(c.name, catIds, "category"), name: c.name.trim(), description: c.definition.trim(), parentId: c.parentId || null, userStatement: statement })),
      rules: rules.split("\n").map((r) => r.trim()).filter(Boolean).map((text) => ({ text, userStatement: text, structured: null })),
      userStatement: statement,
    };
    const parsed = onboardingInput.safeParse(input);
    if (!parsed.success) return setError(parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(" › ")}: ${i.message}`).join(" · "));
    const err = startPersonal(parsed.data, month);
    if (err) return setError(err);
    router.push(afterCreate);
  };

  return (
    <>
      <PageHeader title="Start My Finances" description={intro ?? "Tell MoneyBhai about your own circumstances. Only answer what applies to you — you can add accounts, income sources and categories later."}>
        {afterCreate === "/reconcile" && <Link href="/migrate" className="inline-flex h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-muted">Import existing finances</Link>}
        <Button variant="secondary" onClick={() => { startDemo(); router.push("/reconcile"); }}>{app.demoIds.length ? "Open the demo" : "Explore Demo"}</Button>
      </PageHeader>
      <div className="space-y-4">
        <Card>
          <CardHeader><CardTitle>About you</CardTitle></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field label="Profile name or alias" hint="Shown only on this device.">
              <Input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="e.g. My finances" />
            </Field>
            <Field label="Country (two-letter code)" hint="e.g. IN, US, GB, AU">
              <Input value={country} maxLength={2} onChange={(e) => setCountry(e.target.value.toUpperCase())} />
            </Field>
            <Field label="Reporting currency">
              <Select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                <option value="">Choose…</option>
                {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </Field>
            <Field label="Time zone">
              <Select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                {zones.map((z) => <option key={z} value={z}>{z}</option>)}
              </Select>
            </Field>
            <Field label="First month to reconcile">
              <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div><CardTitle>Your accounts</CardTitle><CardDescription>Every place your money moves: bank accounts, cards, wallets, investments, cash. You can add more later — MoneyBhai also asks when a statement mentions an account it doesn&apos;t know.</CardDescription></div>
          </CardHeader>
          <CardContent className="space-y-3">
            {accounts.map((a, i) => (
              <div key={i} className="grid gap-2 rounded-xl border border-line p-3 sm:grid-cols-6" data-testid="account-row">
                <Field label="Name" className="sm:col-span-2"><Input value={a.alias} onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, alias: e.target.value } : x)))} placeholder="e.g. Everyday account" /></Field>
                <Field label="Type" className="sm:col-span-2"><Select value={a.kind} onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, kind: e.target.value as AccountRow["kind"] } : x)))}>{ACCOUNT_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
                <Field label="Currency"><Select value={a.currency} onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, currency: e.target.value } : x)))}><option value="">Same as reporting</option>{currencies.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
                <Field label="Last 4 digits" hint="Optional"><Input value={a.last4} inputMode="numeric" maxLength={4} onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, last4: e.target.value.replace(/\D/g, "") } : x)))} /></Field>
                <Field label="Institution" hint="Optional" className="sm:col-span-2"><Input value={a.institution} onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, institution: e.target.value } : x)))} /></Field>
                <label className="flex items-center gap-2 text-sm sm:col-span-3"><input type="checkbox" checked={a.requiresStatements} onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, requiresStatements: e.target.checked } : x)))} /> Needs its own statement each month</label>
                {accounts.length > 1 && <Button variant="ghost" size="sm" onClick={() => setAccounts(accounts.filter((_, j) => j !== i))} aria-label={`Remove account ${i + 1}`}><Trash2 className="size-4" aria-hidden /> Remove</Button>}
              </div>
            ))}
            <Button variant="secondary" size="sm" onClick={() => setAccounts([...accounts, { alias: "", kind: "bank", currency: "", institution: "", last4: "", requiresStatements: true }])}><Plus className="size-4" aria-hidden /> Add account</Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>Income</CardTitle><CardDescription>Only money you list here is counted as income automatically. Leave empty if you have none or prefer to confirm each payment.</CardDescription></div></CardHeader>
          <CardContent className="space-y-3">
            {incomes.map((r, i) => (
              <div key={i} className="grid gap-2 rounded-xl border border-line p-3 sm:grid-cols-5">
                <Field label="Income source" className="sm:col-span-2"><Input value={r.name} onChange={(e) => setIncomes(incomes.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></Field>
                <Field label="Kind"><Select value={r.kind} onChange={(e) => setIncomes(incomes.map((x, j) => (j === i ? { ...x, kind: e.target.value as IncomeRow["kind"] } : x)))}>{INCOME_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
                <Field label="Words on your statement" hint="Optional, comma-separated" className="sm:col-span-2"><Input value={r.keywords} onChange={(e) => setIncomes(incomes.map((x, j) => (j === i ? { ...x, keywords: e.target.value } : x)))} /></Field>
              </div>
            ))}
            <Button variant="secondary" size="sm" onClick={() => setIncomes([...incomes, { name: "", kind: "salary", keywords: "" }])}><Plus className="size-4" aria-hidden /> Add income source</Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Home and cash</CardTitle></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <fieldset className="sm:col-span-2">
              <legend className="mb-1 text-[13px] font-medium">Do you pay any housing costs yourself (rent, mortgage, utilities, internet, home insurance)?</legend>
              <div className="flex gap-4 text-sm">
                <label className="flex items-center gap-2"><input type="radio" name="housing" checked={hasHousing === "yes"} onChange={() => setHasHousing("yes")} /> Yes</label>
                <label className="flex items-center gap-2"><input type="radio" name="housing" checked={hasHousing === "no"} onChange={() => setHasHousing("no")} /> No</label>
              </div>
            </fieldset>
            {hasHousing === "yes" && (
              <>
                <Field label="Which housing costs?" hint="Your own words, one per line or comma-separated. Each month MoneyBhai asks your exact personal amount for each." className="sm:col-span-2">
                  <Textarea value={housing} onChange={(e) => setHousing(e.target.value)} placeholder={"Rent\nElectricity"} />
                </Field>
                <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> I share my home and split housing costs</label>
              </>
            )}
            <Field label="Cash withdrawals" className="sm:col-span-2">
              <Select value={cash} onChange={(e) => setCash(e.target.value as typeof cash)}>
                <option value="withdrawal_expense">Count a withdrawal as spending when I take the cash out</option>
                <option value="cash_wallet">Treat cash as a wallet; count what I spend from it</option>
              </Select>
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><div><CardTitle>Categories</CardTitle><CardDescription>MoneyBhai starts with six editable categories: {FOUNDATION_CATEGORIES.map((c) => c.name).join(", ")}. Add your own now, or later in the Rulebook.</CardDescription></div></CardHeader>
          <CardContent className="space-y-3">
            <ul className="grid gap-1 text-xs text-ink-muted sm:grid-cols-2">{FOUNDATION_CATEGORIES.map((c) => <li key={c.id}><strong className="text-ink">{c.name}</strong> — {FOUNDATION_DEFINITIONS[c.id]}</li>)}</ul>
            {categories.map((c, i) => (
              <div key={i} className="grid gap-2 rounded-xl border border-line p-3 sm:grid-cols-5">
                <Field label="Category name" className="sm:col-span-2"><Input value={c.name} onChange={(e) => setCategories(categories.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></Field>
                <Field label="What belongs here" className="sm:col-span-2"><Input value={c.definition} onChange={(e) => setCategories(categories.map((x, j) => (j === i ? { ...x, definition: e.target.value } : x)))} /></Field>
                <Field label="Inside"><Select value={c.parentId} onChange={(e) => setCategories(categories.map((x, j) => (j === i ? { ...x, parentId: e.target.value } : x)))}><option value="">Its own category</option>{FOUNDATION_CATEGORIES.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
              </div>
            ))}
            <Button variant="secondary" size="sm" onClick={() => setCategories([...categories, { name: "", definition: "", parentId: "" }])}><Plus className="size-4" aria-hidden /> Add category</Button>
            <Field label="Your own rules (optional)" hint="One per line, in your own words — e.g. “Gym payments are Miscellaneous”. They guide suggestions; you confirm every result.">
              <Textarea value={rules} onChange={(e) => setRules(e.target.value)} />
            </Field>
          </CardContent>
        </Card>

        <ErrorNote message={error} />
        <div className="flex justify-end">
          <Button size="lg" onClick={submit}>Create my profile</Button>
        </div>
      </div>
    </>
  );
}
