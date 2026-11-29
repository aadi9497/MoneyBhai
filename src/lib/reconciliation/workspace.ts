/**
 * Workspace creation and configuration: onboarding, accounts, income sources,
 * categories (add / rename / redefine / merge / archive / subcategories) and
 * the natural-language rulebook. Pure functions: Workspace in → Workspace out.
 */
import { FOUNDATION_CATEGORIES, SYSTEM_CATEGORY_IDS } from "@/lib/finance/categories";
import { newPersonalProfileState } from "@/lib/finance/state";
import { monthKey } from "@/lib/dates";
import { FinanceError, updateRule, upsertAccount, upsertCategory, upsertIncomeSource } from "@/lib/finance/actions";
import { newId } from "@/lib/finance/ids";
import { isLocked } from "@/lib/finance/reconcile";
import type { Correction, FinancialRule, MonthKey, ProfileState } from "@/lib/finance/types";
import { assertCurrencyCode, parseDecimalAmount } from "@/lib/money";
import { type CategoryOp, type OnboardingInput, type RuleInput, accountInput, incomeSourceInput } from "./schemas";
import { SKILL_NAME, WORKSPACE_SCHEMA_VERSION, type CategoryMeta, type InventoryItem, type MonthSession, type Workspace } from "./types";
import type { z } from "zod";

export class SkillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillError";
  }
}

const iso = (now: Date) => now.toISOString();

/** Decimal string → positive integer minor units. Never uses floating point; rejects excess decimals. */
export function amountToMinor(text: string, currency: string): number {
  const parsed = parseDecimalAmount(text, currency);
  if (!parsed.ok) throw new SkillError(parsed.error);
  if (parsed.amountMinor < 0) throw new SkillError(`"${text}" must be a positive amount; give the direction separately.`);
  return parsed.amountMinor;
}

export const FOUNDATION_DEFINITIONS: Record<string, string> = {
  food: "Restaurants, cafes, prepared meals and restaurant delivery.",
  transport: "Rides, fuel, flights, parking and public transport.",
  shopping: "Clothes, accessories, electronics, gifts and non-household retail.",
  household: "Groceries, household supplies and home essentials.",
  rent: "Housing and applicable utilities.",
  miscellaneous: "Healthcare, subscriptions, entertainment, fitness and other expenditure.",
};

export const MANDATORY_QUESTIONS: readonly { id: import("./types").MandatoryQuestionId; text: string }[] = [
  { id: "additional_sources", text: "Are there any additional financial sources or missing transactions?" },
  { id: "housing", text: "What are the applicable final personal housing expense amounts for this month?" },
  { id: "shared", text: "Are there any shared expenses? Which transactions, participants and exact personal shares or confirmed split methods?" },
  { id: "reimbursements", text: "Are there any reimbursements received or paid?" },
  { id: "manual_items", text: "Are there any additional manual expenses, income, refunds, transfers or investments?" },
  { id: "other", text: "Is there ANY other information that should affect this month's calculations?" },
];

function emptyEngine(input: OnboardingInput): ProfileState {
  const p = input.profile;
  assertCurrencyCode(p.baseCurrency);
  return newPersonalProfileState({
    id: p.id,
    name: p.alias,
    country: p.country,
    baseCurrency: p.baseCurrency,
    timezone: p.timezone,
    sharedHousing: p.sharedHousing,
    cashPolicy: p.cashPolicy,
    // No threshold given → no automatic "was this shared?" prompts; the mandatory shared-expense question still applies.
    sharedExpenseSuggestionMinor: p.sharedExpenseQuestionThreshold ? amountToMinor(p.sharedExpenseQuestionThreshold, p.baseCurrency) : Number.MAX_SAFE_INTEGER,
    incomeSources: [],
  });
}

export function recordDecision(ws: Workspace, entry: { month: MonthKey | null; kind: string; userStatement: string; input: unknown; result: string }, now: Date): Workspace {
  return { ...ws, updatedAt: iso(now), decisions: [...ws.decisions, { id: newId("dec", now), at: iso(now), ...entry }] };
}

