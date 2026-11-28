/**
 * Shared expenses, receivables, payables and settlements (spec §15).
 * Deterministic: shares always sum exactly to the total.
 */
import { allocateByWeights, money } from "@/lib/money";
import type { Participant, Settlement, SharedExpense, SplitMethod } from "./types";

export const YOU = "you";

export interface SplitInput {
  method: SplitMethod;
  totalMinor: number;
  currency: string;
  /** Other people involved (never includes the user). */
  others: string[];
  /** exact: minor units per person; percentage: basis points (10000 = 100%); weights: integers. Index 0 = you, then `others` in order. */
  values?: number[];
}

export interface SplitResult {
  userShareMinor: number;
  participants: Participant[];
}

export class SplitError extends Error {}

export function computeSplit(input: SplitInput): SplitResult {
  const names = input.others.map((n) => n.trim());
  if (names.length === 0) throw new SplitError("Add at least one other person to share the expense with.");
  if (names.some((n) => !n)) throw new SplitError("Every participant needs a name.");
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length || names.some((n) => n.toLowerCase() === YOU)) {
    throw new SplitError("Participant names must be unique.");
  }
  if (!Number.isSafeInteger(input.totalMinor) || input.totalMinor <= 0) throw new SplitError("The total must be a positive amount.");
  const count = names.length + 1;
  const total = money(input.totalMinor, input.currency);
  let shares: number[];

  switch (input.method) {
    case "equal":
      shares = allocateByWeights(total, Array.from({ length: count }, () => 1)).map((m) => m.amountMinor);
      break;
    case "exact": {
      const values = input.values ?? [];
      if (values.length !== count || values.some((v) => !Number.isSafeInteger(v) || v < 0)) {
        throw new SplitError("Enter an amount for every person.");
      }
      const sum = values.reduce((a, b) => a + b, 0);
      if (sum !== input.totalMinor) throw new SplitError(`Shares add up to ${sum} but the total is ${input.totalMinor} (minor units).`);
      shares = values;
      break;
    }
    case "percentage": {
      const values = input.values ?? [];
      if (values.length !== count || values.reduce((a, b) => a + b, 0) !== 10_000) {
        throw new SplitError("Percentages must add up to exactly 100%.");
      }
      shares = allocateByWeights(total, values).map((m) => m.amountMinor);
      break;
    }
    case "weights": {
      const values = input.values ?? [];
      if (values.length !== count) throw new SplitError("Enter a weight for every person.");
      shares = allocateByWeights(total, values).map((m) => m.amountMinor);
      break;
    }
  }

  return {
    userShareMinor: shares[0],
    participants: names.map((name, i) => ({ name, shareMinor: shares[i + 1] })),
  };
}

export interface Obligation {
  sharedExpenseId: string;
  description: string;
  date: string;
  currency: string;
  participant: string;
  /** "receivable": participant owes the user. "payable": the user owes the participant. */
  direction: "receivable" | "payable";
  originalMinor: number;
  settledMinor: number;
  waivedMinor: number;
  outstandingMinor: number;
  status: "open" | "partially_settled" | "settled" | "waived";
}

/** Every receivable and payable implied by shared expenses, net of settlements and waivers. */
export function obligations(sharedExpenses: readonly SharedExpense[], settlements: readonly Settlement[]): Obligation[] {
  const result: Obligation[] = [];
  for (const expense of sharedExpenses) {
    const rows: { participant: string; direction: Obligation["direction"]; amount: number }[] =
      expense.paidBy === YOU
        ? expense.participants.map((p) => ({ participant: p.name, direction: "receivable" as const, amount: p.shareMinor }))
        : [{ participant: expense.paidBy, direction: "payable" as const, amount: expense.userShareMinor }];

    for (const row of rows) {
      if (row.amount === 0) continue;
      const related = settlements.filter((s) => s.sharedExpenseId === expense.id && s.participant === row.participant);
      const settledMinor = related.filter((s) => s.kind !== "waived").reduce((a, s) => a + s.amountMinor, 0);
      const waivedMinor = related.filter((s) => s.kind === "waived").reduce((a, s) => a + s.amountMinor, 0);
      const outstandingMinor = row.amount - settledMinor - waivedMinor;
      result.push({
        sharedExpenseId: expense.id,
        description: expense.description,
        date: expense.date,
        currency: expense.currency,
        participant: row.participant,
        direction: row.direction,
        originalMinor: row.amount,
        settledMinor,
        waivedMinor,
        outstandingMinor,
        status:
          outstandingMinor > 0
            ? settledMinor + waivedMinor > 0
              ? "partially_settled"
              : "open"
            : waivedMinor > 0 && settledMinor < row.amount
              ? "waived"
              : "settled",
      });
    }
  }
  return result;
}

export function outstandingTotals(list: readonly Obligation[], currency: string) {
  const inCurrency = list.filter((o) => o.currency === currency);
  return {
    receivablesMinor: inCurrency.filter((o) => o.direction === "receivable").reduce((a, o) => a + Math.max(o.outstandingMinor, 0), 0),
    payablesMinor: inCurrency.filter((o) => o.direction === "payable").reduce((a, o) => a + Math.max(o.outstandingMinor, 0), 0),
  };
}

/** Reminder eligibility (spec §15): only receivables with money still outstanding. */
export const isReminderEligible = (o: Obligation) => o.direction === "receivable" && o.outstandingMinor > 0;
