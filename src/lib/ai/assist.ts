/**
 * Workspace-level AI assistance for the verified reconciliation workflow.
 * Builds each operation's minimal, profile-specific input from the user's own
 * workspace (never another profile's), supplies a labelled deterministic
 * fallback, and applies results ONLY through the existing gated engine
 * functions (suggestions stay provisional; questions must be answered; rules
 * need the user's confirmation). Nothing here can approve a month.
 */
import { suggestMapping } from "@/lib/finance/csv";
import { buildTxnViews } from "@/lib/finance/reconcile";
import type { TextPage } from "@/lib/files/pdf";
import { money, toDecimalString } from "@/lib/money";
import {
  applySuggestions,
  buildOfficialModel,
  gateStatus,
  generatedQuestions,
  housingQuestionApplies,
  recordClarifications,
  validateInterpretedRows,
  type Workspace,
} from "@/lib/reconciliation";
import type { interpretedDocument } from "@/lib/reconciliation/schemas";
import { unredactInterpretation, type ClassifyResult, type RuleProposal, type TabularResult } from "./operations";
import type { DataOrigin } from "./privacy";
import type { AiRunner as AiRuntime } from "./runtime";
import type { AiOperation, AiOutcome } from "./types";
import type { z } from "zod";

const dec = (minor: number, currency: string) => toDecimalString(money(minor, currency));
const categoriesOf = (ws: Workspace) => ws.engine.categories.filter((c) => !c.archived).map((c) => ({ id: c.id, name: c.name, definition: ws.categoryMeta[c.id]?.description ?? "" }));
const profileId = (ws: Workspace) => ws.engine.profile.id;

// ---------------------------------------------------------------------------
// Workflow: the verified skill gates, as an executable state machine
// ---------------------------------------------------------------------------

export type WorkflowStep = "source_collection" | "clarification" | "preview" | "approval" | "approved";

/** AI may assist only where the workflow allows; approval is never an AI operation. */
export const AI_ALLOWED: Readonly<Record<WorkflowStep, readonly AiOperation[]>> = {
  source_collection: ["interpret_tabular", "interpret_text", "identify_account", "interpret_rule"],
  clarification: ["classify", "questions", "interpret_rule"],
  preview: ["classify", "interpret_rule"],
  approval: [],
  approved: ["insights"],
};

export function workflowState(ws: Workspace, month: string): { step: WorkflowStep; blockers: string[]; aiAllowed: readonly AiOperation[] } {
  const s = ws.months[month];
  if (!s) return { step: "source_collection", blockers: [`No session for ${month}.`], aiAllowed: AI_ALLOWED.source_collection };
  if (ws.engine.closures[month]?.state === "approved") return { step: "approved", blockers: [], aiAllowed: AI_ALLOWED.approved };
  const g = gateStatus(ws, month);
  if (!g.sources.ok) return { step: "source_collection", blockers: g.sources.problems, aiAllowed: AI_ALLOWED.source_collection };
  if (!g.clarifications.ok) return { step: "clarification", blockers: [...g.clarifications.unanswered.map((q) => q.question), ...g.clarifications.generated.map((q) => q.question)], aiAllowed: AI_ALLOWED.clarification };
  const shown = s.previews.at(-1);
  return shown?.readyForApproval ? { step: "approval", blockers: ["Waiting for the user's explicit approval of the shown preview."], aiAllowed: AI_ALLOWED.approval } : { step: "preview", blockers: ["Generate and show the complete preview."], aiAllowed: AI_ALLOWED.preview };
}

function gate<T>(ws: Workspace, month: string, operation: AiOperation): AiOutcome<T> | null {
  const w = workflowState(ws, month);
  if (w.aiAllowed.includes(operation)) return null;
  return { operation, status: "error", liveAi: false, provider: "none", model: null, data: null, fallback: null, provisional: true, error: { code: "bad_request", message: `“${operation}” is not available at the ${w.step.replace("_", " ")} step.` }, notes: [] };
}

