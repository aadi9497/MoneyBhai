/**
 * Rule precedence: explicit approved rules always outrank learned historical rules, whatever their priority
 * or age; transaction corrections and month adjustments stay on top; learned rules still apply when no
 * higher-priority rule matches. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { SEPTEMBER_STATEMENT, classicTrackerWorkbook } from "../scripts/generate-migration-fixtures";
import {
  LEARNED_PREFIX,
  applyAccountChoices,
  applyCategoryChoices,
  approveHistoricalMonths,
  approvedHistoricalRecords,
  classificationSources,
  confirmHistoricalHousing,
  historicalHousingRows,
  historicalMonths,
  importPlan,
  inspectWorkbook,
  learnPatterns,
  patternConflicts,
  patternRuleDecision,
  planLabels,
  proposeCategories,
  suggestLabels,
  suggestLayouts,
  writtenRuleDecision,
  type MigrationPlan,
} from "@/lib/app/migration";
import { parseCsvText } from "@/lib/finance/csv";
import { buildTxnViews } from "@/lib/finance/reconcile";
import { readWorkbook, sha256HexBytes } from "@/lib/files/xlsx";
import { applyDecisions, buildOfficialModel, createWorkspace, decisionInput, extractTabular, onboardingInput, type Workspace } from "@/lib/reconciliation";

const NOW = new Date("2026-10-01T10:00:00Z");
const LATER = new Date("2026-10-05T10:00:00Z");

function profile(id = "rules-test"): Workspace {
  const ws = createWorkspace(onboardingInput.parse({
    profile: { id, alias: "Rules test (synthetic)", country: "AU", baseCurrency: "USD", timezone: "UTC", sharedHousing: false, cashPolicy: "withdrawal_expense", sharedExpenseQuestionThreshold: null, housingExpenses: [] },
    accounts: [{ id: "everyday", alias: "Everyday account", kind: "bank", currency: "USD", institution: null, last4: null, documentTypes: [], requiresStatements: true }],
    incomeSources: [{ id: "acme", name: "Acme salary", kind: "salary", keywords: [] }],
    categories: [
      { op: "add", id: "groceries", name: "Groceries", description: "", parentId: null, userStatement: "Add Groceries." },
      { op: "add", id: "pets", name: "Pets", description: "", parentId: null, userStatement: "Add Pets." },
    ],
    rules: [],
    userStatement: "Synthetic test profile.",
  }), "2026-09", NOW);
  return extractTabular(ws, { fileName: "sept.csv", fingerprint: "d".repeat(64), kind: "csv", sheet: null, rows: parseCsvText(SEPTEMBER_STATEMENT).rows, searchableText: SEPTEMBER_STATEMENT, accountId: "everyday", month: "2026-09", documentType: "CSV statement", dateFormat: { value: "DD/MM/YYYY", userStatement: "Day first." }, now: NOW }).ws;
}

const explicitRule = (pattern: string, categoryId: string, priority = 100, name = `Manual: ${pattern} → ${categoryId}`) =>
  decisionInput.parse({ kind: "add_rule", rule: { text: name, userStatement: name, structured: { name, conditions: { descriptionContains: pattern, direction: "money_out" }, action: { type: "personal_expense", categoryId, incomeSourceId: null }, priority, effectiveFrom: "2026-01" } } });
const learnedRule = (pattern: string, categoryId: string, priority = 100) => {
  const d = patternRuleDecision({ pattern, direction: "money_out", type: "personal_expense", categoryId }, null, "2026-01", []);
  if (d.kind !== "add_rule" || !d.rule.structured) throw new Error("expected a structured add_rule decision");
  return decisionInput.parse({ ...d, rule: { ...d.rule, structured: { ...d.rule.structured, priority } } });
};
const decide = (ws: Workspace, d: unknown[], at = NOW) => applyDecisions(ws, d as never, at).ws;
const cls = (ws: Workspace, needle: string) => buildTxnViews(ws.engine).find((v) => v.txn.description.includes(needle))!.classification;
const ruleName = (ws: Workspace, needle: string) => ws.engine.rules.find((r) => r.id === cls(ws, needle).ruleId)?.name ?? null;

describe("explicit approved rules always outrank learned historical rules", () => {
  it("an imported explicit (written) rule overrides a learned pattern, even though the learned rule is newer and higher-priority", () => {
    let ws = profile();
    ws = decide(ws, [writtenRuleDecision({ sheet: "Rules", row: 1, text: "Coles = Groceries", structured: { pattern: "COLES", categoryId: "groceries" } }, { text: "Coles = Groceries", structured: { pattern: "COLES", categoryId: "groceries" } }, "2026-01", ws.engine.categories)], NOW);
    ws = decide(ws, [learnedRule("COLES", "household", 1000)], LATER);
    expect(cls(ws, "COLES")).toMatchObject({ source: "user_rule", categoryId: "groceries" });
    expect(ruleName(ws, "COLES")).toMatch(/^Imported rule/);
  });

  it("a manually created explicit rule overrides a learned pattern created later, whatever the priorities", () => {
    let ws = profile();
    ws = decide(ws, [explicitRule("NETFLIX", "miscellaneous", 1)], NOW);
    ws = decide(ws, [learnedRule("NETFLIX", "shopping", 1000)], LATER);
    expect(cls(ws, "NETFLIX")).toMatchObject({ source: "user_rule", categoryId: "miscellaneous" });
    expect(ruleName(ws, "NETFLIX")).toBe("Manual: NETFLIX → miscellaneous");
  });

  it("a newer learned pattern cannot override an older explicit rule (and an older learned rule loses to a newer explicit one)", () => {
    let ws = profile();
    ws = decide(ws, [explicitRule("UBER", "transport")], NOW);
    ws = decide(ws, [learnedRule("UBER", "shopping")], LATER);
    expect(cls(ws, "UBER").categoryId).toBe("transport");
    let ws2 = profile();
    ws2 = decide(ws2, [learnedRule("UBER", "shopping")], NOW);
    ws2 = decide(ws2, [explicitRule("UBER", "transport")], LATER);
    expect(cls(ws2, "UBER").categoryId).toBe("transport");
  });

  it("transaction corrections and month adjustments keep precedence over every rule", () => {
    let ws = profile();
    ws = decide(ws, [explicitRule("COLES", "groceries"), learnedRule("COLES", "household")]);
    const coles = cls(ws, "COLES");
    expect(coles.categoryId).toBe("groceries");
    const id = buildTxnViews(ws.engine).find((v) => v.txn.description.includes("COLES"))!.txn.id;
    const month = decide(ws, [decisionInput.parse({ kind: "classify", txnId: id, classification: { type: "personal_expense", categoryId: "pets", incomeSourceId: null }, scope: "month", confirmPermanent: false, note: null, userStatement: "This month Coles was for the pets." })]);
    expect(cls(month, "COLES")).toMatchObject({ source: "monthly_adjustment", categoryId: "pets" });
    const one = decide(ws, [decisionInput.parse({ kind: "classify", txnId: id, classification: { type: "personal_expense", categoryId: "shopping", incomeSourceId: null }, scope: "this", confirmPermanent: false, note: null, userStatement: "This one was shopping." })]);
    expect(cls(one, "COLES")).toMatchObject({ source: "correction", categoryId: "shopping" });
  });

  it("a learned rule still applies when no explicit rule matches, and is counted as a learned pattern", () => {
    let ws = profile();
    ws = decide(ws, [explicitRule("COLES", "groceries"), learnedRule("CAFE MILANO", "food"), learnedRule("COLES", "household")]);
    expect(cls(ws, "CAFE MILANO")).toMatchObject({ source: "user_rule", categoryId: "food" });
    expect(ruleName(ws, "CAFE MILANO")).toMatch(new RegExp(`^${LEARNED_PREFIX}`));
    const s = classificationSources(ws, "2026-09");
    expect(s.learnedPattern).toBe(1);
    expect(s.otherUserRule).toBe(1);
  });

  it("between explicit rules the existing priority, then newest, behaviour is unchanged and the applied rule is named", () => {
    let ws = profile();
    ws = decide(ws, [explicitRule("PETBARN", "pets", 100, "High priority"), explicitRule("PETBARN", "shopping", 90, "Lower priority")]);
    expect(ruleName(ws, "PETBARN")).toBe("High priority");
    expect(cls(ws, "PETBARN").reason).toBe("Your rule “High priority”.");
    let tie = profile();
    tie = decide(tie, [explicitRule("PETBARN", "pets", 100, "Older")], NOW);
    tie = decide(tie, [explicitRule("PETBARN", "shopping", 100, "Newer")], LATER);
    expect(ruleName(tie, "PETBARN")).toBe("Newer");
  });
});

describe("migration review shows conflicts with explicit rules before a pattern is approved", () => {
  it("flags existing explicit rules and kept written rules that classify the pattern differently", () => {
    let ws = profile();
    ws = decide(ws, [explicitRule("COLES", "groceries", 100, "My Coles rule")]);
    const proposal = { pattern: "COLES", direction: "money_out" as const, type: "personal_expense" as const, categoryId: "household", examples: ["Coles groceries"] };
    expect(patternConflicts(ws, proposal)).toEqual([{ name: "My Coles rule", type: "personal_expense", categoryId: "groceries", source: "existing_rule" }]);
    expect(patternConflicts(ws, { ...proposal, categoryId: "groceries" })).toEqual([]);
    expect(patternConflicts(profile(), proposal, [{ pattern: "COLES", categoryId: "groceries" }])).toEqual([{ name: "description contains “COLES”", type: "personal_expense", categoryId: "groceries", source: "written_rule_in_this_import" }]);
    // A learned rule is not an explicit rule: it is never reported as one.
    expect(patternConflicts(decide(profile(), [learnedRule("COLES", "groceries")]), proposal)).toEqual([]);
  });
});

describe("profile isolation and approved results are unchanged by rules", () => {
  it("rules live in one profile only; approved historical months keep their figures", async () => {
    const bytes = await classicTrackerWorkbook();
    const grids = await readWorkbook(bytes);
    const inspection = inspectWorkbook(grids);
    const roles = Object.fromEntries(inspection.map((s) => [s.name, s.suggestedRole]));
    const layouts = suggestLayouts(grids, inspection, roles);
    for (const l of layouts) {
      if (l.mapping.signFromType) continue;
      l.signConfirmed = true;
      l.mapping.base.positiveMeans = l.sheets.includes("Income") ? "money_in" : "money_out";
    }
    const base = createWorkspace(onboardingInput.parse({ profile: { id: "history", alias: "History (synthetic)", country: "AU", baseCurrency: "USD", timezone: "UTC", sharedHousing: false, cashPolicy: "withdrawal_expense", sharedExpenseQuestionThreshold: null, housingExpenses: ["Rent"] }, accounts: [{ id: "everyday", alias: "Everyday account", kind: "bank", currency: "USD", institution: null, last4: null, documentTypes: [], requiresStatements: true }], incomeSources: [], categories: [], rules: [], userStatement: "x" }), "2026-09", NOW);
    const plan: MigrationPlan = { fileName: "t.xlsx", fingerprint: await sha256HexBytes(bytes), roles, layouts, labels: { types: {}, categories: {}, accounts: {} }, defaultAccountId: "everyday", leftOut: [], confirmedAmounts: [{ sheet: "Jul 2026", row: 9, amount: "60.13", userStatement: "x" }, { sheet: "Aug 2026", row: 9, amount: "0.30", userStatement: "x" }] };
    plan.labels = suggestLabels(base, planLabels(grids, plan));
    plan.labels = suggestLabels(base, planLabels(grids, plan), plan.labels);
    const cats = applyCategoryChoices(base, proposeCategories(base, planLabels(grids, plan).categories, plan.labels), "x", NOW);
    const acc = applyAccountChoices(cats.ws, ["Visa card"], "x", NOW);
    plan.labels = { ...plan.labels, categories: { ...plan.labels.categories, ...cats.categories }, accounts: { ...plan.labels.accounts, ...acc.accounts } };
    let ws = importPlan(acc.ws, grids, plan, "x", NOW).ws;
    const months = historicalMonths(ws, NOW).map((m) => m.month);
    ws = confirmHistoricalHousing(ws, historicalHousingRows(ws, months).map((h) => h.txnId), "x", NOW);
    ws = approveHistoricalMonths(ws, months, "Yes, I approve these historical months as final.", NOW);
    const before = JSON.stringify(buildOfficialModel(ws, NOW).months.map((m) => [m.month, m.totals, m.categoryTotals]));
    const other = profile("other-profile");
    const withRules = decide(ws, learnPatterns(approvedHistoricalRecords(ws)).filter((p) => p.type !== "income").map((p) => patternRuleDecision(p, null, "2026-09", ws.engine.categories)));
    expect(withRules.engine.rules.length).toBeGreaterThan(0);
    expect(withRules.engine.rules.every((r) => r.tier === "learned")).toBe(true);
    expect(JSON.stringify(buildOfficialModel(withRules, NOW).months.map((m) => [m.month, m.totals, m.categoryTotals]))).toBe(before);
    expect(other.engine.rules).toEqual([]);
  });
});
