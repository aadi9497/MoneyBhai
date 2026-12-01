/**
 * Input contracts for the reconciliation skill. Every JSON file the
 * interpreter writes (onboarding answers, interpreted document rows,
 * classification suggestions, user decisions, clarification answers) is
 * validated here before anything touches the workspace.
 *
 * Amounts are always DECIMAL STRINGS ("1234.50") and are converted to integer
 * minor units with src/lib/money.ts — never with floating point.
 */
import { z } from "zod";

const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const currency = z.string().regex(/^[A-Z]{3}$/, "Use an ISO 4217 code such as USD");
const amount = z.string().regex(/^\d[\d,]*(\.\d+)?$/, 'Use a positive decimal string such as "1234.50"');
const statement = z.string().trim().min(1, "Quote what the user said");
const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, "Use lower-case letters, digits, - or _");

export const ACCOUNT_KINDS = ["bank", "credit_card", "debit_card", "forex_card", "wallet", "savings", "investment", "loan", "cash"] as const;
export const TRANSACTION_TYPES = [
  "personal_expense", "shared_expense", "merchant_refund", "income", "money_sent", "money_received", "reimbursement",
  "cashback_reward", "credit_card_repayment", "internal_transfer", "investment", "international_self_transfer",
  "loan_principal", "loan_interest_fees", "cash_withdrawal", "excluded", "informational",
] as const;

export const accountInput = z.object({
  id,
  alias: z.string().trim().min(1),
  kind: z.enum(ACCOUNT_KINDS),
  currency,
  institution: z.string().trim().min(1).nullable().default(null),
  /** Last four digits only — never a full account or card number. */
  last4: z.string().regex(/^\d{4}$/).nullable().default(null),
  documentTypes: z.array(z.string()).default([]),
  requiresStatements: z.boolean().default(true),
  note: z.string().nullable().default(null),
});

export const incomeSourceInput = z.object({
  id,
  name: z.string().trim().min(1),
  kind: z.enum(["salary", "freelance", "business", "rental", "other"]),
  /** Upper-case description keywords that identify this income on statements. */
  keywords: z.array(z.string().trim().min(2)).default([]),
});

export const ruleConditions = z
  .object({
    merchantEquals: z.string().optional(),
    descriptionContains: z.string().optional(),
    direction: z.enum(["money_in", "money_out"]).optional(),
    accountId: z.string().optional(),
  })
  .refine((c) => Boolean(c.merchantEquals || c.descriptionContains), "A rule needs merchantEquals or descriptionContains");

export const classificationInput = z.object({
  type: z.enum(TRANSACTION_TYPES),
  categoryId: z.string().nullable().default(null),
  incomeSourceId: z.string().nullable().default(null),
});

export const ruleInput = z.object({
  /** The rule in the user's words. */
  text: z.string().trim().min(1),
  userStatement: statement,
  /** Deterministic form, when the rule can be expressed as conditions → classification. */
  structured: z
    .object({
      name: z.string().trim().min(1),
      conditions: ruleConditions,
      action: classificationInput,
      priority: z.number().int().min(1).max(1000).default(100),
      effectiveFrom: monthKey,
      /** "learned": approved from a historical pattern — always below explicit rules. Omit for explicit rules. */
      tier: z.literal("learned").optional(),
    })
    .nullable()
    .default(null),
});

export const categoryOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), id, name: z.string().trim().min(1), description: z.string().default(""), parentId: z.string().nullable().default(null), userStatement: statement }),
  z.object({ op: z.literal("rename"), id: z.string(), name: z.string().trim().min(1), userStatement: statement }),
  z.object({ op: z.literal("redefine"), id: z.string(), description: z.string().trim().min(1), userStatement: statement }),
  z.object({ op: z.literal("merge"), id: z.string(), into: z.string(), userStatement: statement }),
  z.object({ op: z.literal("archive"), id: z.string(), userStatement: statement }),
]);