export function createWorkspace(input: OnboardingInput, targetMonth: MonthKey, now: Date = new Date()): Workspace {
  let ws: Workspace = {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    skill: SKILL_NAME,
    createdAt: iso(now),
    updatedAt: iso(now),
    engine: emptyEngine(input),
    housingExpenses: [...input.profile.housingExpenses],
    accountMeta: {},
    categoryMeta: Object.fromEntries(FOUNDATION_CATEGORIES.map((c) => [c.id, { description: FOUNDATION_DEFINITIONS[c.id], parentId: null, mergedInto: null }])),
    rulebook: [],
    documents: [],
    months: {},
    decisions: [],
    interpretations: [],
    historicalWorkbooks: [],
  };
  for (const account of input.accounts) ws = addAccount(ws, account, now);
  for (const source of input.incomeSources) ws = addIncomeSource(ws, source);
  for (const op of input.categories) ws = applyCategoryOp(ws, op, now);
  for (const rule of input.rules) ws = addRule(ws, rule, now);
  ws = recordDecision(ws, { month: null, kind: "onboarding", userStatement: input.userStatement, input, result: `Profile ${input.profile.alias}: ${input.accounts.length} accounts, ${input.incomeSources.length} income sources, ${input.rules.length} rules.` }, now);
  return ensureMonth(ws, targetMonth, now);
}

export function addAccount(ws: Workspace, raw: z.input<typeof accountInput>, now: Date = new Date()): Workspace {
  const a = accountInput.parse(raw);
  if (ws.engine.accounts.some((x) => x.id === a.id)) throw new SkillError(`Account id "${a.id}" already exists.`);
  const engine = upsertAccount(ws.engine, { id: a.id, alias: a.alias, kind: a.kind, currency: a.currency, last4: a.last4, requiresStatements: a.requiresStatements, archived: false });
  const months = Object.fromEntries(
    // A new account in an open month means its sources are not complete: the source confirmation must be given again.
    // An open historical month keeps its source confirmation, but the new account is listed so the user confirms
    // (once, explicitly) that their workbook already covers it — it is never silently assumed.
    Object.entries(ws.months).map(([m, s]) => [m, isLocked(engine, m) ? s : s.kind === "historical_workbook" ? { ...s, inventory: { ...s.inventory, [a.id]: historicalInventoryFor(a.requiresStatements, a.id) } } : { ...s, sourceGate: null, inventory: { ...s.inventory, [a.id]: inventoryFor(a.requiresStatements, a.id) } }]),
  );
  return { ...ws, updatedAt: iso(now), engine, months, accountMeta: { ...ws.accountMeta, [a.id]: { institution: a.institution, documentTypes: a.documentTypes, note: a.note } } };
}

export function addIncomeSource(ws: Workspace, raw: z.input<typeof incomeSourceInput>): Workspace {
  const s = incomeSourceInput.parse(raw);
  if (ws.engine.profile.incomeSources.some((x) => x.id === s.id)) throw new SkillError(`Income source "${s.id}" already exists.`);
  return { ...ws, engine: upsertIncomeSource(ws.engine, { id: s.id, name: s.name, kind: s.kind, keywords: s.keywords }) };
}

const inventoryFor = (requiresStatements: boolean, accountId: string): InventoryItem => ({
  accountId,
  status: requiresStatements ? "expected" : "not_required",
  documentIds: [],
  coverageStart: null,
  coverageEnd: null,
  note: requiresStatements ? null : "Movements are captured from the paying account; no separate statement required (onboarding).",
  userStatement: null,
});

/** An account added after a historical month was imported: the user confirms whether the workbook covers it. */
const historicalInventoryFor = (requiresStatements: boolean, accountId: string): InventoryItem =>
  requiresStatements
    ? { ...inventoryFor(true, accountId), note: "Added after this month was imported from your historical workbook. Confirm the workbook already covers it, or mark no activity." }
    : inventoryFor(false, accountId);

/**
 * Repairs workspaces saved by earlier versions (idempotent; nothing is removed or changed otherwise):
 * an account added after a historical import was missing from that open month's inventory, which blocked
 * the month with no way to resolve it. Approved months are never touched.
 */
