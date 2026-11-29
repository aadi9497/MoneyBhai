/**
 * Deterministic (no AI) reconstruction of the synthetic demo's approved ledger.
 * Lives outside src/lib/ai on purpose: AI modules can never approve anything.
 *
 * Grounding AI insights for the synthetic demo in the user's APPROVED demo
 * ledger, without sending any financial records or numbers to the server.
 *
 * The browser describes its approved demo ledger only by reference to the
 * server-held synthetic dataset: which of the dataset's own documents it
 * contains, and how each of the dataset's own transactions was classified
 * (transaction id, type, category id — no amounts, no text), plus the report
 * filters and the hash of the figures it is showing. The server rebuilds that
 * ledger from its own synthetic statements with the deterministic engine,
 * computes the same overview metrics and proceeds only when the hashes match.
 * Anything it cannot reproduce exactly (other files, manual entries, personal
 * amounts, renamed categories, …) falls back to the calculated insights.
 */
import { z } from "zod";
import { readStatementLines } from "./line-reader";
import { insightsContext, normaliseFilter, type InsightsContext } from "./insights-context";
import type { OverviewFilter } from "./overview";
import { parseCsvText } from "@/lib/finance/csv";
import { buildTxnViews } from "@/lib/finance/reconcile";
import { plainTextPages } from "@/lib/files/pdf";
import { fmtMonth } from "@/lib/format";
import {
  applyDecisions,
  approveMonthFromPreview,
  buildOfficialModel,
  buildPreview,
  confirmSourceGate,
  createWorkspace,
  decisionInput,
  extractInterpreted,
  extractTabular,
  housingQuestionApplies,
  onboardingInput,
  recordClarifications,
  recordPreview,
  TRANSACTION_TYPES,
  updateInventory,
  type Workspace,
} from "@/lib/reconciliation";
import type { DemoDataset } from "@/lib/ai/demo-datasets";

const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/);

export const demoInsightsContext = z
  .object({
    filter: z
      .object({ period: z.enum(["lifetime", "year", "month", "range"]), year: z.string().regex(/^\d{4}$/).optional(), month: monthKey.optional(), from: monthKey.optional(), to: monthKey.optional(), accountId: id.optional(), categoryId: id.optional() })
      .strict(),
    documents: z.array(z.enum(["csv", "text"])).min(1).max(2),
    entries: z.array(z.object({ txnId: z.string().regex(/^[A-Za-z0-9_:.-]{1,100}$/), type: z.enum(TRANSACTION_TYPES), categoryId: id.nullable() }).strict()).min(1).max(200),
    expectedHash: z.string().regex(/^[0-9a-f]{16}$/),
  })
  .strict();
export type DemoInsightsContext = z.infer<typeof demoInsightsContext>;

/** Fixed, data-free messages (never echo the request). */
export class DemoContextError extends Error {}

// ---------------------------------------------------------------------------
// Browser: describe the approved demo ledger by reference to the dataset
// ---------------------------------------------------------------------------

export function buildDemoInsightsContext(ws: Workspace, d: DemoDataset, filter: OverviewFilter): { ok: true; context: DemoInsightsContext; local: InsightsContext } | { ok: false; reason: string } {
  const official = buildOfficialModel(ws);
  if (!official.months.length) return { ok: false, reason: "Approve the demo month first: AI insights use approved figures only." };
  if (official.months.some((m) => m.month !== d.month)) return { ok: false, reason: `This demo profile has approved months other than ${fmtMonth(d.month)}, which the synthetic dataset cannot reproduce.` };
  const entries = official.months.flatMap((m) => m.entries);
  const documents = new Set<"csv" | "text">();
  for (const e of entries) {
    if (e.fileName === d.csv.fileName) documents.add("csv");
    else if (e.fileName === d.text.fileName) documents.add("text");
    else return { ok: false, reason: "The approved demo ledger includes records that are not from the demo's own synthetic statements (for example a manual entry, another file or a restored workbook)." };
  }
  if (entries.some((e) => e.personalShareMinor !== null || e.reportedSentMinor || e.reportedReceivedMinor || e.userConfirmed.length || e.dateSource === "assigned")) {
    return { ok: false, reason: "The approved demo ledger uses personal amounts, Other Entries reporting, confirmed amounts or assigned dates, which the synthetic replay does not support." };
  }
  if (entries.some((e) => e.type === "pending")) return { ok: false, reason: "The approved demo ledger has unresolved transactions." };
  const local = insightsContext(ws, filter);
  if (!local.approvedMonths) return { ok: false, reason: "No approved month is in the selected period." };
  return {
    ok: true,
    local,
    context: { filter: normaliseFilter(filter) as DemoInsightsContext["filter"], documents: [...documents].sort(), entries: entries.map((e) => ({ txnId: e.txnId, type: e.type as DemoInsightsContext["entries"][number]["type"], categoryId: e.categoryId })), expectedHash: local.hash },
  };
}

// ---------------------------------------------------------------------------
// Server: rebuild the approved ledger from the server's own synthetic data
// ---------------------------------------------------------------------------

const REPLAY_NOW = new Date("2026-08-02T09:00:00Z");
const said = "Synthetic demo replay of the user's approved demo ledger (server-side, synthetic data only).";

