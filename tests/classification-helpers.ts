/**
 * Phase 1B.2 test/evaluation helpers: synthetic profiles from the approved contexts, and the approved
 * synthetic statements imported through MoneyBhai's real import path (extractTabular), exactly as the
 * app does after upload.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toProposal, type StatementSchemaReply } from "@/lib/ai";
import { APPROVED_CLASSIFICATION_FIXTURES } from "@/lib/ai/approved-classification.generated";
import { createSyntheticProfile, emptyApp } from "@/lib/app/state";
import { parseCsvText } from "@/lib/finance/csv";
import { finaliseMapping, verifyProposal } from "@/lib/finance/schema-proposal";
import { confirmSourceGate, extractTabular, updateInventory, type Workspace } from "@/lib/reconciliation";

export const CLASSIFICATION_DIR = "fixtures/synthetic/transaction-classification";
export const MONTH = "2026-11";
export const NOW = new Date("2026-11-30T10:00:00Z");

export interface TruthTxn {
  row: number;
  date: string;
  amountMinor: number;
  description: string;
  kind: string;
  types: string[];
  outcome: "classify" | "confirm" | "ask";
  heldOut: boolean;
  identifiable: boolean;
  note?: string;
}
export interface TruthFixture { id: string; file: string; account: string; accountKind: string; currency: string; headerRow: number; transactions: TruthTxn[] }
export interface GroundTruth { fixtures: TruthFixture[]; categoryByKind: Record<string, Record<string, string[]>>; runs: { fixture: string; profile: string }[] }

export const TRUTH = JSON.parse(readFileSync(join(CLASSIFICATION_DIR, "expected.json"), "utf8")) as GroundTruth;
export const fixtureTruth = (id: string) => TRUTH.fixtures.find((f) => f.id === id)!;

/** A fresh synthetic profile created from an approved context, as Settings does. */
export function syntheticWorkspace(contextId: string): Workspace {
  const app = createSyntheticProfile(emptyApp(), contextId, NOW);
  return app.workspaces[app.activeId!];
}

/** The 1B.1 accepted mapping for the Spanish file (its structure needs the user's confirmations). */
function spanishMapping(rows: string[][]) {
  const truth = JSON.parse(readFileSync("fixtures/synthetic/statement-schemas/expected.json", "utf8")) as { fixtures: { file: string; ideal: StatementSchemaReply; answers: Record<string, string> }[] };
  const es = truth.fixtures.find((f) => f.file === "es-tarjeta-cargo-abono.csv")!;
  const v = verifyProposal(rows, toProposal(es.ideal), { accountCurrency: "EUR", accountKind: "credit_card" });
  const fin = finaliseMapping(v, es.answers);
  if (!fin.ok) throw new Error("Spanish mapping did not finalise");
  return fin.value;
}

/** Imports an approved synthetic statement into the workspace through the app's import path. */
export function importFixture(ws: Workspace, id: string): Workspace {
  const f = fixtureTruth(id);
  const approved = APPROVED_CLASSIFICATION_FIXTURES.find((x) => x.id === id)!;
  const rows = parseCsvText(readFileSync(f.file, "utf8")).rows;
  const said = (what: string) => `Confirmed for ${approved.fileName}: ${what}`;
  const base = { fileName: approved.fileName, fingerprint: approved.sha256, kind: "csv" as const, sheet: null, rows, searchableText: rows.map((r) => r.join(",")).join("\n"), accountId: f.account, month: MONTH, documentType: "CSV statement", now: NOW };
  if (id !== "es") return extractTabular(ws, base).ws;
  const fin = spanishMapping(rows);
  return extractTabular(ws, {
    ...base,
    summaryRowIndices: new Set(fin.excludedRowIndices),
    mappingOverride: fin.mapping,
    dateFormat: { value: fin.dateFormat, userStatement: said(`dates are ${fin.dateFormat}`) },
    ...(fin.mapping.amountMode === "signed" ? { positiveMeans: { value: fin.positiveMeans, userStatement: said(`positive = ${fin.positiveMeans}`) } } : {}),
    ...(fin.usePostingDates ? { usePostingDates: { value: true as const, userStatement: said("use posting dates") } } : {}),
    mappingConfirmation: { value: { source: "ai_proposed", provider: "gemini", model: "gemini-3.1-flash-lite" }, userStatement: said("use the AI-proposed column mapping after review") },
  }).ws;
}

