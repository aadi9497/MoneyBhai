import { formatMoney, money, parseDecimalAmount } from "@/lib/money";
import type { TransactionType } from "@/lib/finance/types";

export const fmt = (minor: number, currency: string) => formatMoney(money(minor, currency));

export function fmtMonth(month: string, style: "long" | "short" = "long"): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: style, year: "numeric", timeZone: "UTC" });
}

export function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** Parse a user-typed amount into minor units (positive), or return an error message. */
export function parseAmountInput(text: string, currency: string): { ok: true; minor: number } | { ok: false; error: string } {
  const result = parseDecimalAmount(text, currency);
  if (!result.ok) return { ok: false, error: result.error };
  if (result.amountMinor < 0) return { ok: false, error: "Enter a positive amount." };
  return { ok: true, minor: result.amountMinor };
}

export const TYPE_LABELS: Record<TransactionType, string> = {
  personal_expense: "Personal expense",
  shared_expense: "Shared expense",
  merchant_refund: "Merchant refund",
  income: "Income",
  money_sent: "Money sent",
  money_received: "Money received",
  reimbursement: "Reimbursement",
  cashback_reward: "Cashback / reward",
  credit_card_repayment: "Card repayment",
  internal_transfer: "Internal transfer",
  investment: "Investment",
  international_self_transfer: "International self-transfer",
  loan_principal: "Loan principal",
  loan_interest_fees: "Loan interest & fees",
  cash_withdrawal: "Cash withdrawal",
  excluded: "Excluded",
  informational: "Informational",
  pending: "Needs review",
};

/** Types a user can choose when correcting (shared expenses are created through the split form). */
export const CHOOSABLE_TYPES: TransactionType[] = [
  "personal_expense",
  "merchant_refund",
  "income",
  "money_sent",
  "money_received",
  "cashback_reward",
  "credit_card_repayment",
  "internal_transfer",
  "investment",
  "international_self_transfer",
  "loan_principal",
  "loan_interest_fees",
  "cash_withdrawal",
  "informational",
  "excluded",
];

export const MONTH_STATUS_LABEL = {
  not_started: "Not started",
  review_required: "Review required",
  ready_for_approval: "Ready for approval",
  approved: "Approved & closed",
  reopened: "Reopened",
} as const;