// ---------------------------------------------------------------------------
// 1. Documents
// ---------------------------------------------------------------------------

export async function aiMapTabular(rt: AiRuntime, ws: Workspace, doc: { fileName: string; rows: string[][]; accountId: string }, origin: DataOrigin): Promise<AiOutcome<TabularResult>> {
  const account = ws.engine.accounts.find((a) => a.id === doc.accountId);
  const s = suggestMapping(doc.rows, { country: ws.engine.profile.country, accountKind: account?.kind });
  const headerRow = s.mapping.headerRow;
  return rt.run<TabularResult>({
    operation: "interpret_tabular",
    profileId: profileId(ws),
    origin,
    input: { fileName: doc.fileName, headers: s.headers, sampleRows: doc.rows.slice(headerRow + 1, headerRow + 9), deterministic: { roles: s.roles.map((r, i) => `${i}:${r}`), warnings: s.warnings } },
    fallback: { label: "Deterministic column analysis (no AI)", data: { mapping: s.mapping, warnings: s.warnings, needs: s.needs } },
  });
}

/** Interpret a text/PDF document; the reply is accepted only if every cited line validates against the ORIGINAL text. */
export async function aiInterpretText(rt: AiRuntime, ws: Workspace, doc: { fileName: string; pages: TextPage[]; accountId: string }, origin: DataOrigin): Promise<AiOutcome<z.infer<typeof interpretedDocument>>> {
  const account = ws.engine.accounts.find((a) => a.id === doc.accountId);
  if (!account) throw new Error(`Unknown account ${doc.accountId}`);
  const out = await rt.run<z.infer<typeof interpretedDocument>>({
    operation: "interpret_text",
    profileId: profileId(ws),
    origin,
    input: { fileName: doc.fileName, accountCurrency: account.currency, pages: doc.pages },
    fallback: { label: "Manual entry (no AI): type the rows or provide a CSV/XLSX export", data: null },
  });
  if (!out.data) return out;
  const restored = unredactInterpretation(out.data, doc.pages);
  const check = validateInterpretedRows(doc.pages, restored, account.currency);
  if (check.errors.length) {
    return { ...out, status: "error", liveAi: false, data: null, error: { code: "invalid_response", message: `The model's reading does not match the document: ${check.errors.slice(0, 5).join("; ")}` }, notes: [...out.notes, "Nothing was imported; numbers are never adjusted to fit."] };
  }
  return { ...out, data: restored };
}

export async function aiIdentifyAccount(rt: AiRuntime, ws: Workspace, doc: { fileName: string; lines: string[] }, origin: DataOrigin) {
  const text = doc.lines.join(" ").toUpperCase();
  const byLast4 = ws.engine.accounts.filter((a) => a.last4 && text.includes(a.last4));
  return rt.run({
    operation: "identify_account",
    profileId: profileId(ws),
    origin,
    input: { fileName: doc.fileName, excerpt: doc.lines.slice(0, 25), accounts: ws.engine.accounts.filter((a) => !a.archived).map((a) => ({ id: a.id, alias: a.alias, kind: a.kind, currency: a.currency, last4: a.last4 })) },
    fallback: { label: "Deterministic match by last four digits (no AI)", data: { accountId: byLast4.length === 1 ? byLast4[0].id : null, candidates: byLast4.map((a) => a.id) } },
  });
}

// ---------------------------------------------------------------------------
// 3. Natural-language rules (a proposal the user confirms)
// ---------------------------------------------------------------------------

export async function aiProposeRule(rt: AiRuntime, ws: Workspace, text: string, month: string, origin: DataOrigin): Promise<AiOutcome<RuleProposal>> {
  return rt.run<RuleProposal>({
    operation: "interpret_rule",
    profileId: profileId(ws),
    origin,
    input: { text, month, categories: categoriesOf(ws), accounts: ws.engine.accounts.map((a) => ({ id: a.id, alias: a.alias, kind: a.kind })), incomeSources: ws.engine.profile.incomeSources.map((s) => ({ id: s.id, name: s.name })) },
    fallback: { label: "Stored as guidance in your words (no AI)", data: { decision: { kind: "add_rule", rule: { text, userStatement: text, structured: null } }, enforcement: "interpreter_guidance" } },
  });
}

