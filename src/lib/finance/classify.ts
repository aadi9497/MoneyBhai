/**
 * Deterministic classification with the precedence required by spec §11:
 *
 *   1. Explicit transaction correction
 *   2. Approved monthly adjustment
 *   2b. Classification from the user's own historical workbook (Phase 2)
 *   3. Approved permanent user rule
 *   4. Approved profile accounting policy
 *   5. Known merchant rule / learned classification
 *   6. Optional AI recommendation (no provider configured → skipped)
 *   7. Pending clarification
 *
 * Every result carries the source and a human-readable reason.
 */
import { monthKey } from "@/lib/dates";
import type {
  Account,
  Classification,
  ClassificationSuggestion,
  Correction,
  FinancialRule,
  MonthlyAdjustment,
  Profile,
  SourceTransaction,
} from "./types";

export interface ClassificationContext {
  profile: Profile;
  accounts: readonly Account[];
  corrections: Readonly<Record<string, Correction>>;
  monthlyAdjustments: readonly MonthlyAdjustment[];
  rules: readonly FinancialRule[];
  /** Approved merchant → category history learned from closed months. */
  learned?: ReadonlyMap<string, string>;
  /** Provisional interpreter (e.g. LLM) suggestions by transaction ID — precedence 6. */
  suggestions?: Readonly<Record<string, ClassificationSuggestion>>;
  /** Categories that may be proposed automatically (not archived). Undefined = all. */
  activeCategoryIds?: ReadonlySet<string>;
}

const fromCorrection = (c: Correction, source: Classification["source"], ruleId: string | null, reason: string): Classification => ({
  type: c.type,
  categoryId: c.categoryId,
  incomeSourceId: c.incomeSourceId,
  source,
  ruleId,
  reason,
});

const pending = (reason: string): Classification => ({
  type: "pending",
  categoryId: null,
  incomeSourceId: null,
  source: "pending",
  ruleId: null,
  reason,
});

export function ruleMatches(rule: FinancialRule, txn: SourceTransaction): boolean {
  const c = rule.conditions;
  if (!rule.active) return false;
  if (monthKey(txn.txnDate) < rule.effectiveFrom) return false;
  if (c.merchantEquals && c.merchantEquals !== txn.merchant) return false;
  if (c.descriptionContains && !txn.description.toUpperCase().includes(c.descriptionContains.toUpperCase())) return false;
  if (c.direction && (c.direction === "money_in") !== txn.amountMinor > 0) return false;
  if (c.accountId && c.accountId !== txn.accountId) return false;
  return Boolean(c.merchantEquals || c.descriptionContains || c.direction || c.accountId);
}

// ---------------------------------------------------------------------------
// Known merchants (built-in, transparent keyword table)
// ---------------------------------------------------------------------------

/**
 * Generic, industry-wide words only — never a particular person's merchants.
 * Matched as whole words (a plural or "-y" ending allowed), so "RENT" does not
 * match "CURRENT" or "PARENT". Precedence 6: every user correction, rule or
 * policy overrides it, and a category the user archived is never proposed.
 */
export const MERCHANT_KEYWORDS: readonly { category: string; keywords: string[] }[] = [
  { category: "rent", keywords: ["RENT", "APTS", "APARTMENT", "POWER & LIGHT", "ELECTRIC", "ELECTRICITY", "INTERNET", "WATER", "GAS UTILITY", "MORTGAGE"] },
  { category: "household", keywords: ["GROCER", "SUPERMARKET", "MARKET"] },
  { category: "food", keywords: ["CAFE", "COFFEE", "RESTAURANT", "NOODLE", "TANDOORI", "PIZZA", "BURGER", "BAKERY", "DINER"] },
  { category: "transport", keywords: ["METRO", "TRANSIT", "TAXI", "FUEL", "PETROL", "GASOLINE", "DIESEL", "GAS STATION", "PARKING", "AIRLINE", "RAIL"] },
  { category: "shopping", keywords: ["ELECTRONICS", "APPAREL", "FASHION", "BOOKSTORE"] },
  { category: "miscellaneous", keywords: ["GYM", "PHARMACY", "HOTEL", "MUSEUM", "TOURS", "MOBILE BILL", "CINEMA"] },
];