export const onboardingInput = z.object({
  profile: z.object({
    id,
    alias: z.string().trim().min(1),
    country: z.string().regex(/^[A-Z]{2}$/, "Use an ISO 3166 alpha-2 country code"),
    baseCurrency: currency,
    timezone: z.string().trim().min(1),
    /** The user shares their home, so housing bills need a confirmed personal share every month. */
    sharedHousing: z.boolean(),
    cashPolicy: z.enum(["withdrawal_expense", "cash_wallet"]),
    /** Optional: Food/Household purchases at or above this amount trigger a "was this shared?" question. */
    sharedExpenseQuestionThreshold: amount.nullable().default(null),
    /**
     * The user's own housing expenses in their words (e.g. "Rent", "Electricity"), or none.
     * The monthly housing question is asked only when this list is not empty, the home is
     * shared, or the month's documents contain a housing (Rent) expense.
     */
    housingExpenses: z.array(z.string().trim().min(1)).default([]),
  }),
  accounts: z.array(accountInput).min(1),
  incomeSources: z.array(incomeSourceInput).default([]),
  categories: z.array(categoryOp).default([]),
  rules: z.array(ruleInput).default([]),
  userStatement: statement,
});

export const evidence = z.object({
  page: z.number().int().min(1),
  line: z.number().int().min(1),
  /** Exact text copied from that line. */
  text: z.string().min(1),
});

/** Rows an interpreter read from a PDF or text document. Each row cites the line it came from. */
export const interpretedDocument = z.object({
  by: z.string().trim().min(1),
  documentType: z.string().trim().min(1),
  dateFormat: z.enum(["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD.MM.YYYY", "DD-MM-YYYY", "MM-DD-YYYY", "YYYY/MM/DD", "DD MMM YYYY"]),
  decimalSeparator: z.enum([".", ","]).default("."),
  currency,
  statementPeriod: z.object({ start: isoDate, end: isoDate, evidence }).nullable().default(null),
  statedTotals: z
    .object({
      openingBalance: z.object({ amount: z.string(), evidence }).nullable().default(null),
      closingBalance: z.object({ amount: z.string(), evidence }).nullable().default(null),
      totalMoneyOut: z.object({ amount: z.string(), evidence }).nullable().default(null),
      totalMoneyIn: z.object({ amount: z.string(), evidence }).nullable().default(null),
    })
    .default({ openingBalance: null, closingBalance: null, totalMoneyOut: null, totalMoneyIn: null }),
  rows: z.array(
    z.object({
      page: z.number().int().min(1),
      line: z.number().int().min(1),
      /** Date exactly as printed. */
      dateText: z.string().min(1),
      postingDateText: z.string().nullable().default(null),
      /** "posting" when the document prints only a posting date (the user must confirm using it). */
      dateKind: z.enum(["transaction", "posting"]).default("transaction"),
      description: z.string().trim().min(1),
      /** Amount exactly as printed (sign, symbol or DR/CR may be included). */
      amountText: z.string().min(1),
      direction: z.enum(["money_out", "money_in"]),
      /** What on the line establishes the direction, e.g. "DR suffix", "minus sign", "Paid out column". */
      directionEvidence: z.string().trim().min(1),
      reference: z.string().nullable().default(null),
      bankType: z.string().nullable().default(null),
    }),
  ),
  /** Lines the interpreter deliberately did not treat as transactions (headers, totals, balances, notes). */
  ignoredLines: z.array(z.object({ page: z.number().int(), line: z.number().int(), reason: z.string() })).default([]),
});

export const suggestionsInput = z.object({
  by: z.string().trim().min(1),
  suggestions: z.array(
    classificationInput.extend({
      type: z.enum([...TRANSACTION_TYPES, "pending"]),
      txnId: z.string(),
      reason: z.string().trim().min(1),
      confidence: z.enum(["high", "medium", "low"]),
      merchantType: z.string().max(80).optional(),
      review: z.enum(["proposed", "needs_confirmation", "needs_information"]).optional(),
      reviewReasons: z.array(z.string().max(40)).max(12).optional(),
      question: z.string().max(300).nullable().optional(),
      options: z.array(z.object({ label: z.string().max(80), type: z.enum(TRANSACTION_TYPES), categoryId: z.string().nullable() })).max(4).optional(),
      evidence: z.object({ kind: z.string(), ref: z.number().nullable(), text: z.string().nullable() }).nullable().optional(),
    }),
  ),
});

const expenseRef = z.union([z.object({ txnId: z.string() }), z.object({ ref: z.string() })]);

