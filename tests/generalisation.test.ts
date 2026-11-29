/**
 * Generalisation audit regressions (synthetic data only): a new user starts
 * empty, nothing assumes a country, currency, institution or household, built-in
 * merchant words are generic and overridable, and demo data never reaches a
 * personal workspace.
 */
import { describe, expect, it } from "vitest";
import { knownMerchantCategory } from "@/lib/finance/classify";
import { FOUNDATION_CATEGORIES } from "@/lib/finance/categories";
import { parseCsvText } from "@/lib/finance/csv";
import { buildTxnViews } from "@/lib/finance/reconcile";
import { newPersonalProfileState } from "@/lib/finance/state";
import {
  SkillError,
  applyCategoryOp,
  applyDecisions,
  buildPreview,
  confirmSourceGate,
  createWorkspace,
  decisionInput,
  extractTabular,
  gateStatus,
  housingQuestionApplies,
  onboardingInput,
  type Workspace,
} from "@/lib/reconciliation";

const NOW = new Date("2026-06-05T09:00:00Z");
const M = "2026-05";

function onboarding(extra: { housingExpenses?: string[]; sharedHousing?: boolean } = {}) {
  return onboardingInput.parse({
    profile: { id: "kai-synthetic", alias: "Kai (synthetic)", country: "JP", baseCurrency: "JPY", timezone: "Asia/Tokyo", sharedHousing: extra.sharedHousing ?? false, cashPolicy: "cash_wallet", sharedExpenseQuestionThreshold: null, housingExpenses: extra.housingExpenses ?? [] },
    accounts: [
      { id: "river-bank", alias: "River Bank (fictional)", kind: "bank", currency: "JPY", institution: null, last4: "8642", documentTypes: [] },
      { id: "river-savings", alias: "River Savings (fictional)", kind: "savings", currency: "JPY", institution: null, last4: "1357", documentTypes: [], requiresStatements: false },
    ],
    userStatement: "Synthetic onboarding.",
  });
}

const CSV = [
  "Date,Description,Amount,Balance",
  "2026-05-02,CORNER CAFE SHIBUYA,-1200,98800",
  "2026-05-03,PARENTING BOOKS,-3000,95800",
  "2026-05-04,Online Transfer to SAV ...1357 ref 99,-5000,90800",
  "2026-05-05,TRANSFER TO ACCT ****2468,-700,90100",
  "2026-05-06,STREAMFLIX MONTHLY,-990,89110",
].join("\n");

function withStatement(ws: Workspace): Workspace {
  return extractTabular(ws, { fileName: "river-2026-05.csv", fingerprint: "e".repeat(64), kind: "csv", sheet: null, rows: parseCsvText(CSV).rows, searchableText: CSV, accountId: "river-bank", month: M, documentType: "bank CSV", positiveMeans: { value: "money_in", userStatement: "Positive amounts are money in." }, now: NOW }).ws;
}
const decide = (ws: Workspace, ...raw: unknown[]) => applyDecisions(ws, raw.map((r) => decisionInput.parse(r)), NOW).ws;
const viewOf = (ws: Workspace, description: string) => buildTxnViews(ws.engine).find((v) => v.txn.description === description)!;

describe("a new personal workspace starts empty", () => {
  it("has no accounts, income, rules, mappings, transactions, decisions or demo flags — only the editable default categories", () => {
    const e = newPersonalProfileState({ id: "p1", name: "New person", country: "BR", baseCurrency: "BRL", timezone: "America/Sao_Paulo", sharedHousing: false, cashPolicy: "withdrawal_expense", sharedExpenseSuggestionMinor: Number.MAX_SAFE_INTEGER, incomeSources: [] });
    expect(e.profile.isDemo).toBe(false);
    expect([e.accounts, e.rules, e.transactions, e.batches, e.sharedExpenses, e.settlements, e.audit, e.monthlyAdjustments].every((x) => x.length === 0)).toBe(true);
    expect([e.mappings, e.corrections, e.closures, e.resolutions.housingShares, e.suggestions].every((x) => Object.keys(x ?? {}).length === 0)).toBe(true);
    expect(e.categories.map((c) => c.id)).toEqual(FOUNDATION_CATEGORIES.map((c) => c.id));
    const ws = createWorkspace(onboarding(), M, NOW);
    expect(ws.engine.profile).toMatchObject({ country: "JP", baseCurrency: "JPY", isDemo: false, incomeSources: [] });
    expect(ws.engine.accounts.map((a) => a.id)).toEqual(["river-bank", "river-savings"]);
    expect(Object.keys(ws.months[M].inventory)).toEqual(["river-bank", "river-savings"]);
    expect([ws.engine.transactions, ws.engine.rules, ws.documents, ws.rulebook].every((x) => x.length === 0)).toBe(true);
  });
});

describe("housing questions follow the user's own circumstances", () => {
  it("are not required from someone with no housing expenses, no shared home and no housing costs this month", () => {
    let ws = withStatement(createWorkspace(onboarding(), M, NOW));
    ws = confirmSourceGate(ws, M, "That is everything.", NOW);
    expect(housingQuestionApplies(ws, M)).toBe(false);
    expect(gateStatus(ws, M).clarifications.unanswered.map((c) => c.id)).not.toContain("mandatory:housing");
  });

  it("name the user's configured housing expenses, and apply as soon as a housing cost appears", () => {
    const configured = createWorkspace(onboarding({ housingExpenses: ["Mortgage", "Water"] }), M, NOW);
    expect(housingQuestionApplies(configured, M)).toBe(true);
    expect(configured.months[M].clarifications.find((c) => c.id === "mandatory:housing")!.question).toMatch(/\(Mortgage, Water\)/);
    let ws = withStatement(createWorkspace(onboarding(), M, NOW));
    ws = decide(ws, { kind: "classify", txnId: viewOf(ws, "PARENTING BOOKS").txn.id, classification: { type: "personal_expense", categoryId: "rent", incomeSourceId: null }, userStatement: "That was my rent." });
    expect(housingQuestionApplies(ws, M)).toBe(true);
    const none = decide(createWorkspace(onboarding({ housingExpenses: ["Rent"] }), M, NOW), { kind: "update_policy", housingExpenses: [], userStatement: "I no longer pay any housing costs." });
    expect(none.housingExpenses).toEqual([]);
    expect(housingQuestionApplies(none, M)).toBe(false);
  });
});

