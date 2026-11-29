/**
 * Official outputs. Everything here is derived from ONE source: the approved
 * master ledger (latest approved version of every approved month). Draft
 * months never appear. The five JSON files and the Excel workbook are all
 * built from the same OfficialModel, and the model validates itself.
 */
import { monthFigures, sumTotals, totalsFromEntries, trend, type TrendPoint } from "@/lib/finance/analytics";
import { buildTxnViews, profileObligations } from "@/lib/finance/reconcile";
import type { LedgerEntry, MonthKey, MonthTotals } from "@/lib/finance/types";
import { TYPE_LABELS } from "@/lib/format";
import { minorUnitExponent } from "@/lib/money";
import { layerOfEntry, type DecisionLayer } from "./review";
import { SKILL_NAME, type Workspace } from "./types";
import { reportingCategory } from "./workspace";

export const OUTPUT_SCHEMA_VERSION = 1;

export interface OfficialEntry extends LedgerEntry {
  version: number;
  accountName: string;
  typeLabel: string;
  categoryName: string | null;
  reportsUnderId: string | null;
  reportsUnder: string | null;
  layer: DecisionLayer;
  fileName: string | null;
  fileFingerprint: string | null;
  sourceRef: string | null;
  extractionMethod: string | null;
  provenance: string;
  /** Amounts the user confirmed for this entry (never estimated). */
  userConfirmed: ("base_currency_amount" | "housing_personal_share" | "personal_share" | "other_entries_report" | "assigned_accounting_date")[];
}

export interface OfficialMonth {
  month: MonthKey;
  version: number;
  /** A draft revision is in progress; this approved version stays official until the revision is approved. */
  revisionInProgress: boolean;
  approvedAt: string;
  note: string | null;
  totals: MonthTotals;
  investmentContributionsMinor: number;
  investmentWithdrawalsMinor: number;
  categoryTotals: { categoryId: string; name: string; totalMinor: number }[];
  entries: OfficialEntry[];
}

export interface OfficialCheck {
  check: string;
  expected: number;
  actual: number;
  ok: boolean;
  unit: "money" | "count";
}

export interface OfficialModel {
  generatedAt: string;
  profile: string;
  currency: string;
  minorUnitExponent: number;
  months: OfficialMonth[];
  lifetime: MonthTotals;
  years: { year: string; totals: MonthTotals }[];
  trend: TrendPoint[];
  matrix: { months: MonthKey[]; rows: { categoryId: string; name: string; cells: number[]; totalMinor: number }[]; monthTotals: number[]; grandTotalMinor: number };
  ledger: OfficialEntry[];
  validation: OfficialCheck[];
}