// ---------------------------------------------------------------------------
// 4. Classification (only what the deterministic layers left open)
// ---------------------------------------------------------------------------

export async function aiClassifyMonth(rt: AiRuntime, ws: Workspace, month: string, origin: DataOrigin): Promise<AiOutcome<ClassifyResult>> {
  const gated = gate<ClassifyResult>(ws, month, "classify");
  if (gated) return gated;
  const cur = ws.engine.profile.baseCurrency;
  const open = buildTxnViews(ws.engine).filter((v) => v.month === month && !v.locked && v.effectiveType === "pending");
  if (!open.length) return { operation: "classify", status: "fallback", liveAi: false, provider: rt.provider.name, model: rt.provider.model, data: null, fallback: { label: "Nothing to classify: every transaction is already decided by you, your rules or deterministic policies (no AI call made)", data: null }, error: null, provisional: true, notes: [] };
  const kind = (id: string) => ws.engine.accounts.find((a) => a.id === id)?.kind ?? "bank";
  return rt.run<ClassifyResult>({
    operation: "classify",
    profileId: profileId(ws),
    origin,
    input: {
      baseCurrency: cur,
      categories: categoriesOf(ws),
      incomeSources: ws.engine.profile.incomeSources.map((s) => ({ id: s.id, name: s.name })),
      rules: ws.rulebook.filter((r) => r.status === "active").map((r) => r.text),
      transactions: open.slice(0, 60).map((v) => ({ txnId: v.txn.id, date: v.txn.txnDate, description: v.txn.description, direction: v.txn.amountMinor < 0 ? "money_out" : "money_in", amount: dec(Math.abs(v.txn.amountMinor), v.txn.currency), currency: v.txn.currency, accountKind: kind(v.txn.accountId), bankCategory: v.txn.bankCategory ?? null, bankType: v.txn.bankType ?? null, why: v.classification.reason })),
    },
    fallback: { label: "No AI: these transactions stay open as questions for you", data: null },
  });
}

/** Store live/cached AI suggestions as provisional interpretations (lowest precedence; the user approves them in the preview). */
export function applyAiClassification(ws: Workspace, outcome: AiOutcome<ClassifyResult>, now: Date = new Date()): Workspace {
  if (!outcome.data || (outcome.status !== "live" && outcome.status !== "cached") || !outcome.data.suggestions.length) return ws;
  return applySuggestions(ws, { by: `runtime-ai:${outcome.provider}:${outcome.model ?? "unknown"}`, suggestions: outcome.data.suggestions }, now).ws;
}

// ---------------------------------------------------------------------------
// 5. Dynamic clarification questions
// ---------------------------------------------------------------------------

export async function aiQuestions(rt: AiRuntime, ws: Workspace, month: string, origin: DataOrigin) {
  const gated = gate<{ questions: { id: string; question: string; txnIds: string[] }[] }>(ws, month, "questions");
  if (gated) return gated;
  const views = buildTxnViews(ws.engine).filter((v) => v.month === month);
  const deterministic = generatedQuestions(ws, month);
  const p = ws.engine.profile;
  const facts = [
    `Base currency ${p.baseCurrency}; country ${p.country}.`,
    housingQuestionApplies(ws, month) ? `Housing expenses: ${(ws.housingExpenses ?? []).join(", ") || "home shared or a housing cost this month"}.` : "No housing expenses: never ask about rent or utilities.",
    `Cash policy: ${p.cashPolicy === "withdrawal_expense" ? "withdrawals are spending" : "cash wallet"}.`,
    `Income sources: ${p.incomeSources.map((s) => s.name).join(", ") || "none configured"}.`,
  ];
  return rt.run<{ questions: { id: string; question: string; txnIds: string[] }[] }>({
    operation: "questions",
    profileId: profileId(ws),
    origin,
    input: {
      month,
      profileFacts: facts,
      openItems: deterministic.map((q) => ({ id: q.id, txnIds: q.txnIds, question: q.question })),
      transactions: views.slice(0, 120).map((v) => ({ txnId: v.txn.id, date: v.txn.txnDate, description: v.txn.description, direction: v.txn.amountMinor < 0 ? "money_out" : "money_in", amount: dec(Math.abs(v.txn.amountMinor), v.txn.currency), classification: `${v.effectiveType}${v.classification.categoryId ? ` / ${v.classification.categoryId}` : ""}` })),
    },
    fallback: { label: "Deterministic questions from the engine (no AI)", data: { questions: deterministic.map((q) => ({ id: q.id, question: q.question, txnIds: q.txnIds })) } },
  });
}