describe("built-in merchant words are generic, whole-word, overridable and never demo data", () => {
  it("match whole words only", () => {
    expect(knownMerchantCategory("PARENTING BOOKS")).toBeNull(); // not "RENT"
    expect(knownMerchantCategory("CURRENT AFFAIRS MAGAZINE")).toBeNull();
    expect(knownMerchantCategory("TRAIL OUTFITTERS")).toBeNull(); // not "RAIL"
    expect(knownMerchantCategory("METROPOLITAN TAILORS")).toBeNull(); // not "METRO"
    expect(knownMerchantCategory("CORNER CAFE SHIBUYA")).toBe("food");
    expect(knownMerchantCategory("NORTH GROCERS")).toBe("household");
    expect(knownMerchantCategory("CITY METRO CARD")).toBe("transport");
  });

  it("keep the fictional demo merchants out of personal workspaces", () => {
    expect(knownMerchantCategory("STREAMFLIX MONTHLY")).toBeNull();
    expect(knownMerchantCategory("STREAMFLIX MONTHLY", { demo: true })).toBe("miscellaneous");
    const ws = withStatement(createWorkspace(onboarding(), M, NOW));
    expect(viewOf(ws, "STREAMFLIX MONTHLY").effectiveType).toBe("pending");
  });

  it("never propose a category the user archived, and yield to the user's correction", () => {
    let ws = withStatement(createWorkspace(onboarding(), M, NOW));
    expect(viewOf(ws, "CORNER CAFE SHIBUYA").classification).toMatchObject({ categoryId: "food", source: "merchant_rule" });
    const cafe = viewOf(ws, "CORNER CAFE SHIBUYA").txn.id;
    ws = decide(ws, { kind: "classify", txnId: cafe, classification: { type: "personal_expense", categoryId: "shopping", incomeSourceId: null }, userStatement: "It was a gift card." });
    expect(viewOf(ws, "CORNER CAFE SHIBUYA").classification.categoryId).toBe("shopping");
    expect(ws.engine.rules).toEqual([]); // a one-time correction never becomes a rule
    ws = applyCategoryOp(ws, { op: "archive", id: "food", userStatement: "I don't use Food." }, NOW);
    ws = decide(ws, { kind: "clear_correction", txnId: cafe, userStatement: "undo" });
    expect(viewOf(ws, "CORNER CAFE SHIBUYA").effectiveType).toBe("pending");
  });
});

describe("categories are editable defaults; custom categories report dynamically", () => {
  it("archives unused default categories, protects only the policy categories, and reports a custom category", () => {
    let ws = withStatement(createWorkspace(onboarding(), M, NOW));
    ws = applyCategoryOp(ws, { op: "archive", id: "transport", userStatement: "No transport costs." }, NOW);
    expect(ws.engine.categories.find((c) => c.id === "transport")!.archived).toBe(true);
    expect(() => applyCategoryOp(ws, { op: "archive", id: "rent", userStatement: "x" }, NOW)).toThrow(SkillError);
    ws = applyCategoryOp(ws, { op: "add", id: "learning", name: "Learning", description: "Books and courses", parentId: null, userStatement: "Add Learning." }, NOW);
    ws = decide(ws, { kind: "classify", txnId: viewOf(ws, "PARENTING BOOKS").txn.id, classification: { type: "personal_expense", categoryId: "learning", incomeSourceId: null }, userStatement: "Books are Learning." });
    const p = buildPreview(ws, M, NOW);
    expect(p.categoryTotals.find((c) => c.categoryId === "learning")).toMatchObject({ name: "Learning", totalMinor: 3000 });
    // Every active top-level category is listed, unused ones at zero; archived ones are not.
    expect(p.categoryTotals.map((c) => c.categoryId).sort()).toEqual(["food", "household", "learning", "miscellaneous", "rent", "shopping"]);
    expect(p.categoryTotals.find((c) => c.categoryId === "rent")!.totalMinor).toBe(0);
  });
});

describe("own accounts are recognised from common masked numbers, only when configured", () => {
  it("treats '...1357' as a transfer to the configured savings account and asks about an unknown masked account", () => {
    const ws = withStatement(createWorkspace(onboarding(), M, NOW));
    expect(viewOf(ws, "Online Transfer to SAV ...1357 ref 99").effectiveType).toBe("internal_transfer");
    expect(viewOf(ws, "TRANSFER TO ACCT ****2468").effectiveType).toBe("pending");
  });
});

describe("profiles are isolated", () => {
  it("a rule added in one workspace does not exist in another", () => {
    const a = decide(createWorkspace(onboarding(), M, NOW), { kind: "add_rule", rule: { text: "Cafes are Food", userStatement: "Cafes are Food", structured: { name: "Cafes", conditions: { descriptionContains: "CAFE" }, action: { type: "personal_expense", categoryId: "food", incomeSourceId: null }, priority: 100, effectiveFrom: M } } });
    const b = createWorkspace(onboarding(), M, NOW);
    expect(a.engine.rules).toHaveLength(1);
    expect(b.engine.rules).toHaveLength(0);
  });
});