export function buildOfficialModel(ws: Workspace, generatedAt: Date = new Date()): OfficialModel {
  const engine = ws.engine;
  const cur = engine.profile.baseCurrency;
  const figures = monthFigures(engine, buildTxnViews(engine), { includeDrafts: false });
  const txns = new Map(engine.transactions.map((t) => [t.id, t]));
  const accounts = new Map(engine.accounts.map((a) => [a.id, a.alias]));
  const catName = (id: string | null) => (id ? (engine.categories.find((c) => c.id === id)?.name ?? id) : null);

  const months: OfficialMonth[] = figures.map((f) => {
    const closure = engine.closures[f.month];
    const latest = closure.versions.at(-1)!;
    const entries: OfficialEntry[] = latest.entries.map((e) => {
      const t = txns.get(e.txnId);
      const top = e.categoryId ? reportingCategory(ws, e.categoryId) : null;
      return {
        ...e,
        version: latest.version,
        accountName: accounts.get(e.accountId) ?? e.accountId,
        typeLabel: TYPE_LABELS[e.type],
        categoryName: catName(e.categoryId),
        reportsUnderId: top,
        reportsUnder: catName(top),
        layer: layerOfEntry(e),
        fileName: t?.fileName ?? null,
        fileFingerprint: t?.fileFingerprint ?? null,
        sourceRef: t?.sourceRef ?? null,
        extractionMethod: t?.extractionMethod ?? (t ? t.origin : null),
        userConfirmed: [
          ...(engine.resolutions.fxBaseAmounts[e.txnId] ? (["base_currency_amount"] as const) : []),
          ...(engine.resolutions.housingShares[e.txnId] !== undefined ? (["housing_personal_share"] as const) : []),
          ...(e.personalShareMinor != null && engine.resolutions.housingShares[e.txnId] === undefined ? (["personal_share"] as const) : []),
          ...(e.reportedSentMinor || e.reportedReceivedMinor ? (["other_entries_report"] as const) : []),
          ...(e.dateSource === "assigned" ? (["assigned_accounting_date"] as const) : []),
        ],
        provenance: !t ? "" : t.origin === "manual" ? `Manual entry — ${t.sourceRef ?? "user"}` : `${t.fileName ?? "file"}, ${t.sourceRef ?? `row ${t.rowRef}`} (${t.extractionMethod ?? t.origin}, sha256 ${t.fileFingerprint?.slice(0, 12) ?? "?"})`,
      };
    });
    // Every active top-level category is reported (0 when unused), plus any category the approved entries use.
    const byTop = new Map<string, number>(engine.categories.filter((c) => !c.archived && !ws.categoryMeta[c.id]?.parentId && !ws.categoryMeta[c.id]?.mergedInto).map((c) => [c.id, 0]));
    for (const e of entries) if (e.expenseMinor !== 0 && e.reportsUnderId) byTop.set(e.reportsUnderId, (byTop.get(e.reportsUnderId) ?? 0) + e.expenseMinor);
    return {
      month: f.month,
      version: latest.version,
      revisionInProgress: closure.state === "reopened",
      approvedAt: latest.approvedAt,
      note: latest.note,
      totals: latest.totals,
      investmentContributionsMinor: entries.filter((e) => e.investmentMinor > 0).reduce((a, e) => a + e.investmentMinor, 0),
      investmentWithdrawalsMinor: -entries.filter((e) => e.investmentMinor < 0).reduce((a, e) => a + e.investmentMinor, 0),
      categoryTotals: [...byTop].map(([categoryId, totalMinor]) => ({ categoryId, name: catName(categoryId)!, totalMinor })).sort((a, b) => a.name.localeCompare(b.name)),
      entries,
    };
  });
  const ledger = months.flatMap((m) => m.entries).sort((a, b) => a.date.localeCompare(b.date) || a.txnId.localeCompare(b.txnId));
  const lifetime = sumTotals(months.map((m) => m.totals), cur);
  const ids = [...new Set(months.flatMap((m) => m.categoryTotals.map((c) => c.categoryId)))];
  const matrixRows = ids
    .map((categoryId) => {
      const cells = months.map((m) => m.categoryTotals.find((c) => c.categoryId === categoryId)?.totalMinor ?? 0);
      return { categoryId, name: catName(categoryId)!, cells, totalMinor: cells.reduce((a, b) => a + b, 0) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const matrix = { months: months.map((m) => m.month), rows: matrixRows, monthTotals: months.map((m) => m.totals.expensesMinor), grandTotalMinor: matrixRows.reduce((a, r) => a + r.totalMinor, 0) };

  const fromLedger = totalsFromEntries(ledger, cur);
  const check = (name: string, expected: number, actual: number, unit: OfficialCheck["unit"] = "money"): OfficialCheck => ({ check: name, expected, actual, ok: expected === actual, unit });
  const validation: OfficialCheck[] = [];
  for (const m of months) {
    const t = totalsFromEntries(m.entries, cur);
    validation.push(check(`${m.month} v${m.version}: expenses = sum of approved entries`, m.totals.expensesMinor, t.expensesMinor));
    validation.push(check(`${m.month} v${m.version}: income = sum of approved entries`, m.totals.incomeMinor, t.incomeMinor));
    validation.push(check(`${m.month} v${m.version}: investments = sum of approved entries`, m.totals.investmentsMinor, t.investmentsMinor));
    validation.push(check(`${m.month} v${m.version}: category totals = expenses`, m.totals.expensesMinor, m.categoryTotals.reduce((a, c) => a + c.totalMinor, 0)));
  }
  validation.push(check("Lifetime income = Master Data", lifetime.incomeMinor, fromLedger.incomeMinor));
  validation.push(check("Lifetime expenditure = Master Data", lifetime.expensesMinor, fromLedger.expensesMinor));
  validation.push(check("Lifetime net savings = Master Data", lifetime.netSavingsMinor, fromLedger.netSavingsMinor));
  validation.push(check("Lifetime investments = Master Data", lifetime.investmentsMinor, fromLedger.investmentsMinor));
  validation.push(check("Category matrix total = lifetime expenditure", lifetime.expensesMinor, matrix.grandTotalMinor));
  validation.push(check("Income sheet total = lifetime income", lifetime.incomeMinor, ledger.filter((e) => e.incomeMinor !== 0).reduce((a, e) => a + e.incomeMinor, 0)));
  validation.push(check("Monthly sheets total = lifetime expenditure", lifetime.expensesMinor, months.reduce((a, m) => a + m.entries.reduce((s, e) => s + e.expenseMinor, 0), 0)));
  validation.push(check("Master Data rows = approved entries", months.reduce((a, m) => a + m.entries.length, 0), ledger.length, "count"));
  validation.push(check("Other Entries – Sent = Master Data (money sent + informational reports)", lifetime.otherEntriesSentMinor ?? lifetime.otherSentMinor, fromLedger.otherEntriesSentMinor ?? fromLedger.otherSentMinor));
  validation.push(check("Other Entries – Received = Master Data (money received + informational reports)", lifetime.otherEntriesReceivedMinor ?? lifetime.otherReceivedMinor, fromLedger.otherEntriesReceivedMinor ?? fromLedger.otherReceivedMinor));

  return {
    generatedAt: generatedAt.toISOString(),
    profile: engine.profile.name,
    currency: cur,
    minorUnitExponent: minorUnitExponent(cur),
    months,
    lifetime,
    years: [...new Set(months.map((m) => m.month.slice(0, 4)))].sort().map((year) => ({ year, totals: sumTotals(months.filter((m) => m.month.startsWith(year)).map((m) => m.totals), cur) })),
    trend: trend(figures),
    matrix,
    ledger,
    validation,
  };
}

const header = (ws: Workspace, model: OfficialModel, kind: string) => ({
  schemaVersion: OUTPUT_SCHEMA_VERSION,
  kind,
  producedBy: SKILL_NAME,
  generatedAt: model.generatedAt,
  profileId: ws.engine.profile.id,
  currency: model.currency,
  amountUnit: "integer minor units",
  minorUnitExponent: model.minorUnitExponent,
  basis: "Approved months only (latest approved version of each). Draft months are never included.",
});

export interface OutputFiles {
  "profile.json": unknown;
  "rulebook.json": unknown;
  "transactions.json": unknown;
  "reconciliation.json": unknown;
  "analytics.json": unknown;
}

export function buildOutputs(ws: Workspace, model: OfficialModel): OutputFiles {
  const e = ws.engine;
  const p = e.profile;
  const approvedMonths = new Set(model.months.map((m) => m.month));
  const owed = profileObligations(e);
  return {
    "profile.json": {
      ...header(ws, model, "profile"),
      profile: { id: p.id, alias: p.name, country: p.country, baseCurrency: p.baseCurrency, timezone: p.timezone, sharedHousing: p.sharedHousing, cashPolicy: p.cashPolicy },
      accounts: e.accounts.map((a) => ({ ...a, institution: ws.accountMeta[a.id]?.institution ?? null, documentTypes: ws.accountMeta[a.id]?.documentTypes ?? [], note: ws.accountMeta[a.id]?.note ?? null })),
      incomeSources: p.incomeSources,
      categories: e.categories.map((c) => ({ ...c, description: ws.categoryMeta[c.id]?.description ?? "", parentId: ws.categoryMeta[c.id]?.parentId ?? null, mergedInto: ws.categoryMeta[c.id]?.mergedInto ?? null })),
    },
    "rulebook.json": {
      ...header(ws, model, "rulebook"),
      precedence: [
        "1. Your correction for this transaction",
        "2. Your adjustment for this merchant in this month",
        "2b. Your own classification from an imported historical workbook",
        "3. Your permanent rules (highest priority, then latest version)",
        "4. Profile accounting policies (card repayments, own-account transfers, designated income sources, cash policy, fees, cashback, refunds)",
        "5. Merchant categories learned from your approved months, then the built-in merchant patterns",
        "6. Interpreter (LLM) suggestion — provisional until you approve the month preview",
        "7. Pending: you are asked",
      ],
      categories: e.categories.map((c) => ({ id: c.id, name: c.name, definition: ws.categoryMeta[c.id]?.description ?? "", parentId: ws.categoryMeta[c.id]?.parentId ?? null, foundation: c.foundation, archived: c.archived, mergedInto: ws.categoryMeta[c.id]?.mergedInto ?? null })),
      naturalLanguageRules: ws.rulebook,
      engineRules: e.rules,
      monthlyAdjustments: e.monthlyAdjustments,
      policies: {
        cashPolicy: p.cashPolicy,
        sharedHousing: p.sharedHousing,
        sharedExpenseQuestionThresholdMinor: p.sharedExpenseSuggestionMinor === Number.MAX_SAFE_INTEGER ? null : p.sharedExpenseSuggestionMinor,
        incomeSources: p.incomeSources,
        oneTimeCorrections: "One-time corrections apply only to their transaction and never become rules automatically.",
      },
    },
    "transactions.json": {
      ...header(ws, model, "transactions"),
      approvedMonths: model.months.map((m) => ({ month: m.month, version: m.version })),
      entries: model.ledger,
    },
    "reconciliation.json": {
      ...header(ws, model, "reconciliation"),
      months: model.months.map((m) => {
        const s = ws.months[m.month];
        const closure = e.closures[m.month];
        return {
          month: m.month,
          status: closure.state,
          officialVersion: m.version,
          revisionInProgress: closure.revision ? { startedAt: closure.revision.startedAt, reason: closure.revision.reason, fromVersion: closure.revision.fromVersion } : null,
          cancelledRevisions: closure.cancelledRevisions ?? [],
          versions: closure.versions.map((v) => ({ version: v.version, approvedAt: v.approvedAt, note: v.note, totals: v.totals, entryCount: v.entries.length })),
          approvals: s?.approvals ?? [],
          reopenings: s?.reopenings ?? [],
          sourceInventory: s ? Object.values(s.inventory) : [],
          sourceGate: s?.sourceGate ?? null,
          documents: ws.documents.filter((d) => d.month === m.month).map((d) => ({ ...d, mapping: undefined })),
          clarifications: s?.clarifications ?? [],
          userDecisions: ws.decisions.filter((d) => d.month === m.month),
          interpretations: ws.interpretations.filter((i) => i.month === m.month),
          sharedExpenses: e.sharedExpenses.filter((x) => x.date.startsWith(m.month)),
          settlements: e.settlements.filter((x) => x.date.startsWith(m.month)),
          exclusions: m.entries.filter((x) => x.type === "excluded" || x.type === "informational").map((x) => ({ txnId: x.txnId, description: x.description, reason: x.reason })),
          validation: model.validation.filter((v) => v.check.startsWith(m.month)),
        };
      }),
      historicalWorkbooks: ws.historicalWorkbooks,
      outstanding: { receivablesMinor: owed.receivablesMinor, payablesMinor: owed.payablesMinor, obligations: owed.list.filter((o) => approvedMonths.has(o.date.slice(0, 7))) },
      validation: model.validation,
    },
    "analytics.json": {
      ...header(ws, model, "analytics"),
      definitions: {
        netSavings: "Total income − total personal expenditure",
        savingsRate: "Net savings ÷ positive income × 100, rounded to 2 decimals; null when income ≤ 0",
        investments: "Tracked separately from expenditure: contributions positive, withdrawals negative",
      },
      months: model.months.map((m) => ({ month: m.month, version: m.version, revisionInProgress: m.revisionInProgress, totals: m.totals, investmentContributionsMinor: m.investmentContributionsMinor, investmentWithdrawalsMinor: m.investmentWithdrawalsMinor, categoryTotals: m.categoryTotals })),
      years: model.years,
      lifetime: model.lifetime,
      categoryMatrix: model.matrix,
      trend: model.trend,
      validation: model.validation,
    },
  };
}
