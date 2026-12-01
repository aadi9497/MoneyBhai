/**
 * Core domain types for MoneyBhai's reconciliation engine.
 *
 * Conventions:
 *  - Money is always integer minor units (see src/lib/money.ts).
 *  - Source transaction amounts are SIGNED from the account holder's view:
 *    negative = money left the account (purchase, payment out),
 *    positive = money came in (salary, refund, card payment received).
 *  - Dates are ISO "YYYY-MM-DD"; months are "YYYY-MM" (calendar months).
 */

export type IsoDate = string;
export type MonthKey = string;

// ---------------------------------------------------------------------------
// Profile configuration
// ---------------------------------------------------------------------------

export type AccountKind =
  | "bank"
  | "credit_card"
  | "debit_card"
  | "forex_card"
  | "wallet"
  | "savings"
  | "investment"
  | "loan"
  | "cash";

export interface Account {
  id: string;
  alias: string;
  kind: AccountKind;
  currency: string;
  /** Optional last four digits only — never full numbers. */
  last4: string | null;
  /** When false, monthly coverage is not required (e.g. a savings account whose movements are captured from the paying account). */
  requiresStatements: boolean;
  archived: boolean;
}

export interface Category {
  id: string;
  name: string;
  /** Foundation categories (food, transport, …) cannot be deleted, only renamed. */
  foundation: boolean;
  archived: boolean;
}

export type IncomeKind = "salary" | "freelance" | "business" | "rental" | "other";

export interface IncomeSource {
  id: string;
  name: string;
  kind: IncomeKind;
  /** Upper-case keywords; a credit whose description contains one is classified as this income. */
  keywords: string[];
}

export type CashPolicy = "withdrawal_expense" | "cash_wallet";

export interface Profile {
  id: string;
  name: string;
  country: string;
  baseCurrency: string;
  timezone: string;
  /** Shared housing: rent and utility payments need a confirmed personal share every month. */
  sharedHousing: boolean;
  cashPolicy: CashPolicy;
  /** Food/Household purchases at or above this amount are suggested as possible shared expenses. */
  sharedExpenseSuggestionMinor: number;
  incomeSources: IncomeSource[];
  /** True for synthetic demo profiles; false for profiles created through the reconciliation skill. */
  isDemo: boolean;
}

// ---------------------------------------------------------------------------
// Imports and source transactions
// ---------------------------------------------------------------------------

export type AmountMode =
  /** One signed amount column. */
  | "signed"
  /** Separate debit (money out) and credit (money in) columns. */
  | "debit_credit"
  /** One unsigned amount column plus a debit/credit direction column. */
  | "unsigned_direction";

export interface ColumnMapping {
  headerRow: number;
  /** Transaction date column; null when the statement only provides posting dates. */
  dateColumn: number | null;
  dateFormat: import("@/lib/dates").StatementDateFormat;
  postingDateColumn: number | null;
  /** Value date (when funds are value-dated). Kept as evidence; never used as the transaction date. */
  valueDateColumn?: number | null;
  /** Only posting dates exist and the user confirmed they may be used as transaction dates. */
  postingDateIsTransactionDate?: boolean;
  descriptionColumn: number | null;
  amountMode: AmountMode;
  /** signed and unsigned_direction modes */
  amountColumn: number | null;
  /** signed mode: what a positive number means for the account holder. */
  positiveMeans: "money_in" | "money_out";
  /** debit_credit mode */
  debitColumn: number | null;
  creditColumn: number | null;
  /** DEBIT/CREDIT (DR/CR…) indicator. Required for unsigned_direction; cross-checks signed amounts. */
  directionColumn?: number | null;
  /**
   * The statement's own indicator vocabulary, confirmed by the user (e.g. CARGO/ABONO, Sale/Return),
   * matched case-insensitively against the whole cell. When absent, the built-in DR/CR tokens apply.
   */
  directionValues?: { out: string[]; in: string[] } | null;
  /** Bank-provided details, preserved for classification (never used as amounts or dates). */
  bankTypeColumn?: number | null;
  bankCategoryColumn?: number | null;
  memoColumn?: number | null;
  referenceColumn: number | null;
  balanceColumn: number | null;
  currencyColumn: number | null;
  decimalSeparator: "." | ",";
  /** Normalised header row this mapping was confirmed against (saved mappings are reused only when it matches). */
  headers?: string[];
}