export const decisionInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("classify"),
    txnId: z.string(),
    classification: classificationInput,
    /** "this" = one-time correction (default). "permanent" also needs confirmPermanent: true — never assumed. */
    scope: z.enum(["this", "month", "permanent"]).default("this"),
    confirmPermanent: z.boolean().default(false),
    note: z.string().nullable().default(null),
    userStatement: statement,
  }),
  z.object({ kind: z.literal("exclude"), txnId: z.string(), reason: z.string().trim().min(1), userStatement: statement }),
  z.object({ kind: z.literal("housing_share"), txnId: z.string(), personalShare: amount, userStatement: statement }),
  /**
   * The user's exact final personal amount for one non-housing expense. Only
   * this amount counts; the original stays as evidence. No participant,
   * receivable, payable or settlement is involved.
   */
  z.object({
    kind: z.literal("personal_share"),
    txnId: z.string(),
    personalShare: amount,
    reason: z.string().trim().min(1).default("Original expense adjusted to your final personal share"),
    userStatement: statement,
  }),
  z.object({ kind: z.literal("remove_personal_share"), txnId: z.string(), userStatement: statement }),
  /** Remove a personal housing amount (the bill counts in full again and its housing question is asked again). */
  z.object({ kind: z.literal("remove_housing_share"), txnId: z.string(), userStatement: statement }),
  /** Undo one earlier review decision: a duplicate decision, a confirmed posting date, "not shared", or a confirmed base-currency amount. */
  z.object({ kind: z.literal("undo_resolution"), txnId: z.string(), resolution: z.enum(["duplicate", "confirmed_date", "not_shared", "fx_amount"]), userStatement: statement }),
  /**
   * Reporting attribute: also list the transaction in Other Entries as money
   * sent or received (e.g. an expense paid to a person). Never changes
   * expenditure or income. `null` removes it.
   */
  z.object({ kind: z.literal("report_movement"), txnId: z.string(), report: z.enum(["sent", "received"]).nullable(), userStatement: statement }),
  z.object({ kind: z.literal("fx_amount"), txnId: z.string(), baseAmount: amount, note: z.string().default(""), userStatement: statement }),
  z.object({ kind: z.literal("duplicate"), txnId: z.string(), decision: z.enum(["keep", "exclude"]), userStatement: statement }),
  z.object({ kind: z.literal("confirm_date"), txnId: z.string(), userStatement: statement }),
  z.object({ kind: z.literal("not_shared"), txnId: z.string(), userStatement: statement }),
  z.object({
    kind: z.literal("shared_expense"),
    /** Label for referring to this expense in later decisions (reimbursements, settlements). */
    ref: z.string().trim().min(1),
    /** The transaction the user paid. Omit (null) when someone else paid. */
    txnId: z.string().nullable().default(null),
    date: isoDate.nullable().default(null),
    description: z.string().nullable().default(null),
    categoryId: z.string(),
    paidBy: z.string().default("you"),
    /** Required when someone else paid (there is no transaction to take it from). */
    total: amount.nullable().default(null),
    split: z.object({
      /** personal_share: the user stated their final share — it is never divided again. */
      method: z.enum(["equal", "exact", "percentage", "weights", "personal_share"]),
      others: z.array(z.string().trim().min(1)).min(1),
      /** exact: amounts (you first); percentage: percents such as "33.34" (you first); weights: integers (you first). */
      values: z.array(z.string()).default([]),
      personalShare: amount.nullable().default(null),
    }),
    userStatement: statement,
  }),
  z.object({
    kind: z.literal("reimbursement"),
    txnId: z.string(),
    allocations: z.array(z.object({ expense: expenseRef, participant: z.string(), amount })).min(1),
    userStatement: statement,
  }),
  z.object({
    kind: z.literal("settlement"),
    expense: expenseRef,
    participant: z.string(),
    settlement: z.enum(["collected", "paid", "waived"]),
    amount,
    date: isoDate,
    txnId: z.string().nullable().default(null),
    note: z.string().nullable().default(null),
    userStatement: statement,
  }),
  z.object({
    kind: z.literal("manual_entry"),
    accountId: z.string(),
    date: isoDate,
    description: z.string().trim().min(1),
    direction: z.enum(["money_out", "money_in"]),
    amount,
    currency: currency.nullable().default(null),
    classification: classificationInput.nullable().default(null),
    /** For a foreign-currency manual entry: the base-currency amount the user confirmed. */
    baseAmount: amount.nullable().default(null),
    /** Where the user's information came from, e.g. "receipt-2026-09-14.txt line 3" or "user message". */
    evidence: z.string().trim().min(1),
    note: z.string().nullable().default(null),
    /** Required when a transaction with the same amount exists within 3 days on any account (the user confirmed it is a separate payment). */
    notDuplicateConfirmed: z.boolean().default(false),
    /** "assigned": the user did not give the payment date; `date` is an accounting date assigned on their instruction (e.g. month-end), never presented as a verified transaction date. */
    dateBasis: z.enum(["actual", "assigned"]).default("actual"),
    userStatement: statement,
  }),
  z.object({
    kind: z.literal("link_fee"),
    /** The fee transaction. */
    txnId: z.string(),
    /** The purchase it was charged for; the fee then follows that purchase's category. */
    purchaseTxnId: z.string(),
    userStatement: statement,
  }),
  z.object({
    kind: z.literal("consolidate"),
    /** Two or more transactions in the same open month that the user wants recorded as one. */
    txnIds: z.array(z.string()).min(2),
    description: z.string().trim().min(1),
    accountId: z.string().nullable().default(null),
    date: isoDate.nullable().default(null),
    classification: classificationInput,
    /** Must be true: consolidation is never done without the user's explicit authorisation. */
    confirmConsolidation: z.literal(true),
    userStatement: statement,
  }),
  z.object({ kind: z.literal("remove_consolidation"), txnId: z.string(), userStatement: statement }),
  z.object({
    kind: z.literal("update_policy"),
    cashPolicy: z.enum(["withdrawal_expense", "cash_wallet"]).optional(),
    sharedHousing: z.boolean().optional(),
    sharedExpenseQuestionThreshold: amount.nullable().optional(),
    /** Replace the user's list of housing expenses ([] = none). */
    housingExpenses: z.array(z.string().trim().min(1)).optional(),
    userStatement: statement,
  }),
  z.object({ kind: z.literal("remove_shared_expense"), expense: expenseRef, userStatement: statement }),
  z.object({ kind: z.literal("remove_manual_entry"), txnId: z.string(), userStatement: statement }),
  /** Edit a manual entry in an open month (same ID, so its decisions are kept). Direction and month cannot change. */
  z.object({
    kind: z.literal("edit_manual_entry"),
    txnId: z.string(),
    date: isoDate.optional(),
    description: z.string().trim().min(1).optional(),
    amount: amount.optional(),
    note: z.string().nullable().optional(),
    userStatement: statement,
  }),
  z.object({ kind: z.literal("clear_correction"), txnId: z.string(), userStatement: statement }),
  z.object({ kind: z.literal("no_activity"), accountId: z.string(), userStatement: statement }),
  z.object({ kind: z.literal("add_account"), account: accountInput, userStatement: statement }),
  z.object({ kind: z.literal("add_income_source"), source: incomeSourceInput, userStatement: statement }),
  z.object({ kind: z.literal("add_rule"), rule: ruleInput }),
  z.object({ kind: z.literal("archive_rule"), ruleId: z.string(), userStatement: statement }),
  z.object({ kind: z.literal("category"), operation: categoryOp }),
]);

