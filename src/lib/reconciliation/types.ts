/**
 * Workspace model for the moneybhai-financial-reconciliation skill.
 *
 * A workspace is one person's reconciliation record set. It wraps the
 * existing engine state (`ProfileState`, src/lib/finance) and adds what a
 * conversational, document-driven workflow needs: account and category
 * metadata, a natural-language rulebook, a source inventory per month, the
 * clarification and approval gates, and a log that keeps four layers apart:
 *
 *   1. interpretations — what an interpreter (an LLM in Claude Code today,
 *      any provider later) proposed. Provisional.
 *   2. decisions       — what the user stated or approved, quoted verbatim.
 *   3. deterministic   — calculations by src/lib/finance (never by the LLM).
 *   4. official        — approved monthly snapshots and the outputs built
 *                        from them.
 *
 * Pure data: no I/O. The CLI (scripts/moneybhai-skill.ts) reads and writes it
 * as JSON in a local, git-ignored directory.
 */
import type { ColumnMapping, IsoDate, MonthKey, ProfileState } from "@/lib/finance/types";

export const SKILL_NAME = "moneybhai-financial-reconciliation" as const;
export const WORKSPACE_SCHEMA_VERSION = 1 as const;

export type DocumentKind = "csv" | "xlsx" | "pdf" | "text";

export type ExtractionMethod =
  /** Deterministic column mapping (src/lib/finance/columns.ts + csv.ts). */
  | "tabular_mapping"
  /** Rows interpreted by an LLM from extracted text, then validated line-by-line against the document. */
  | "llm_interpreted_evidence_validated"
  /** Entered from what the user said or wrote, quoted in the decision log. */
  | "user_statement"
  /** Restored from a workbook previously produced by this skill. */
  | "moneybhai_workbook_restore"
  /** Imported from the user's own historical workbook through a confirmed mapping. */
  | "historical_workbook_mapping";

export interface StatementTotalsCheck {
  check: string;
  statedMinor: number;
  computedMinor: number;
  ok: boolean;
}

export interface OutsideMonthRow {
  rowRef: number;
  sourceRef: string;
  txnDate: IsoDate;
  description: string;
  amountMinor: number;
  currency: string;
}

export interface SourceDocument {
  /** First 16 hex characters of the SHA-256 fingerprint (plus "#sheet" for workbook sheets). */
  id: string;
  fileName: string;
  /** SHA-256 of the original bytes. The original file itself is never copied into the workspace. */
  fingerprint: string;
  kind: DocumentKind;
  documentType: string;
  accountId: string;
  month: MonthKey;
  sheet: string | null;
  periodStart: IsoDate | null;
  periodEnd: IsoDate | null;
  periodSource: "statement_declared" | "user_confirmed" | "derived_from_rows";
  periodEvidence: string | null;
  extractionMethod: ExtractionMethod;
  rowsRead: number;
  rowsInMonth: number;
  imported: number;
  skippedDuplicate: number;
  skippedLockedMonth: number;
  rowErrors: { rowRef: number; message: string }[];
  balanceCheck: "passed" | "failed" | "not_available";
  statementTotals: StatementTotalsCheck[];
  outsideMonthRows: OutsideMonthRow[];
  mapping: ColumnMapping | null;
  addedAt: string;
}

export type InventoryStatus =
  /** Named during onboarding; nothing received yet. */
  | "expected"
  /** A document was received but does not provably cover the whole month. */
  | "received"
  /** Received documents cover the whole month (declared period, or confirmed by the user). */
  | "complete"
  /** Received, with a known gap. */
  | "incomplete"
  /** The user said the statement cannot be supplied. Blocks approval. */
  | "missing"
  /** The user explicitly confirmed there was no activity this month. */
  | "no_activity"
  /** The account does not need its own statement (its movements appear in another account). */
  | "not_required";

export interface InventoryItem {
  accountId: string;
  status: InventoryStatus;
  documentIds: string[];
  coverageStart: IsoDate | null;
  coverageEnd: IsoDate | null;
  note: string | null;
  /** The user's own words for no_activity, missing, a confirmed coverage or an accepted gap. */
  userStatement: string | null;
}

export type MandatoryQuestionId = "additional_sources" | "housing" | "shared" | "reimbursements" | "manual_items" | "other";