/** The user's source confirmations: the imported statement covers the month; the other synthetic accounts had no activity. */
export function confirmSources(ws0: Workspace, fixture: string): Workspace {
  const used = fixtureTruth(fixture).account;
  let ws = ws0;
  for (const a of ws.engine.accounts) ws = updateInventory(ws, { month: MONTH, accountId: a.id, action: a.id === used ? "confirm_coverage" : "no_activity", userStatement: a.id === used ? "It covers the whole month." : "No activity on this synthetic account.", now: NOW });
  return confirmSourceGate(ws, MONTH, "Every source is in.", NOW);
}

/** A synthetic profile with one approved statement imported and its sources confirmed — ready for classification. */
export const runWorkspace = (fixture: string, profile: string) => confirmSources(importFixture(syntheticWorkspace(profile), fixture), fixture);

type Reply = import("@/lib/ai").ClassifyTransactionsReply;
type Request = import("@/lib/ai").ClassifyTransactionsInput;

/** The ground-truth transaction a request line corresponds to. */
export function truthFor(fixtureSha: string, t: { date: string; description: string; amountMinor: number }): TruthTxn | null {
  const id = APPROVED_CLASSIFICATION_FIXTURES.find((f) => f.sha256 === fixtureSha)?.id;
  return fixtureTruth(id ?? "")?.transactions.find((x) => x.date === t.date && x.description === t.description && x.amountMinor === t.amountMinor) ?? null;
}

/**
 * A reply that follows the ground truth exactly (a perfect model). Used to test the pipeline end to end
 * and in the evaluation harness's offline dry run — it measures MoneyBhai's handling, not a model.
 */
export function oracleReply(request: Request): Reply {
  const profile = request.profileContextId;
  const cats = new Map(request.profile.categories.map((c) => [c.id, c]));
  const split = (id: string) => (cats.get(id)?.parentId ? { categoryId: cats.get(id)!.parentId!, subcategoryId: id } : { categoryId: id, subcategoryId: "" });
  return {
    classifications: request.transactions.map((t, n) => {
      const truth = truthFor(request.fixtureSha256, t)!;
      const category = TRUTH.categoryByKind[profile]?.[truth.kind]?.[0] ?? "";
      const scope = truth.kind === "multipurpose" ? ("multi_purpose" as const) : truth.kind === "none" && truth.outcome === "ask" ? ("unidentified" as const) : ("single_purpose" as const);
      const base = { id: `t${n + 1}`, merchantType: truth.kind.replace("_", " "), merchantScope: scope, purposeEvidence: "merchant_type" as const, purposeText: "", categoryId: "", subcategoryId: "", incomeSourceId: "", uncertainty: "low" as const, rationale: `Ground truth: ${truth.kind}.`, evidenceKind: "description" as const, evidenceRef: -1, question: "", options: [] as Reply["classifications"][number]["options"] };
      if (truth.outcome === "ask") {
        return { ...base, transactionType: "unresolved" as const, status: "needs_information" as const, uncertainty: "high" as const, question: "What was this for?", options: truth.types.filter((x) => x !== "unresolved").slice(0, 3).map((x) => ({ label: x.replace(/_/g, " "), transactionType: x as never, categoryId: x === "personal_expense" ? (TRUTH.categoryByKind[profile]?.[truth.kind]?.[0] ?? "miscellaneous") : "" })) };
      }
      const type = truth.types[0] as Reply["classifications"][number]["transactionType"];
      const needsCat = type === "personal_expense" || type === "merchant_refund";
      return { ...base, transactionType: type, ...(needsCat ? split(category) : {}), incomeSourceId: type === "income" ? "salary" : "", status: truth.outcome === "confirm" ? ("needs_confirmation" as const) : ("proposed" as const), question: truth.outcome === "confirm" ? "Please confirm." : "" };
    }),
  };
}
