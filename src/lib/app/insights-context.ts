/**
 * The financial context that AI insights are grounded in. It is derived from
 * the SAME overview model the Overview KPIs, charts, deterministic insights and
 * PDF use (`overviewModel`, over the approved ledger), with the user's
 * filters. Pure and deterministic: the browser and the server compute it
 * identically, so a context hash proves both sides describe the same figures.
 *
 * AI never writes numbers: it refers to these metrics by key ({{key}}), and
 * the app renders each value together with its label, so a value can never be
 * shown under another metric's meaning.
 */
import { fnv1a64 } from "@/lib/finance/ids";
import { fmt, fmtMonth } from "@/lib/format";
import { money, toDecimalString } from "@/lib/money";
import type { Workspace } from "@/lib/reconciliation";
import { overviewModel, type OverviewFilter, type OverviewModel } from "./overview";

export type MetricFamily = "income" | "expenditure" | "category" | "netSavings" | "savingsRate" | "investments" | "sent" | "received" | "transfers";

export interface InsightMetric {
  key: string;
  label: string;
  family: MetricFamily;
  kind: "amount" | "percent";
  /** Decimal string sent to the model (amounts in the reporting currency; percent with 2 dp). */
  value: string;
  /** Integer minor units (amounts) or basis points (percent) — used for display only. */
  minor: number;
}

export interface InsightsContext {
  currency: string;
  period: string;
  metrics: InsightMetric[];
  /** Hash of exactly what the model is given (currency, period, metric keys, labels and values). */
  hash: string;
  /** Hash plus the approved ledger versions and filters: changes whenever displayed insights become outdated. */
  key: string;
  approvedMonths: number;
}

const dec = (minor: number, cur: string) => toDecimalString(money(minor, cur));

export function insightMetrics(m: OverviewModel): InsightMetric[] {
  const cur = m.currency;
  const t = m.totals;
  const amount = (key: string, label: string, family: MetricFamily, minor: number): InsightMetric => ({ key, label, family, kind: "amount", value: dec(minor, cur), minor });
  const out: InsightMetric[] = [
    amount("income", "total income", "income", t.incomeMinor),
    amount("expenditure", "total personal expenditure", "expenditure", t.expensesMinor),
    amount("netSavings", "net savings", "netSavings", t.netSavingsMinor),
  ];
  if (t.savingsRatePercent !== null) out.push({ key: "savingsRate", label: "savings rate", family: "savingsRate", kind: "percent", value: t.savingsRatePercent.toFixed(2), minor: Math.round(t.savingsRatePercent * 100) });
  out.push(
    amount("investments", "net investments", "investments", t.investmentsMinor),
    amount("sent", "Other Entries – Sent", "sent", t.otherEntriesSentMinor ?? t.otherSentMinor),
    amount("received", "Other Entries – Received", "received", t.otherEntriesReceivedMinor ?? t.otherReceivedMinor),
    amount("transfers", "transfers between your own accounts", "transfers", m.transfersMinor),
  );
  for (const c of m.categories) out.push(amount(`category:${c.id}`, `${c.name} expenditure`, "category", c.totalMinor));
  if (m.months.length > 1) {
    for (const mo of m.months) {
      const name = fmtMonth(mo.month);
      out.push(amount(`month:${mo.month}:income`, `${name} income`, "income", mo.totals.incomeMinor), amount(`month:${mo.month}:expenditure`, `${name} personal expenditure`, "expenditure", mo.totals.expensesMinor), amount(`month:${mo.month}:netSavings`, `${name} net savings`, "netSavings", mo.totals.netSavingsMinor));
    }
  }
  return out;
}

export function insightsContextFromModel(m: OverviewModel, filter: OverviewFilter): InsightsContext {
  const metrics = insightMetrics(m);
  const hash = fnv1a64(JSON.stringify({ currency: m.currency, period: m.periodLabel, metrics: metrics.map((x) => [x.key, x.label, x.kind, x.value]) }));
  const versions = m.months.map((x) => `${x.month}@${x.version}`).join(",");
  const key = `${hash}|${versions}|${JSON.stringify(normaliseFilter(filter))}`;
  return { currency: m.currency, period: m.periodLabel, metrics, hash, key, approvedMonths: m.months.length };
}

export function insightsContext(ws: Workspace, filter: OverviewFilter, now?: Date): InsightsContext {
  return insightsContextFromModel(overviewModel(ws, filter, now), filter);
}