export interface ClarificationItem {
  id: string;
  kind: "mandatory" | "interpreter";
  question: string;
  txnIds: string[];
  /** The user's answer, verbatim. */
  answer: string | null;
  answeredAt: string | null;
  /** Housing question only: the confirmed final personal housing amount (minor units), cross-checked against Rent. */
  finalPersonalHousingMinor?: number | null;
  /** Housing question only: the final personal amount of each housing expense and the payment(s) it applies to. The total is their sum. */
  housingItems?: HousingItem[] | null;
  /**
   * The user's explicit confirmation that an actionable answer has been applied to the records
   * (or that it needs nothing recorded). Cleared when the answer changes.
   */
  treatment?: { status: "applied" | "nothing_to_record"; at: string; userStatement: string } | null;
}

export interface HousingItem {
  /** The housing expense in the user's own words (e.g. "Rent", "Electricity"). */
  name: string;
  /** The user's final personal amount for it this month (minor units). */
  amountMinor: number;
  /** The payments it applies to, with the personal amount counted for each (their sum is amountMinor). */
  links: { txnId: string; shareMinor: number; reclassified?: boolean; createdManual?: boolean }[];
}

export interface PreviewRecord {
  version: number;
  hash: string;
  generatedAt: string;
  readyForApproval: boolean;
}

export interface ApprovalRecord {
  /** Engine closure version (1 = first approval; reopen + approve = 2 …). */
  version: number;
  previewVersion: number;
  previewHash: string;
  userStatement: string;
  approvedAt: string;
}

export interface MonthSession {
  month: MonthKey;
  startedAt: string;
  inventory: Record<string, InventoryItem>;
  /** The user confirmed that every source for the month has been supplied (source collection gate). */
  sourceGate: { confirmedAt: string; userStatement: string } | null;
  clarifications: ClarificationItem[];
  previews: PreviewRecord[];
  approvals: ApprovalRecord[];
  reopenings: { at: string; reason: string }[];
  /** "statements" = reconciled from documents; "historical_workbook" = imported from the user's own final records. */
  kind?: "statements" | "historical_workbook";
  /** Draft revision of an approved month: the session as it was at reopening, so cancelling can restore it. */
  revision?: { startedAt: string; reason: string; fromVersion: number; baseSession: Omit<MonthSession, "revision">; documentIds: string[] } | null;
  cancelledRevisions?: { startedAt: string; cancelledAt: string; reason: string; cancelReason: string }[];
}

export interface DecisionRecord {
  id: string;
  at: string;
  month: MonthKey | null;
  kind: string;
  /** What the user said, verbatim. Every user-approved financial decision has one. */
  userStatement: string;
  input: unknown;
  result: string;
}

export interface InterpretationRecord {
  id: string;
  at: string;
  month: MonthKey | null;
  kind: "document_rows" | "classification_suggestions";
  by: string;
  summary: string;
}

export interface AccountMeta {
  institution: string | null;
  documentTypes: string[];
  note: string | null;
}

export interface CategoryMeta {
  description: string;
  parentId: string | null;
  mergedInto: string | null;
}

export interface NaturalLanguageRule {
  id: string;
  /** The rule as the user phrased it. */
  text: string;
  userStatement: string;
  /** Engine rule that implements it deterministically, when it can be expressed as conditions → action. */
  engineRuleId: string | null;
  /** Rules that cannot be expressed deterministically are applied by the interpreter as suggestions, which the user approves in the preview. */
  enforcement: "deterministic" | "interpreter_guidance";
  status: "active" | "archived";
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface HistoricalWorkbookRecord {
  fileName: string;
  fingerprint: string;
  format: "moneybhai" | "generic";
  months: MonthKey[];
  importedAt: string;
  userStatement: string;
}

export interface Workspace {
  schemaVersion: typeof WORKSPACE_SCHEMA_VERSION;
  skill: typeof SKILL_NAME;
  createdAt: string;
  updatedAt: string;
  engine: ProfileState;
  accountMeta: Record<string, AccountMeta>;
  categoryMeta: Record<string, CategoryMeta>;
  rulebook: NaturalLanguageRule[];
  documents: SourceDocument[];
  months: Record<MonthKey, MonthSession>;
  decisions: DecisionRecord[];
  interpretations: InterpretationRecord[];
  historicalWorkbooks: HistoricalWorkbookRecord[];
  /** The user's own housing expenses (their words); empty = none configured. Optional for workspaces created before it existed. */
  housingExpenses?: string[];
}
