/**
 * Workspace-level AI assistance for the verified reconciliation workflow.
 * Builds each operation's minimal, profile-specific input from the user's own
 * workspace (never another profile's), supplies a labelled deterministic
 * fallback, and applies results ONLY through the existing gated engine
 * functions (suggestions stay provisional; questions must be answered; rules
 * need the user's confirmation). Nothing here can approve a month.
 */
import { suggestMapping } from "@/lib/finance/csv";
import { buildStatementContext, type StatementContext, type StatementSchemaProposal } from "@/lib/finance/schema-proposal";
import { APPROVED_FIXTURE_SHA256 } from "./approved-fixtures.generated";
import { buildTxnViews, isLocked } from "@/lib/finance/reconcile";
import type { TextPage } from "@/lib/files/pdf";
import { money, toDecimalString } from "@/lib/money";
import {
  applySuggestions,
  buildPreview,
  gateStatus,
  generatedQuestions,
  housingQuestionApplies,
  recordClarifications,
  validateInterpretedRows,
  type Workspace,
} from "@/lib/reconciliation";
import type { interpretedDocument } from "@/lib/reconciliation/schemas";
import { insightsContextFromModel, periodYears, validateInsights } from "@/lib/app/insights-context";
import { overviewModel, type OverviewFilter } from "@/lib/app/overview";
import { unredactInterpretation, type ClassifyResult, type InsightsResult, type RuleProposal, type TabularResult } from "./operations";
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
  source_collection: ["interpret_tabular", "interpret_text", "identify_account", "interpret_rule", "identify_statement_schema"],
  clarification: ["classify", "questions", "interpret_rule", "classify_transactions"],
  preview: ["classify", "interpret_rule", "classify_transactions"],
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
  // A shown preview puts the month at the approval step only while it still describes the records:
  // one shown before the latest reopening (a revision), or before any later change, no longer does.
  const shown = s.previews.at(-1);
  const reopenedAt = s.reopenings.at(-1)?.at ?? "";
  const current = shown?.readyForApproval && shown.generatedAt > reopenedAt && shown.hash === buildPreview(ws, month).hash;
  return current ? { step: "approval", blockers: ["Waiting for the user's explicit approval of the shown preview."], aiAllowed: AI_ALLOWED.approval } : { step: "preview", blockers: ["Generate and show the complete preview."], aiAllowed: AI_ALLOWED.preview };
}

const OPERATION_NAMES: Record<AiOperation, string> = { classify: "AI classification", questions: "AI questioning", insights: "AI insight writing", interpret_rule: "AI rule interpretation", interpret_tabular: "AI column mapping", interpret_text: "AI document reading", identify_account: "AI account identification", identify_statement_schema: "AI statement structure analysis", classify_transactions: "AI transaction classification" };

/**
 * Whether an AI operation is available for this month now and, if not, the specific missing
 * prerequisite in plain words (shown locally; it is never sent anywhere). The gates are not relaxed.
 */
export function aiAvailability(ws: Workspace, month: string, operation: AiOperation): { allowed: boolean; step: WorkflowStep; reason: string | null } {
  const w = workflowState(ws, month);
  if (w.aiAllowed.includes(operation)) return { allowed: true, step: w.step, reason: null };
  const what = OPERATION_NAMES[operation];
  const reason =
    w.step === "approved"
      ? `${what} is not offered for an approved month. Its records are official; to change them, start a revision in the Preview & approve step.`
      : w.step === "source_collection"
        ? `${what} is available once your sources are confirmed. Finish the Sources step first${w.blockers[0] ? ` — still open: ${w.blockers[0]}` : ""}.`
        : w.step === "approval"
          ? `${what} is not offered while a preview is waiting for your approval. Change a record or start a revision to reopen the month.`
          : operation === "questions"
            ? `${what} is offered only while month-end or transaction questions are still open; every question for this month is answered.`
            : `${what} is not available at the ${w.step.replace("_", " ")} step.`;
  return { allowed: false, step: w.step, reason };
}