export interface ImportBatch {
  id: string;
  accountId: string;
  fileName: string;
  fileFingerprint: string;
  importedAt: string;
  rowsRead: number;
  rowsImported: number;
  rowsSkippedDuplicate: number;
  rowsSkippedLockedMonth: number;
  periodStart: IsoDate | null;
  periodEnd: IsoDate | null;
  balanceCheck: "passed" | "failed" | "not_available";
}

export interface SourceTransaction {
  id: string;
  accountId: string;
  /** null for manual entries */
  batchId: string | null;
  origin: "csv" | "xlsx" | "pdf" | "text" | "manual";
  /** File fingerprint + 1-based data row, or null for manual entries. */
  fileFingerprint: string | null;
  fileName: string | null;
  rowRef: number | null;
  txnDate: IsoDate;
  postingDate: IsoDate | null;
  /** The statement's value date, when it has one (evidence only; never the transaction date). */
  valueDate?: IsoDate | null;
  /** True when only a posting date was available. */
  dateUncertain: boolean;
  description: string;
  merchant: string;
  amountMinor: number;
  currency: string;
  reference: string | null;
  importedAt: string;
  note: string | null;
  /** Classification recorded in the user's own historical workbook (type and category columns). */
  hint?: ClassificationHint | null;
  /**
   * Which date became txnDate: the document's transaction date, its posting
   * date ("posting" only when the user confirmed it), or an accounting date
   * assigned on the user's instruction because the actual date is unknown
   * ("assigned" — never presented as a verified transaction date).
   */
  dateSource?: "transaction" | "posting" | "assigned";
  /** Bank-provided transaction type, category and memo, kept verbatim. */
  bankType?: string | null;
  bankCategory?: string | null;
  memo?: string | null;
  /** Human-readable location of the source evidence, e.g. "page 2, line 14" or "sheet Oct, row 7". */
  sourceRef?: string | null;
  /** How the row was extracted (provenance), e.g. "tabular_mapping", "llm_interpreted_evidence_validated". */
  extractionMethod?: string | null;
}

/**
 * A provisional classification proposed by an interpreter (an LLM, or any
 * future provider). Precedence 6: it never overrides a user correction,
 * monthly adjustment, workbook classification, user rule, profile policy or
 * learned/known merchant, and it only becomes official when the user approves
 * the month's complete preview.
 */
export interface ClassificationSuggestion extends Correction {
  reason: string;
  confidence: "high" | "medium" | "low";
  /** Who proposed it, e.g. "claude-code-session". */
  by: string;
  /** Phase 1B.2 runtime AI: the kind of business the model identified. */
  merchantType?: string;
  /**
   * Phase 1B.2: how the proposal is reviewed. "proposed" — accept or change (bulk acceptance allowed);
   * "needs_confirmation" — a material assumption the user must confirm; "needs_information" — only the
   * user can tell (stored with type "pending"). Every AI proposal stays a proposal until accepted.
   */
  review?: "proposed" | "needs_confirmation" | "needs_information";
  question?: string | null;
  options?: { label: string; type: TransactionType; categoryId: string | null }[];
  evidence?: { kind: string; ref: number | null; text: string | null } | null;
  /** Phase 1B.2: MoneyBhai's own reasons for requiring review (never empty for a non-material item the user must confirm). */
  reviewReasons?: string[];
}