/** Fictional merchants of the synthetic demo data. Used only for demo profiles, never for a personal workspace. */
export const DEMO_MERCHANT_KEYWORDS: readonly { category: string; keywords: string[] }[] = [
  { category: "rent", keywords: ["FIBERLINK"] },
  { category: "household", keywords: ["MERCADO", "HOMEWORKS"] },
  { category: "food", keywords: ["TASCA", "BEAN THERE"] },
  { category: "transport", keywords: ["CITYRIDE"] },
  { category: "shopping", keywords: ["THREADS"] },
  { category: "miscellaneous", keywords: ["STREAMFLIX", "CLOUDBOX"] },
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordMatchers = (table: typeof MERCHANT_KEYWORDS) =>
  table.map(({ category, keywords }) => ({ category, re: new RegExp(`(?<![A-Z0-9])(?:${keywords.map(escape).join("|")})(?:S|ES|Y|IES)?(?![A-Z0-9])`) }));
const GENERIC_MATCHERS = wordMatchers(MERCHANT_KEYWORDS);
const DEMO_MATCHERS = wordMatchers(DEMO_MERCHANT_KEYWORDS);

export function knownMerchantCategory(merchant: string, options: { demo?: boolean; activeCategoryIds?: ReadonlySet<string> } = {}): string | null {
  const m = merchant.toUpperCase();
  for (const { category, re } of options.demo ? [...GENERIC_MATCHERS, ...DEMO_MATCHERS] : GENERIC_MATCHERS) {
    if (re.test(m) && (!options.activeCategoryIds || options.activeCategoryIds.has(category))) return category;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Profile accounting policies (built-in defaults; transparent and explainable)
// ---------------------------------------------------------------------------

/**
 * The other account named in a transfer description by a masked number whose
 * last four digits match one of the user's configured accounts. Common masks:
 * XX1234, XXXX1234, x1234, *1234, ****1234, ...1234, …1234, "ending 1234".
 */
function ownAccountByLast4(accounts: readonly Account[], description: string): Account | undefined {
  const d = description.toUpperCase();
  const re = /(?:X{1,}|\*{1,}|\.{3}|…|ENDING(?: IN)?\s*|A\/C\s*(?:NO\.?\s*)?X*)\s?(\d{4})(?!\d)/g;
  for (const m of d.matchAll(re)) {
    const found = accounts.find((a) => a.last4 === m[1]);
    if (found) return found;
  }
  return undefined;
}

const RETURNED_INVESTMENT = "Money returned from an investment — is it your own invested money coming back (an investment withdrawal, not income), investment income such as dividends, interest or gains, or something else?";

function profilePolicy(txn: SourceTransaction, ctx: ClassificationContext): Classification | null {
  const d = txn.description.toUpperCase();
  const inflow = txn.amountMinor > 0;
  const account = ctx.accounts.find((a) => a.id === txn.accountId);
  const policy = (type: Classification["type"], reason: string, categoryId: string | null = null, incomeSourceId: string | null = null): Classification => ({
    type,
    categoryId,
    incomeSourceId,
    source: "profile_policy",
    ruleId: null,
    reason,
  });

  // Credit card repayments — both the bank debit and the card credit.
  if (/PAYMENT RECEIVED|CARD PAYMENT|PAYMENT - THANK YOU|AUTOPAY PAYMENT/.test(d) && (account?.kind === "credit_card" || /CARD/.test(d))) {
    return policy("credit_card_repayment", "Credit card repayment — a transfer, not additional spending.");
  }

  // Money to or from the user's own investment account is an investment movement, not a plain transfer.
  const own = ownAccountByLast4(ctx.accounts, d);
  if (own && own.id !== txn.accountId && own.kind === "investment") {
    if (!inflow) return policy("investment", `Contribution to your investment account “${own.alias}” — tracked separately from expenses.`);
    const source = ctx.profile.incomeSources.find((s) => s.keywords.some((k) => k && d.includes(k.toUpperCase())));
    if (source) return policy("income", `Matches your income source “${source.name}”.`, null, source.id);
    return pending(RETURNED_INVESTMENT);
  }

  // Transfers to or from the user's own accounts, identified by last four digits.
  if (own && own.id !== txn.accountId) {
    const international = own.currency !== (account?.currency ?? own.currency) || own.kind === "forex_card";
    return policy(
      international ? "international_self_transfer" : "internal_transfer",
      `Transfer ${inflow ? "from" : "to"} your own account “${own.alias}” — neither income nor expense.`,
    );
  }
  if (account?.kind === "forex_card" && inflow && /LOAD|AUFLADUNG|TOP ?UP/.test(d)) {
    return policy("international_self_transfer", "Top-up of your own travel card — a transfer, not income.");
  }
  if (/\bTRANSFER (TO|FROM)\b/.test(d)) return pending("Transfer to or from an account that is not configured. Is it your own account?");

  // Investments
  if (!inflow && /BROKERAGE|INVESTMENT|MUTUAL FUND|RETIREMENT|\bSIP\b/.test(d)) {
    return policy("investment", "Contribution to an investment account — tracked separately from expenses.");
  }

  // Income — only user-designated sources.
  if (inflow) {
    const source = ctx.profile.incomeSources.find((s) => s.keywords.some((k) => k && d.includes(k.toUpperCase())));
    if (source) return policy("income", `Matches your income source “${source.name}”.`, null, source.id);
  }

  // Money coming back from investments needs the user: returned capital, investment income, or something else.
  if (inflow && /BROKERAGE|INVESTMENT|MUTUAL FUND|REDEMPTION|REDEEM|\bSIP\b|DIVIDEND|RETIREMENT|PROVIDENT FUND|SECURITIES|MATURITY/.test(d)) return pending(RETURNED_INVESTMENT);

  // Credit-balance refunds: a card or account returning its own credit balance (usually to your bank) — not a merchant refund.
  if (/CREDIT BALANCE|BALANCE REFUND|EXCESS PAYMENT|OVERPAYMENT|REFUND OF EXCESS/.test(d)) {
    return pending(`Credit-balance refund — money ${inflow ? "returned from" : "paid out of"} a card or account balance, usually between your own accounts (a transfer), not a merchant refund. Confirm which accounts it moved between.`);
  }

  // Cash withdrawals follow the profile's approved cash policy.
  if (!inflow && /ATM WITHDRAWAL|CASH WITHDRAWAL/.test(d)) {
    return ctx.profile.cashPolicy === "withdrawal_expense"
      ? policy("cash_withdrawal", "Cash withdrawal counted as Miscellaneous spending (withdrawal-based cash policy).", "miscellaneous")
      : policy("cash_withdrawal", "Cash withdrawal moved to your cash wallet (cash-wallet policy); cash purchases count as expenses.");
  }

  // Fees
  if (!inflow && /\bFEE\b|FOREIGN TRANSACTION|SERVICE CHARGE/.test(d)) {
    return policy("personal_expense", "Bank or card fee — Miscellaneous unless you assign it to a purpose.", "miscellaneous");
  }

  // Rewards and cashback are tracked separately by default.
  if (inflow && /CASH ?BACK|REWARD|PROMO|STATEMENT CREDIT|OFFER CREDIT|POINTS REDEMPTION|BONUS CREDIT|LOYALTY/.test(d)) {
    return policy("cashback_reward", "Cashback, reward or promotional credit — tracked separately; it does not reduce spending unless you decide it refunds a specific purchase.");
  }

  // Merchant refunds: a credit from a known merchant described as a refund.
  if (inflow && /REFUND|REVERSAL|RETURN/.test(d)) {
    const learnedCat = ctx.learned?.get(txn.merchant);
    const category = (learnedCat && (!ctx.activeCategoryIds || ctx.activeCategoryIds.has(learnedCat)) ? learnedCat : null) ?? knownMerchantCategory(txn.merchant, { demo: ctx.profile.isDemo, activeCategoryIds: ctx.activeCategoryIds });
    if (category) return policy("merchant_refund", "Merchant refund — recorded as a negative expense in the original category.", category);
    return pending("Looks like a refund, but the merchant's category is unknown.");
  }

  // Person-to-person payments: purpose cannot be inferred from the name or platform.
  if (/SWIFTPAY|ZELLE|VENMO|PAYPAL|UPI|P2P|SEND MONEY/.test(d)) {
    return pending(inflow ? "Money received from a person — is it a reimbursement, income, a gift or a loan?" : "Money sent to a person — what was it for?");
  }

  if (inflow && /INTEREST/.test(d)) return pending("Interest credit — confirm whether to treat it as income.");
  return null;
}

/** Classify one transaction. Pure function of the transaction and context. */
export function classifyTransaction(txn: SourceTransaction, ctx: ClassificationContext): Classification {
  // 1. Explicit transaction correction
  const correction = ctx.corrections[txn.id];
  // The user's own reason is kept with the decision (never replaced by generic wording).
  if (correction) return fromCorrection(correction, "correction", null, correction.note ? `${correction.type === "excluded" ? "Excluded by you" : "Your correction"}: ${correction.note}` : "Your correction for this transaction.");

  // 2. Approved monthly adjustment
  const month = monthKey(txn.txnDate);
  const adjustment = ctx.monthlyAdjustments.find((a) => a.month === month && a.merchant === txn.merchant);
  if (adjustment) return fromCorrection(adjustment.correction, "monthly_adjustment", adjustment.id, `Your adjustment for ${txn.merchant} in ${month}.`);

  // 2b. The user's own classification from an imported historical workbook
  if (txn.hint) {
    return { type: txn.hint.type, categoryId: txn.hint.categoryId, incomeSourceId: null, source: "workbook", ruleId: null, reason: `Classified in your workbook (${txn.fileName ?? "workbook"}, row ${txn.rowRef ?? "?"}): “${txn.hint.label}”.` };
  }

  // 3. Approved permanent user rule (highest priority, then newest version)
  const rule = [...ctx.rules]
    .filter((r) => ruleMatches(r, txn))
    .sort((a, b) => b.priority - a.priority || b.version - a.version || b.updatedAt.localeCompare(a.updatedAt))[0];
  if (rule) return fromCorrection(rule.action, "user_rule", rule.id, `Your rule “${rule.name}”.`);

  // 4. Profile accounting policy
  const policy = profilePolicy(txn, ctx);
  if (policy) return policy;

  // 5. Learned classification from approved history, then known merchants (purchases only)
  if (txn.amountMinor < 0) {
    const learned0 = ctx.learned?.get(txn.merchant);
    const learned = learned0 && (!ctx.activeCategoryIds || ctx.activeCategoryIds.has(learned0)) ? learned0 : null;
    if (learned) {
      return { type: "personal_expense", categoryId: learned, incomeSourceId: null, source: "merchant_rule", ruleId: null, reason: `Learned from your approved history for ${txn.merchant}.` };
    }
    const category = knownMerchantCategory(txn.merchant, { demo: ctx.profile.isDemo, activeCategoryIds: ctx.activeCategoryIds });
    if (category) {
      return { type: "personal_expense", categoryId: category, incomeSourceId: null, source: "merchant_rule", ruleId: null, reason: `Known merchant pattern for ${txn.merchant}.` };
    }
  }

  // 6. Optional interpreter recommendation (provisional until the user approves the month).
  const suggestion = ctx.suggestions?.[txn.id];
  if (suggestion) {
    return { type: suggestion.type, categoryId: suggestion.categoryId, incomeSourceId: suggestion.incomeSourceId, source: "ai_suggestion", ruleId: null, reason: `Suggested (${suggestion.confidence} confidence, ${suggestion.by}): ${suggestion.reason}` };
  }
  // 7. Pending clarification
  return pending(txn.amountMinor > 0 ? "Unrecognised incoming money — what is it?" : "Unrecognised merchant — choose a category.");
}