function gate<T>(ws: Workspace, month: string, operation: AiOperation): AiOutcome<T> | null {
  const a = aiAvailability(ws, month, operation);
  if (a.allowed) return null;
  return { operation, status: "error", liveAi: false, provider: "none", model: null, data: null, fallback: null, provisional: true, error: { code: "workflow_gate", message: a.reason ?? `Not available at the ${a.step.replace("_", " ")} step.` }, notes: [] };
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

/**
 * The minimal, sanitised structural context of the ACTUAL uploaded file (Phase 1B.1): its preamble, header,
 * first and last rows, the account's kind and currency, and MoneyBhai's own analysis as hints. Built in the
 * browser; the file itself never leaves the device.
 */
export function statementContextFor(ws: Workspace, doc: { rows: string[][]; accountId: string; summaryRowIndices?: ReadonlySet<number> }): StatementContext {
  const account = ws.engine.accounts.find((a) => a.id === doc.accountId);
  if (!account) throw new Error(`Unknown account ${doc.accountId}`);
  return buildStatementContext(doc.rows, { kind: account.kind, currency: account.currency }, doc.summaryRowIndices);
}

/**
 * Live AI statement structure analysis of the uploaded file. Only an approved synthetic fixture qualifies in
 * this phase: the request carries the file's fingerprint and its structural context, and the server verifies
 * every row against its allowlist before any model call. Nothing is substituted; the result is a proposal.
 */
export async function aiIdentifyStatementSchema(rt: AiRuntime, ws: Workspace, doc: { rows: string[][]; accountId: string; sha256: string; summaryRowIndices?: ReadonlySet<number> }): Promise<AiOutcome<StatementSchemaProposal>> {
  // Refused here, before anything is sent: only an approved synthetic test statement (by the fingerprint of the actual upload).
  if (!APPROVED_FIXTURE_SHA256.has(doc.sha256)) {
    return { operation: "identify_statement_schema", status: "error", liveAi: false, provider: "none", model: null, data: null, fallback: { label: "MoneyBhai's local column detection (no AI)", data: null }, provisional: true, error: { code: "policy_denied", message: "This file is not one of MoneyBhai's approved synthetic test statements; nothing was sent." }, notes: [] };
  }
  return rt.run<StatementSchemaProposal>({
    operation: "identify_statement_schema",
    profileId: profileId(ws),
    origin: { kind: "approved_fixture", sha256: doc.sha256 },
    input: statementContextFor(ws, doc),
    fallback: { label: "MoneyBhai's local column detection (no AI)", data: null },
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
  // Only suggestions for transactions in this workspace's open months (the synthetic demo is classified on the server's copy).
  const open = new Set(ws.engine.transactions.filter((t) => !isLocked(ws.engine, t.txnDate.slice(0, 7))).map((t) => t.id));
  const suggestions = outcome.data.suggestions.filter((x) => open.has(x.txnId));
  if (!suggestions.length) return ws;
  return applySuggestions(ws, { by: `runtime-ai:${outcome.provider}:${outcome.model ?? "unknown"}`, suggestions }, now).ws;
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

export type InsightsData = InsightsResult & { contextHash: string };

/**
 * AI insights grounded in the approved overview model for these filters — the same model the Overview KPIs,
 * charts, deterministic insights and PDF use. The model returns structured insights (type, metric ids,
 * words); MoneyBhai supplies every figure. Each insight is re-validated here against THIS context, and a reply
 * produced for a different context (hash mismatch) is never used.
 * For the synthetic demo via the browser, `demoContext` lets the server rebuild the same approved context.
 */
export async function aiInsights(rt: AiRuntime, ws: Workspace, origin: DataOrigin, filter: OverviewFilter = { period: "lifetime" }, demoContext?: unknown): Promise<AiOutcome<InsightsData>> {
  const model = overviewModel(ws, filter);
  const ctx = insightsContextFromModel(model, filter);
  if (!ctx.approvedMonths) return { operation: "insights", status: "fallback", liveAi: false, provider: rt.provider.name, model: rt.provider.model, data: null, fallback: { label: "No approved months in this view — insights use approved figures only", data: [] }, error: null, provisional: true, notes: [] };
  const input = { currency: ctx.currency, period: ctx.period, metrics: ctx.metrics.map(({ key, label, family, kind, value, minor, subject }) => ({ key, label, family, kind, value, minor, ...(subject ? { subject } : {}) })) };
  const out = await rt.run<Partial<InsightsData>>({ operation: "insights", profileId: profileId(ws), origin, input, fallback: { label: "Calculated insights from your approved figures (no AI)", data: model.insights }, ...(demoContext !== undefined ? { demoContext } : {}) });
  if (!out.data || !Array.isArray(out.data.insights)) return { ...out, data: null } as AiOutcome<InsightsData>;
  if (out.data.contextHash !== undefined && out.data.contextHash !== ctx.hash) {
    return { ...out, status: "error", liveAi: false, data: null, error: { code: "context_mismatch", message: "The AI's figures did not match this view's approved figures." }, notes: [...out.notes, "Insights produced for a different financial context are never shown."] };
  }
  // Re-check every insight against this context (the server already dropped invalid ones; its counts are kept).
  const again = validateInsights(out.data.insights, ctx.metrics, periodYears(ctx.period, ctx.metrics));
  const server = out.data.diagnostics;
  const rejected = { ...(server?.rejected ?? {}) };
  for (const [k, n] of Object.entries(again.diagnostics.rejected)) rejected[k as keyof typeof rejected] = (rejected[k as keyof typeof rejected] ?? 0) + (n ?? 0);
  const diagnostics = { received: server?.received ?? again.diagnostics.received, kept: again.insights.length, rejected };
  return { ...out, data: { insights: again.insights, diagnostics, contextHash: ctx.hash } };
}