export const decisionsInput = z.object({ decisions: z.array(decisionInput).min(1) });

export const clarificationsInput = z.object({
  answers: z
    .array(
      z.object({
        id: z.string(),
        answer: statement,
        /** Housing question: the user's confirmed final personal housing total for the month ("0.00" if none). */
        finalPersonalHousing: amount.nullable().default(null),
      }),
    )
    .default([]),
  /** Extra questions raised from the documents (interpreter questions); each must later be answered. */
  add: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]+$/), question: z.string().trim().min(1), txnIds: z.array(z.string()).default([]) })).default([]),
});

export type OnboardingInput = z.infer<typeof onboardingInput>;
export type InterpretedDocument = z.infer<typeof interpretedDocument>;
export type SuggestionsInput = z.infer<typeof suggestionsInput>;
export type DecisionInput = z.infer<typeof decisionInput>;
export type ClarificationsInput = z.infer<typeof clarificationsInput>;
export type RuleInput = z.infer<typeof ruleInput>;
export type CategoryOp = z.infer<typeof categoryOp>;

/** Parse with a schema and throw a readable error listing every problem. */
export function parseInput<T extends z.ZodType>(schema: T, data: unknown, what: string): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw new Error(`Invalid ${what}:\n${z.prettifyError(result.error)}`);
  return result.data;
}