export function normaliseFilter(f: OverviewFilter): OverviewFilter {
  const out: OverviewFilter = { period: f.period };
  if (f.period === "year" && f.year) out.year = f.year;
  if (f.period === "month" && f.month) out.month = f.month;
  if (f.period === "range") {
    if (f.from) out.from = f.from;
    if (f.to) out.to = f.to;
  }
  if (f.accountId) out.accountId = f.accountId;
  if (f.categoryId) out.categoryId = f.categoryId;
  return out;
}

// ---------------------------------------------------------------------------
// Metric references in AI text: validation of meaning, and rendering
// ---------------------------------------------------------------------------

const PLACEHOLDER = /\{\{([A-Za-z0-9:._-]+)\}\}/g;

/** Words that, right before a metric reference, would give it another metric's meaning. */
const CONFLICTS: Record<MetricFamily, RegExp> = {
  income: /\b(spen[dt]|spending|expenditure|expenses?|sav(ed|ing|ings)|invest\w*|category)\b/i,
  expenditure: /\b(income|earn\w*|sav(ed|ing|ings)|invest\w*)\b/i,
  category: /\b(total|overall|all (your )?(spending|expenses|expenditure)|income|earn\w*|sav(ed|ing|ings)|invest\w*)\b/i,
  netSavings: /\b(income|earn\w*|spen[dt]|spending|expenditure|expenses?|invest\w*)\b/i,
  savingsRate: /\b(spen[dt]|spending|expenditure|expenses?|invest\w*)\b/i,
  investments: /\b(income|earn\w*|spen[dt]|spending|expenditure|expenses?)\b/i,
  sent: /\b(income|earn\w*|spen[dt]|spending|expenditure|expenses?|received)\b/i,
  received: /\b(income|earn\w*|spen[dt]|spending|expenditure|expenses?|sent)\b/i,
  transfers: /\b(income|earn\w*|spen[dt]|spending|expenditure|expenses?)\b/i,
};

export interface InsightClaimCheck {
  ok: boolean;
  problem: string | null;
}

/**
 * Validate one insight against the metrics it may reference:
 * - no digit anywhere outside a {{metric}} reference (the model never writes a number);
 * - every reference names a known metric, and metricsUsed lists exactly the references used;
 * - the words just before each reference do not give it another metric's meaning
 *   (e.g. a category's expenditure presented as total expenditure, or spending as income).
 */
export function checkInsightClaims(x: { title: string; text: string; metricsUsed: string[] }, metrics: readonly Pick<InsightMetric, "key" | "family">[]): InsightClaimCheck {
  const byKey = new Map(metrics.map((m) => [m.key, m]));
  if (/\d/.test(x.title) || /\{\{|\}\}/.test(x.title)) return { ok: false, problem: "its title states a number" };
  const refs = [...x.text.matchAll(PLACEHOLDER)];
  const unknown = refs.map((r) => r[1]).filter((k) => !byKey.has(k));
  if (unknown.length) return { ok: false, problem: `it refers to unknown figures (${unknown.join(", ")})` };
  const bare = x.text.replace(PLACEHOLDER, "");
  if (/\{\{|\}\}/.test(bare)) return { ok: false, problem: "it contains a malformed figure reference" };
  if (/\d/.test(bare)) return { ok: false, problem: "it states a number that is not a reference to an approved figure" };
  const used = new Set(refs.map((r) => r[1]));
  if (used.size !== new Set(x.metricsUsed).size || [...used].some((k) => !x.metricsUsed.includes(k))) return { ok: false, problem: "its metricsUsed list does not match the figures it refers to" };
  let last = 0;
  for (const r of refs) {
    const start = r.index ?? 0;
    // The clause before this reference: back to the previous reference or sentence boundary.
    const before = x.text.slice(last, start);
    const clause = before.split(/[.;!?,:—–(]/).at(-1) ?? before;
    const m = byKey.get(r[1])!;
    if (CONFLICTS[m.family].test(clause)) return { ok: false, problem: `it presents {{${r[1]}}} with words that give it a different meaning (“${clause.trim().slice(-60)}”)` };
    last = start + r[0].length;
  }
  return { ok: true, problem: null };
}

/** Replace each {{metric}} with its label and the approved value, formatted for display. */
export function renderInsightText(text: string, metrics: readonly InsightMetric[], currency: string): string {
  const byKey = new Map(metrics.map((m) => [m.key, m]));
  return text.replace(PLACEHOLDER, (_all, key: string) => {
    const m = byKey.get(key);
    if (!m) return "[unknown figure]";
    return `${m.label} (${m.kind === "percent" ? `${m.value}%` : fmt(m.minor, currency)})`;
  });
}