export function repairWorkspace(ws: Workspace): Workspace {
  let changed = false;
  const months = Object.fromEntries(
    Object.entries(ws.months).map(([m, s]) => {
      if (s.kind !== "historical_workbook" || isLocked(ws.engine, m)) return [m, s];
      const missing = ws.engine.accounts.filter((a) => !a.archived && !s.inventory[a.id]);
      if (!missing.length) return [m, s];
      changed = true;
      // Accounts the import already covered (engine coverage recorded) are complete; later accounts need the user's confirmation.
      const added = Object.fromEntries(missing.map((a) => [a.id, ws.engine.resolutions.coverage[`${m}|${a.id}`] === "historical_workbook" ? { ...inventoryFor(a.requiresStatements, a.id), status: "complete" as const, note: "Covered by your historical workbook." } : historicalInventoryFor(a.requiresStatements, a.id)]));
      return [m, { ...s, inventory: { ...s.inventory, ...added } }];
    }),
  );
  return changed ? { ...ws, months } : ws;
}

/** The housing question in the user's own terms: each configured housing expense is named; nothing is assumed. */
export function housingQuestionText(ws: Pick<Workspace, "housingExpenses">): string {
  const items = ws.housingExpenses ?? [];
  return items.length
    ? `What is your final personal amount this month for each of your housing expenses (${items.join(", ")}), and the month's total? Give each amount exactly; nothing is carried over from earlier months.`
    : "What are the applicable final personal housing expense amounts for this month?";
}

/** Open a month session (idempotent). The inventory starts with every active account. */
export function ensureMonth(ws: Workspace, month: MonthKey, now: Date = new Date()): Workspace {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new SkillError(`"${month}" is not a YYYY-MM month.`);
  if (ws.months[month]) return ws;
  const session: MonthSession = {
    month,
    startedAt: iso(now),
    inventory: Object.fromEntries(ws.engine.accounts.filter((a) => !a.archived).map((a) => [a.id, inventoryFor(a.requiresStatements, a.id)])),
    sourceGate: null,
    clarifications: MANDATORY_QUESTIONS.map((q) => ({ id: `mandatory:${q.id}`, kind: "mandatory" as const, question: q.id === "housing" ? housingQuestionText(ws) : q.text, txnIds: [], answer: null, answeredAt: null })),
    previews: [],
    approvals: [],
    reopenings: [],
  };
  return { ...ws, updatedAt: iso(now), months: { ...ws.months, [month]: session } };
}

export function session(ws: Workspace, month: MonthKey): MonthSession {
  const s = ws.months[month];
  if (!s) throw new SkillError(`No session for ${month}. Start it with: month --month ${month}`);
  return s;
}

export function withSession(ws: Workspace, month: MonthKey, patch: (s: MonthSession) => MonthSession, now: Date): Workspace {
  return { ...ws, updatedAt: iso(now), months: { ...ws.months, [month]: patch(session(ws, month)) } };
}

// ---------------------------------------------------------------------------
// Classifications (shared validation for rules, decisions and suggestions)
// ---------------------------------------------------------------------------

const NEEDS_CATEGORY = new Set(["personal_expense", "merchant_refund", "shared_expense"]);

export function validateClassification(state: ProfileState, c: Correction): void {
  if (NEEDS_CATEGORY.has(c.type) && !c.categoryId) throw new SkillError(`${c.type} needs a categoryId.`);
  if (c.categoryId) {
    const cat = state.categories.find((x) => x.id === c.categoryId);
    if (!cat) throw new SkillError(`Unknown category "${c.categoryId}".`);
    if (cat.archived) throw new SkillError(`Category "${cat.name}" is archived.`);
  }
  if (c.type === "income" && !c.incomeSourceId) throw new SkillError("Income needs an incomeSourceId (add the income source first).");
  if (c.incomeSourceId && !state.profile.incomeSources.some((s) => s.id === c.incomeSourceId)) throw new SkillError(`Unknown income source "${c.incomeSourceId}".`);
}

// ---------------------------------------------------------------------------
// Rulebook
// ---------------------------------------------------------------------------