/** The dataset's own statements imported and their sources confirmed — the same deterministic steps a user takes. */
export function buildDemoSources(d: DemoDataset, documents: readonly ("csv" | "text")[], now: Date = REPLAY_NOW): Workspace {
  const month = d.month;
  let ws = createWorkspace(onboardingInput.parse(d.onboarding), month, now);
  try {
    if (documents.includes("csv")) {
      ws = extractTabular(ws, { fileName: d.csv.fileName, fingerprint: `${d.id}-csv`.padEnd(64, "0").slice(0, 64), kind: "csv", sheet: null, rows: parseCsvText(d.csv.text).rows, searchableText: d.csv.text, accountId: d.csv.accountId, month, documentType: "Synthetic bank CSV", dateFormat: { value: d.csv.dateFormat, userStatement: said }, usePostingDates: { value: true, userStatement: said }, now }).ws;
      ws = updateInventory(ws, { month, accountId: d.csv.accountId, action: "confirm_coverage", userStatement: said, now });
    }
    if (documents.includes("text")) {
      const pages = plainTextPages(d.text.text);
      const currency = ws.engine.accounts.find((a) => a.id === d.text.accountId)!.currency;
      ws = extractInterpreted(ws, { fileName: d.text.fileName, fingerprint: `${d.id}-text`.padEnd(64, "0").slice(0, 64), kind: "text", pages, interpretation: readStatementLines(pages, { dateFormat: d.csv.dateFormat, currency, unsigned: "money_out" }), accountId: d.text.accountId, month, now }).ws;
      ws = updateInventory(ws, { month, accountId: d.text.accountId, action: "confirm_coverage", userStatement: said, now });
    }
    return confirmSourceGate(ws, month, said, now);
  } catch {
    throw new DemoContextError("The synthetic demo statements could not be rebuilt.");
  }
}

export function rebuildApprovedDemo(d: DemoDataset, ctx: DemoInsightsContext): Workspace {
  const now = REPLAY_NOW;
  const month = d.month;
  let ws = buildDemoSources(d, ctx.documents, now);

  const replayIds = new Set(ws.engine.transactions.map((t) => t.id));
  const requested = new Set(ctx.entries.map((e) => e.txnId));
  if (replayIds.size !== requested.size || [...requested].some((t) => !replayIds.has(t))) throw new DemoContextError("The approved demo ledger contains transactions that differ from the synthetic dataset's.");

  const incomeSources = ws.engine.profile.incomeSources;
  try {
    ws = recordClarifications(ws, month, { answers: ws.months[month].clarifications.filter((c) => c.kind === "mandatory" && (c.id !== "mandatory:housing" || housingQuestionApplies(ws, month))).map((c) => ({ id: c.id, answer: "No.", finalPersonalHousing: c.id === "mandatory:housing" ? "0.00" : null })), add: [] }, now);
    const decisions = ctx.entries.map((e) =>
      e.type === "excluded"
        ? { kind: "exclude", txnId: e.txnId, reason: "Excluded in the approved demo ledger.", userStatement: said }
        : { kind: "classify", txnId: e.txnId, classification: { type: e.type, categoryId: e.categoryId, incomeSourceId: e.type === "income" ? (incomeSources.length === 1 ? incomeSources[0].id : null) : null }, scope: "this", confirmPermanent: false, note: null, userStatement: said },
    );
    ws = applyDecisions(ws, decisions.map((x) => decisionInput.parse(x)), now).ws;
    const p = buildPreview(ws, month, now);
    if (!p.readyForApproval) throw new Error("not ready");
    ws = approveMonthFromPreview(recordPreview(ws, p), month, { previewHash: p.hash, userStatement: `Yes, I explicitly approve the complete ${fmtMonth(month)} preview as final.`, now });
  } catch {
    throw new DemoContextError("The approved demo classifications cannot be replayed on the synthetic dataset.");
  }
  if (ctx.filter.accountId && !ws.engine.accounts.some((a) => a.id === ctx.filter.accountId)) throw new DemoContextError("The account filter is not part of the synthetic demo.");
  if (ctx.filter.categoryId && !ws.engine.categories.some((c) => c.id === ctx.filter.categoryId)) throw new DemoContextError("The category filter is not part of the synthetic demo.");
  return ws;
}

/**
 * For tests and the live check only: a synthetic approved-demo context from explicit classification choices
 * for the dataset's own transactions (the app never invents classifications; the user makes them).
 */
export function syntheticDemoContext(d: DemoDataset, documents: ("csv" | "text")[], choose: (t: { txnId: string; description: string; amountMinor: number; effectiveType: string; categoryId: string | null }) => { type: DemoInsightsContext["entries"][number]["type"]; categoryId: string | null }, filter: OverviewFilter = { period: "lifetime" }): { context: DemoInsightsContext; ws: Workspace } {
  const sources = buildDemoSources(d, documents);
  const entries = buildTxnViews(sources.engine).map((v) => ({ txnId: v.txn.id, ...choose({ txnId: v.txn.id, description: v.txn.description, amountMinor: v.txn.amountMinor, effectiveType: v.effectiveType, categoryId: v.classification.categoryId }) }));
  const draft: DemoInsightsContext = { filter: normaliseFilter(filter) as DemoInsightsContext["filter"], documents: [...documents].sort(), entries, expectedHash: "0".repeat(16) };
  const ws = rebuildApprovedDemo(d, draft);
  return { context: { ...draft, expectedHash: insightsContext(ws, filter).hash }, ws };
}