export interface ClassificationHint {
  type: TransactionType;
  categoryId: string | null;
  /** The workbook's original labels, e.g. "Expense / Groceries". */
  label: string;
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

export type TransactionType =
  | "personal_expense"
  | "shared_expense"
  | "merchant_refund"
  | "income"
  | "money_sent"
  | "money_received"
  | "reimbursement"
  | "cashback_reward"
  | "credit_card_repayment"
  | "internal_transfer"
  | "investment"
  | "international_self_transfer"
  | "loan_principal"
  | "loan_interest_fees"
  | "cash_withdrawal"
  | "excluded"
  | "informational"
  | "pending";

export type DecisionSource =
  | "correction"
  | "monthly_adjustment"
  | "workbook"
  | "user_rule"
  | "profile_policy"
  | "merchant_rule"
  | "ai_suggestion"
  | "pending";

export interface Classification {
  type: TransactionType;
  categoryId: string | null;
  incomeSourceId: string | null;
  source: DecisionSource;
  ruleId: string | null;
  reason: string;
}

export interface Correction {
  type: TransactionType;
  categoryId: string | null;
  incomeSourceId: string | null;
  note: string | null;
}

export interface MonthlyAdjustment {
  id: string;
  month: MonthKey;
  merchant: string;
  correction: Correction;
}

export interface RuleConditions {
  /** Exact normalised merchant match. */
  merchantEquals?: string;
  /** Upper-case substring of the original description. */
  descriptionContains?: string;
  direction?: "money_in" | "money_out";
  accountId?: string;
}

export interface FinancialRule {
  id: string;
  name: string;
  conditions: RuleConditions;
  action: Correction;
  priority: number;
  version: number;
  effectiveFrom: MonthKey;
  active: boolean;
  reason: string;
  createdAt: string;
  updatedAt: string;
  /**
   * "learned": approved from a recurring historical pattern. Learned rules always rank below every explicit
   * rule (created by the user or confirmed from their written rules), whatever their priority or age.
   * Absent = explicit.
   */
  tier?: "learned";
}

// ---------------------------------------------------------------------------
// Shared expenses and settlements
// ---------------------------------------------------------------------------

export type SplitMethod = "equal" | "exact" | "percentage" | "weights";

export interface Participant {
  name: string;
  shareMinor: number;
}

export interface SharedExpense {
  id: string;
  /** Source transaction when the user paid; null for expenses someone else paid. */
  txnId: string | null;
  date: IsoDate;
  description: string;
  categoryId: string;
  currency: string;
  totalMinor: number;
  /** "you" or a participant's name. */
  paidBy: string;
  splitMethod: SplitMethod;
  userShareMinor: number;
  participants: Participant[];
  createdAt: string;
}

export interface Settlement {
  id: string;
  sharedExpenseId: string;
  participant: string;
  /** "collected" = money the participant paid the user; "paid" = user paid the participant; "waived" = written off. */
  kind: "collected" | "paid" | "waived";
  amountMinor: number;
  date: IsoDate;
  /** Linked bank transaction (e.g. a reimbursement received). */
  txnId: string | null;
  note: string | null;
}

// ---------------------------------------------------------------------------
// Review, approval and audit
// ---------------------------------------------------------------------------

export type MonthQuestionId = "shared" | "missing" | "clarify" | "other";

export interface MonthQuestionAnswer {
  answer: "no" | "yes_handled";
  note: string | null;
}

export interface Resolutions {
  housingShares: Record<string, number>;
  fxBaseAmounts: Record<string, { baseAmountMinor: number; note: string }>;
  duplicates: Record<string, "keep" | "exclude">;
  confirmedDates: Record<string, true>;
  notShared: Record<string, true>;
  /** key `${month}|${accountId}` */
  coverage: Record<string, "no_activity" | "historical_workbook">;
  questions: Record<MonthKey, Partial<Record<MonthQuestionId, MonthQuestionAnswer>>>;
  /**
   * Exact personal amounts the user confirmed for individual expenses (not
   * housing): only this amount counts as expenditure; the original transaction
   * and amount are kept. No counterparty, receivable or payable is created.
   * Optional for backward compatibility.
   */
  personalShares?: Record<string, PersonalShare>;
  /**
   * Reporting attribute, separate from the financial disposition: the
   * transaction is also listed in Other Entries as money sent or received
   * (e.g. a payment to a person that is also a personal expense). It never
   * changes expenditure, income or any other bucket. Optional for backward compatibility.
   */
  movementReports?: Record<string, MovementReport>;
}

export interface PersonalShare {
  shareMinor: number;
  /** Why the amount was adjusted, in the user's terms. */
  reason: string;
}

export type MovementReport = "sent" | "received";

export interface LedgerEntry {
  txnId: string;
  date: IsoDate;
  month: MonthKey;
  accountId: string;
  description: string;
  merchant: string;
  type: TransactionType;
  categoryId: string | null;
  originalAmountMinor: number;
  originalCurrency: string;
  baseAmountMinor: number;
  expenseMinor: number;
  incomeMinor: number;
  investmentMinor: number;
  otherReceivedMinor: number;
  otherSentMinor: number;
  rewardsMinor: number;
  sharedExpenseId: string | null;
  ruleId: string | null;
  decisionSource: DecisionSource;
  reason: string;
  note: string | null;
  /** Informational Other Entries amounts for a transaction whose disposition is elsewhere (e.g. an expense paid to a person). Never part of expenditure or income. */
  reportedSentMinor?: number;
  reportedReceivedMinor?: number;
  /** The user's exact personal amount when it replaced the original amount (housing or personal share). */
  personalShareMinor?: number | null;
  /** Why the counted amount differs from the original (e.g. "Original expense adjusted to your final personal share"). */
  adjustmentReason?: string | null;
  /** How the date was established (see SourceTransaction.dateSource). */
  dateSource?: "transaction" | "posting" | "assigned";
}

export interface MonthTotals {
  currency: string;
  incomeMinor: number;
  expensesMinor: number;
  expensesByCategory: Record<string, number>;
  netSavingsMinor: number;
  /** null when income is zero or negative. */
  savingsRatePercent: number | null;
  investmentsMinor: number;
  otherReceivedMinor: number;
  otherSentMinor: number;
  rewardsMinor: number;
  transactionCount: number;
  /** Informational money-movement amounts of transactions counted elsewhere (see LedgerEntry.reportedSentMinor). Optional for snapshots made before they existed. */
  reportedSentMinor?: number;
  reportedReceivedMinor?: number;
  /** Other Entries totals: money sent/received dispositions plus the informational reports. Never part of net savings. */
  otherEntriesSentMinor?: number;
  otherEntriesReceivedMinor?: number;
}

export interface ApprovalVersion {
  version: number;
  approvedAt: string;
  totals: MonthTotals;
  entries: LedgerEntry[];
  note: string | null;
}

/**
 * Everything that belongs to one month's working records (not the approved
 * snapshot): its transactions and every decision attached to them. Captured
 * when an approved month is reopened, so a cancelled revision can restore it.
 */
export interface MonthScopedRecords {
  transactions: SourceTransaction[];
  corrections: Record<string, Correction>;
  suggestions: Record<string, ClassificationSuggestion>;
  monthlyAdjustments: MonthlyAdjustment[];
  housingShares: Record<string, number>;
  fxBaseAmounts: Record<string, { baseAmountMinor: number; note: string }>;
  duplicates: Record<string, "keep" | "exclude">;
  confirmedDates: Record<string, true>;
  notShared: Record<string, true>;
  coverage: Record<string, "no_activity" | "historical_workbook">;
  questions: Partial<Record<MonthQuestionId, MonthQuestionAnswer>> | null;
  sharedExpenses: SharedExpense[];
  settlements: Settlement[];
  personalShares?: Record<string, PersonalShare>;
  movementReports?: Record<string, MovementReport>;
}

/** An editable draft revision of an approved month. The latest approved version stays official until the revision is approved. */
export interface MonthRevision {
  startedAt: string;
  reason: string;
  /** Approved version this revision started from. */
  fromVersion: number;
  base: MonthScopedRecords;
}

export interface MonthClosure {
  month: MonthKey;
  /** "reopened" = an approved month with a draft revision in progress; its latest approved version remains official. */
  state: "approved" | "reopened";
  versions: ApprovalVersion[];
  reopenedAt: string | null;
  reopenReason: string | null;
  /** The draft revision in progress (state "reopened"). Optional for backward compatibility. */
  revision?: MonthRevision | null;
  /** Revisions that were cancelled; the approved version was never changed by them. */
  cancelledRevisions?: { startedAt: string; cancelledAt: string; reason: string; fromVersion: number; cancelReason: string }[];
}

export interface AuditEvent {
  id: string;
  at: string;
  action: string;
  detail: string;
}

// ---------------------------------------------------------------------------
// Whole profile state (persisted locally in demo mode)
// ---------------------------------------------------------------------------

export interface ProfileState {
  profile: Profile;
  accounts: Account[];
  categories: Category[];
  rules: FinancialRule[];
  mappings: Record<string, ColumnMapping>;
  batches: ImportBatch[];
  transactions: SourceTransaction[];
  corrections: Record<string, Correction>;
  monthlyAdjustments: MonthlyAdjustment[];
  resolutions: Resolutions;
  sharedExpenses: SharedExpense[];
  settlements: Settlement[];
  closures: Record<MonthKey, MonthClosure>;
  audit: AuditEvent[];
  /** Provisional interpreter suggestions by transaction ID (precedence 6). Optional for backward compatibility. */
  suggestions?: Record<string, ClassificationSuggestion>;
}

export interface AppState {
  schemaVersion: 1;
  activeProfileId: string;
  profiles: Record<string, ProfileState>;
}