export function addRule(ws: Workspace, rule: RuleInput, now: Date = new Date()): Workspace {
  let engine = ws.engine;
  let engineRuleId: string | null = null;
  if (rule.structured) {
    const action: Correction = { ...rule.structured.action, note: null };
    validateClassification(engine, action);
    const r: FinancialRule = {
      id: newId("rule", now),
      name: rule.structured.name,
      conditions: rule.structured.conditions,
      action,
      priority: rule.structured.priority,
      version: 1,
      effectiveFrom: rule.structured.effectiveFrom,
      active: true,
      reason: `User rule: “${rule.text}”`,
      createdAt: iso(now),
      updatedAt: iso(now),
      ...(rule.structured.tier === "learned" ? { tier: "learned" as const } : {}),
    };
    engine = { ...engine, rules: [...engine.rules, r] };
    engineRuleId = r.id;
  }
  const entry = {
    id: newId("nlr", now),
    text: rule.text,
    userStatement: rule.userStatement,
    engineRuleId,
    enforcement: engineRuleId ? ("deterministic" as const) : ("interpreter_guidance" as const),
    status: "active" as const,
    version: 1,
    createdAt: iso(now),
    updatedAt: iso(now),
  };
  return recordDecision({ ...ws, engine, rulebook: [...ws.rulebook, entry] }, { month: null, kind: "add_rule", userStatement: rule.userStatement, input: rule, result: `${entry.id} (${entry.enforcement})` }, now);
}

