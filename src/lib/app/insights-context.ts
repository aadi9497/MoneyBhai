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

export type MetricFamily = "income" | "expenditure" | "category" | "share" | "change" | "netSavings" | "savingsRate" | "investments" | "sent" | "received" | "transfers";

export interface InsightMetric {
  key: string;
  label: string;
  family: MetricFamily;
  kind: "amount" | "percent";
  /** Decimal string sent to the model (amounts in the reporting currency; percent with 2 dp). */
  value: string;
  /** Integer minor units (amounts) or basis points (percent). */
  minor: number;
  /** What the metric is about: a category id for category/share/change metrics, or "expenditure"/"income" for total changes. */
  subject?: string;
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
  for (const c of m.categories) out.push({ ...amount(`category:${c.id}`, `${c.name} expenditure`, "category", c.totalMinor), subject: c.id });
  // Calculated relationships (deterministic): each category's share of personal expenditure, in basis points.
  if (t.expensesMinor > 0) {
    for (const c of m.categories) {
      if (c.totalMinor <= 0) continue;
      const bp = Math.round((c.totalMinor * 10000) / t.expensesMinor);
      out.push({ key: `share:${c.id}`, label: `${c.name} share of personal expenditure`, family: "share", kind: "percent", value: (bp / 100).toFixed(2), minor: bp, subject: c.id });
    }
  }
  // Month-on-month changes between the last two months in view.
  if (m.comparison) {
    const span = `${fmtMonth(m.comparison.from, "short")} to ${fmtMonth(m.comparison.to, "short")}`;
    const [prev, last] = [m.months.at(-2)!, m.months.at(-1)!];
    out.push({ ...amount("change:expenditure", `change in personal expenditure, ${span}`, "change", last.totals.expensesMinor - prev.totals.expensesMinor), subject: "expenditure" });
    out.push({ ...amount("change:income", `change in income, ${span}`, "change", last.totals.incomeMinor - prev.totals.incomeMinor), subject: "income" });
    for (const r of m.comparison.rows) if (r.changeMinor !== 0) out.push({ ...amount(`change:${r.id}`, `change in ${r.name} expenditure, ${span}`, "change", r.changeMinor), subject: r.id });
  }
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
// Structured AI insights: the model chooses a type, metric ids and words; MoneyBhai
// supplies every number. Validation checks each claim's structure and meaning.
// ---------------------------------------------------------------------------

export const INSIGHT_TYPES = ["top_category", "spending_concern", "savings_opportunity", "savings_performance", "income_vs_expenditure", "category_change", "money_flows", "general_observation"] as const;
export type InsightType = (typeof INSIGHT_TYPES)[number];

/** The facts the model reasons over: labels and calculated relationships in words — no numbers to copy. */
export interface InsightFact {
  id: string;
  label: string;
  fact: string;
}

const band = (bp: number) =>
  bp >= 8000 ? "more than four-fifths" : bp >= 6500 ? "about two-thirds to four-fifths" : bp >= 5000 ? "about half to two-thirds" : bp >= 3300 ? "about a third to a half" : bp >= 2000 ? "about a fifth to a third" : bp >= 1000 ? "about a tenth to a fifth" : "under a tenth";

export function insightFacts(metrics: readonly InsightMetric[]): { facts: InsightFact[]; categoryRanking: string[] } {
  const by = new Map(metrics.map((m) => [m.key, m]));
  const cats = metrics.filter((m) => m.family === "category").sort((a, b) => b.minor - a.minor);
  const rank = new Map(cats.map((c, i) => [c.key, i]));
  const sign = (v: number, pos: string, neg: string, zero: string) => (v > 0 ? pos : v < 0 ? neg : zero);
  const facts = metrics.map((m): InsightFact => {
    let fact: string;
    switch (m.family) {
      case "category": {
        const r = rank.get(m.key)!;
        fact = m.minor <= 0 ? "no spending in this category" : r === 0 ? "the largest category" : `category number ${["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][r] ?? "eleven or lower"} by size`;
        break;
      }
      case "share":
        fact = `${band(m.minor)} of personal expenditure`;
        break;
      case "change":
        fact = sign(m.minor, "rose", "fell", "unchanged");
        break;
      case "netSavings":
        fact = sign(m.minor, "income exceeded personal expenditure (a surplus)", "personal expenditure exceeded income (a deficit)", "income and personal expenditure were equal");
        break;
      case "savingsRate":
        fact = m.minor <= 0 ? "nothing of income was kept" : `${band(m.minor)} of income was kept`;
        break;
      default: {
        const exp = by.get("expenditure")?.minor ?? 0;
        fact = m.minor === 0 ? "none" : m.family === "expenditure" || m.family === "income" ? "present" : exp > 0 && Math.abs(m.minor) > exp ? "larger than personal expenditure" : "present";
      }
    }
    return { id: m.key, label: m.label, fact };
  });
  return { facts, categoryRanking: cats.filter((c) => c.minor > 0).map((c) => c.key) };
}

/** Reasons an insight is rejected — sanitised codes, safe to show and log (no figures, records or prompts). */
export type InsightRejection =
  | "unknown_type"
  | "no_metrics"
  | "too_many_metrics"
  | "unknown_metric"
  | "type_metric_mismatch"
  | "stated_number"
  | "not_largest_category"
  | "contradicts_savings"
  | "contradicts_change"
  | "empty_text";

export const REJECTION_LABELS: Record<InsightRejection, string> = {
  unknown_type: "unknown insight type",
  no_metrics: "cited no figure",
  too_many_metrics: "cited too many figures",
  unknown_metric: "cited a figure that does not exist",
  type_metric_mismatch: "cited figures that do not fit its insight type",
  stated_number: "wrote a number itself",
  not_largest_category: "called a category the largest when it is not",
  contradicts_savings: "contradicted whether income exceeded spending",
  contradicts_change: "contradicted the direction of a change",
  empty_text: "had no explanation",
};

export interface RawInsight {
  type: string;
  title: string;
  metricIds: string[];
  observation: string;
  action?: string | null;
}
export interface ValidInsight {
  type: InsightType;
  title: string;
  metricIds: string[];
  observation: string;
  action: string | null;
}

type MetricRef = Pick<InsightMetric, "key" | "label" | "family" | "minor" | "subject">;

/** Strip Markdown emphasis and stray whitespace the model may add (formatting only). */
const clean = (t: string | null | undefined) => (t ?? "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();

/** Resolve a cited id: exact key, a key in {{ }} or with different case, or the metric's exact label. Never guesses. */
export function resolveMetricId(raw: string, metrics: readonly MetricRef[]): string | null {
  const t = raw.replace(/^\s*\{\{\s*|\s*\}\}\s*$/g, "").trim();
  const lower = t.toLowerCase();
  return metrics.find((m) => m.key === t)?.key ?? metrics.find((m) => m.key.toLowerCase() === lower)?.key ?? metrics.find((m) => m.label.toLowerCase() === lower)?.key ?? null;
}

const UP = /\b(rose|rise|risen|increase[sd]?|increasing|grew|grow(n|ing)?|higher|up)\b/i;
const DOWN = /\b(fell|fall(en|ing)?|decrease[sd]?|decreasing|dropped|drop|lower|down|declined?|declining|reduced)\b/i;
const SURPLUS = /\b(surplus|saved|kept|put aside|left over|positive (net )?savings|spent less than (you )?(earned|made|received))\b/i;
const DEFICIT = /\b(deficit|overspen\w*|shortfall|negative (net )?savings|spent more than (you )?(earned|made|received)|exceed(ed|s)? (your )?income)\b/i;

/**
 * Validate one structured insight against the approved metrics. Numbers are never accepted from the model
 * (a year that names the period is not a figure); every cited metric must exist and fit the insight type;
 * relationship claims are checked against the calculated values.
 */
export function validateInsight(raw: RawInsight, metrics: readonly MetricRef[], allowedYears: ReadonlySet<string>): { ok: true; insight: ValidInsight } | { ok: false; reason: InsightRejection } {
  const type = raw.type.trim().toLowerCase().replace(/[\s-]+/g, "_") as InsightType;
  if (!INSIGHT_TYPES.includes(type)) return { ok: false, reason: "unknown_type" };
  const title = clean(raw.title);
  const observation = clean(raw.observation);
  const action = clean(raw.action) || null;
  if (!observation) return { ok: false, reason: "empty_text" };
  if (!raw.metricIds.length) return { ok: false, reason: "no_metrics" };
  if (raw.metricIds.length > 4) return { ok: false, reason: "too_many_metrics" };
  const ids: string[] = [];
  for (const r of raw.metricIds) {
    const k = resolveMetricId(r, metrics);
    if (!k) return { ok: false, reason: "unknown_metric" };
    if (!ids.includes(k)) ids.push(k);
  }
  const words = `${title} ${observation} ${action ?? ""}`;
  const stray = (words.match(/\d[\d,.]*/g) ?? []).filter((n) => !allowedYears.has(n));
  if (stray.length) return { ok: false, reason: "stated_number" };

  const cited = ids.map((k) => metrics.find((m) => m.key === k)!);
  const has = (...f: MetricFamily[]) => cited.some((m) => f.includes(m.family));
  const fits: Record<InsightType, boolean> = {
    top_category: has("category", "share"),
    spending_concern: has("category", "share", "expenditure", "change"),
    savings_opportunity: has("category", "share", "expenditure"),
    savings_performance: has("netSavings", "savingsRate"),
    income_vs_expenditure: has("income") && has("expenditure", "netSavings"),
    category_change: has("change"),
    money_flows: has("investments", "transfers", "sent", "received"),
    general_observation: true,
  };
  if (!fits[type]) return { ok: false, reason: "type_metric_mismatch" };

  if (type === "top_category") {
    const max = Math.max(...metrics.filter((m) => m.family === "category").map((m) => m.minor));
    const subjects = cited.filter((m) => m.family === "category" || m.family === "share").map((m) => m.subject);
    const tops = metrics.filter((m) => m.family === "category" && m.minor === max && max > 0).map((m) => m.subject);
    if (!subjects.some((s) => tops.includes(s))) return { ok: false, reason: "not_largest_category" };
  }
  const net = metrics.find((m) => m.key === "netSavings")?.minor;
  if (net !== undefined && (type === "savings_performance" || type === "income_vs_expenditure" || has("netSavings", "savingsRate"))) {
    if ((net > 0 && DEFICIT.test(words)) || (net < 0 && SURPLUS.test(words) && !DEFICIT.test(words))) return { ok: false, reason: "contradicts_savings" };
  }
  for (const c of cited.filter((m) => m.family === "change")) {
    if ((c.minor > 0 && DOWN.test(words) && !UP.test(words)) || (c.minor < 0 && UP.test(words) && !DOWN.test(words))) return { ok: false, reason: "contradicts_change" };
  }
  return { ok: true, insight: { type, title: title || observation.slice(0, 60), metricIds: ids, observation, action } };
}

export interface InsightDiagnostics {
  received: number;
  kept: number;
  rejected: Partial<Record<InsightRejection, number>>;
}

export function validateInsights(raw: readonly RawInsight[], metrics: readonly MetricRef[], allowedYears: ReadonlySet<string>): { insights: ValidInsight[]; diagnostics: InsightDiagnostics } {
  const insights: ValidInsight[] = [];
  const rejected: Partial<Record<InsightRejection, number>> = {};
  for (const r of raw) {
    const v = validateInsight(r, metrics, allowedYears);
    if (v.ok) insights.push(v.insight);
    else rejected[v.reason] = (rejected[v.reason] ?? 0) + 1;
  }
  return { insights, diagnostics: { received: raw.length, kept: insights.length, rejected } };
}

/** Years that name the period in view (e.g. "2026"): the only digits the model may write. */
export function periodYears(period: string, metrics: readonly Pick<InsightMetric, "key">[]): Set<string> {
  return new Set([...(period.match(/\b(19|20)\d{2}\b/g) ?? []), ...metrics.flatMap((m) => m.key.match(/\b(19|20)\d{2}(?=-)/g) ?? [])]);
}

export function describeDiagnostics(d: InsightDiagnostics): string {
  const parts = Object.entries(d.rejected).map(([k, n]) => `${n} ${REJECTION_LABELS[k as InsightRejection]}`);
  return parts.length ? parts.join("; ") : "";
}

/** The verified figures for an insight, each with its label and the approved value (inserted by MoneyBhai). */
export function insightFigures(metricIds: readonly string[], metrics: readonly InsightMetric[], currency: string): string[] {
  return metricIds.flatMap((k) => {
    const m = metrics.find((x) => x.key === k);
    if (!m) return [];
    const v = m.kind === "percent" ? `${m.value}%` : m.family === "change" && m.minor > 0 ? `+${fmt(m.minor, currency)}` : fmt(m.minor, currency);
    return [`${m.label.charAt(0).toUpperCase()}${m.label.slice(1)}: ${v}`];
  });
}