/** Add AI questions as interpreter questions: they must be answered by the user before approval. */
export function applyAiQuestions(ws: Workspace, month: string, outcome: Awaited<ReturnType<typeof aiQuestions>>, now: Date = new Date()): Workspace {
  if (!outcome.data || (outcome.status !== "live" && outcome.status !== "cached")) return ws;
  const existing = new Set(ws.months[month]?.clarifications.map((c) => c.id) ?? []);
  const add = outcome.data.questions.filter((q) => !existing.has(`interpreter:ai-${q.id}`)).map((q) => ({ id: `ai-${q.id}`.slice(0, 48), question: q.question, txnIds: q.txnIds }));
  return add.length ? recordClarifications(ws, month, { answers: [], add }, now) : ws;
}

// ---------------------------------------------------------------------------
// 6. Insights from approved figures only
// ---------------------------------------------------------------------------

export async function aiInsights(rt: AiRuntime, ws: Workspace, origin: DataOrigin) {
  const model = buildOfficialModel(ws);
  const cur = model.currency;
  const figures: Record<string, string> = {};
  for (const m of model.months) {
    const t = m.totals;
    figures[`${m.month}.income`] = dec(t.incomeMinor, cur);
    figures[`${m.month}.expenditure`] = dec(t.expensesMinor, cur);
    figures[`${m.month}.netSavings`] = dec(t.netSavingsMinor, cur);
    if (t.savingsRatePercent !== null) figures[`${m.month}.savingsRatePercent`] = t.savingsRatePercent.toFixed(2);
    figures[`${m.month}.investments`] = dec(t.investmentsMinor, cur);
    for (const c of m.categoryTotals) figures[`${m.month}.category.${c.name}`] = dec(c.totalMinor, cur);
  }
  const top = model.months.at(-1)?.categoryTotals.filter((c) => c.totalMinor > 0).sort((a, b) => b.totalMinor - a.totalMinor)[0];
  const last = model.months.at(-1);
  const deterministic = last
    ? [
        { title: "Savings", text: `In ${last.month} you saved ${figures[`${last.month}.netSavings`]} ${cur}${last.totals.savingsRatePercent !== null ? ` (${last.totals.savingsRatePercent.toFixed(2)}% of income)` : ""}.` },
        ...(top ? [{ title: "Largest category", text: `${top.name} was your largest category in ${last.month}: ${dec(top.totalMinor, cur)} ${cur}.` }] : []),
      ]
    : [];
  if (!model.months.length) return { operation: "insights" as const, status: "fallback" as const, liveAi: false, provider: rt.provider.name, model: rt.provider.model, data: null, fallback: { label: "No approved months yet — insights use approved figures only", data: [] }, error: null, provisional: true as const, notes: [] };
  return rt.run<{ insights: { title: string; text: string; figuresUsed: string[] }[] }>({ operation: "insights", profileId: profileId(ws), origin, input: { currency: cur, figures }, fallback: { label: "Deterministic summary of approved figures (no AI)", data: deterministic } });
}