export function archiveRule(ws: Workspace, ruleId: string, userStatement: string, now: Date = new Date()): Workspace {
  const rule = ws.rulebook.find((r) => r.id === ruleId || r.engineRuleId === ruleId);
  if (!rule) throw new SkillError(`Rule "${ruleId}" not found.`);
  let engine = ws.engine;
  if (rule.engineRuleId) engine = updateRule(engine, rule.engineRuleId, { active: false }, now);
  const rulebook = ws.rulebook.map((r) => (r.id === rule.id ? { ...r, status: "archived" as const, version: r.version + 1, updatedAt: iso(now) } : r));
  return recordDecision({ ...ws, engine, rulebook }, { month: null, kind: "archive_rule", userStatement, input: { ruleId }, result: `${rule.id} archived; approved months keep their snapshots.` }, now);
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

function openMonth(state: ProfileState, date: string) {
  return !isLocked(state, monthKey(date));
}

/** Remap open (unapproved) references from one category to another. Approved snapshots never change. */
function remapCategory(state: ProfileState, from: string, to: string): ProfileState {
  const remap = <T extends { categoryId: string | null }>(c: T): T => (c.categoryId === from ? { ...c, categoryId: to } : c);
  const txnMonth = new Map(state.transactions.map((t) => [t.id, t.txnDate]));
  const isOpenTxn = (id: string) => openMonth(state, txnMonth.get(id) ?? "0000-01-01");
  return {
    ...state,
    corrections: Object.fromEntries(Object.entries(state.corrections).map(([id, c]) => [id, isOpenTxn(id) ? remap(c) : c])),
    suggestions: Object.fromEntries(Object.entries(state.suggestions ?? {}).map(([id, c]) => [id, isOpenTxn(id) ? remap(c) : c])),
    monthlyAdjustments: state.monthlyAdjustments.map((a) => (isLocked(state, a.month) ? a : { ...a, correction: remap(a.correction) })),
    rules: state.rules.map((r) => (r.action.categoryId === from ? { ...r, action: { ...r.action, categoryId: to }, version: r.version + 1 } : r)),
    sharedExpenses: state.sharedExpenses.map((s) => (openMonth(state, s.date) && s.categoryId === from ? { ...s, categoryId: to } : s)),
  };
}

function openReferences(state: ProfileState, id: string): number {
  const txnDate = new Map(state.transactions.map((t) => [t.id, t.txnDate]));
  const open = (txnId: string) => openMonth(state, txnDate.get(txnId) ?? "0000-01-01");
  return (
    Object.entries(state.corrections).filter(([t, c]) => c.categoryId === id && open(t)).length +
    Object.entries(state.suggestions ?? {}).filter(([t, c]) => c.categoryId === id && open(t)).length +
    state.rules.filter((r) => r.active && r.action.categoryId === id).length +
    state.sharedExpenses.filter((s) => s.categoryId === id && openMonth(state, s.date)).length
  );
}

export function applyCategoryOp(ws: Workspace, op: CategoryOp, now: Date = new Date()): Workspace {
  const cats = ws.engine.categories;
  const find = (id: string) => {
    const c = cats.find((x) => x.id === id);
    if (!c) throw new SkillError(`Unknown category "${id}".`);
    return c;
  };
  let engine = ws.engine;
  let meta: Record<string, CategoryMeta> = ws.categoryMeta;
  let result = "";
  try {
    switch (op.op) {
      case "add": {
        if (cats.some((c) => c.id === op.id)) throw new SkillError(`Category id "${op.id}" already exists.`);
        if (op.parentId) {
          const parent = find(op.parentId);
          if (parent.archived) throw new SkillError("The parent category is archived.");
          if (meta[parent.id]?.parentId) throw new SkillError("Subcategories can only be one level deep.");
        }
        engine = upsertCategory(engine, { id: op.id, name: op.name, foundation: false, archived: false });
        meta = { ...meta, [op.id]: { description: op.description, parentId: op.parentId, mergedInto: null } };
        result = `Added ${op.parentId ? "subcategory" : "category"} ${op.name}`;
        break;
      }
      case "rename": {
        const c = find(op.id);
        engine = upsertCategory(engine, { ...c, name: op.name });
        result = `Renamed ${c.name} → ${op.name} (approved months keep the category id; reports show the new name)`;
        break;
      }
      case "redefine": {
        find(op.id);
        meta = { ...meta, [op.id]: { ...(meta[op.id] ?? { parentId: null, mergedInto: null }), description: op.description } };
        result = `Redefined ${op.id}: ${op.description}`;
        break;
      }
      case "merge": {
        const from = find(op.id);
        const to = find(op.into);
        if (from.id === to.id) throw new SkillError("Choose two different categories.");
        if (SYSTEM_CATEGORY_IDS.has(from.id)) throw new SkillError(`${from.name} is used by the accounting policies (housing or fallback category): it can be renamed, redefined or given subcategories, not merged away.`);
        if (to.archived) throw new SkillError(`${to.name} is archived.`);
        engine = remapCategory(engine, from.id, to.id);
        engine = { ...engine, categories: engine.categories.map((c) => (c.id === from.id ? { ...c, archived: true } : c)) };
        meta = Object.fromEntries(
          Object.entries({ ...meta, [from.id]: { ...(meta[from.id] ?? { description: "", parentId: null }), mergedInto: to.id } }).map(([id, m]) => [id, m.parentId === from.id ? { ...m, parentId: to.id } : m]),
        );
        result = `Merged ${from.name} into ${to.name} for open months and future months; approved months are unchanged and reported under ${to.name}.`;
        break;
      }
      case "archive": {
        const c = find(op.id);
        if (SYSTEM_CATEGORY_IDS.has(c.id)) throw new SkillError(`${c.name} is used by the accounting policies (housing or fallback category): it can be renamed, redefined or given subcategories, not archived.`);
        const refs = openReferences(engine, c.id);
        if (refs > 0) throw new SkillError(`${c.name} is still used by ${refs} open item(s) or active rule(s). Merge it or recategorise them first.`);
        if (Object.values(meta).some((m) => m.parentId === c.id && !m.mergedInto)) throw new SkillError(`${c.name} has subcategories. Archive or merge them first.`);
        engine = upsertCategory(engine, { ...c, archived: true });
        result = `Archived ${c.name}; approved months keep it.`;
        break;
      }
    }
  } catch (error) {
    if (error instanceof FinanceError) throw new SkillError(error.message);
    throw error;
  }
  return recordDecision({ ...ws, engine, categoryMeta: meta }, { month: null, kind: `category_${op.op}`, userStatement: op.userStatement, input: op, result }, now);
}

/** Top-level category a (sub)category reports under, following merges. */
export function reportingCategory(ws: Pick<Workspace, "categoryMeta">, id: string): string {
  let current = id;
  for (let i = 0; i < 10; i++) {
    const m = ws.categoryMeta[current];
    if (m?.mergedInto) current = m.mergedInto;
    else if (m?.parentId) current = m.parentId;
    else break;
  }
  return current;
}
