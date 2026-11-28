/**
 * MANDATORY FINANCIAL ACCEPTANCE TEST — spec §27.
 * Runs the synthetic fixture through the same parsing, import and
 * reconciliation code the app uses, applying the user decisions recorded in
 * fixtures/synthetic/acceptance/expected-results.json.
 */
import { describe, expect, it } from "vitest";
import {
  answerMonthQuestion,
  applyReimbursement,
  approveMonth,
  createSharedExpense,
  setHousingShare,
} from "@/lib/finance/actions";
import { buildMonthView, MONTH_QUESTIONS, profileObligations } from "@/lib/finance/reconcile";
import { acceptanceProfileState } from "@/lib/finance/state";
import type { ProfileState } from "@/lib/finance/types";
import { acceptanceExpectedSchema } from "@/lib/fixtures/schema";
import { FIXED_NOW, importFixture, readFixture, txnBy } from "./helpers";

const expected = acceptanceExpectedSchema.parse(JSON.parse(readFixture("acceptance/expected-results.json")));
const MONTH = expected.month;

async function importBoth(state: ProfileState) {
  state = (await importFixture(state, "acceptance/acceptance-checking-2026-06.csv", "acc-checking")).state;
  return (await importFixture(state, "acceptance/acceptance-card-2026-06.csv", "acc-card")).state;
}

/** Apply exactly the user decisions from expected-results.json. */
function applyDecisions(state: ProfileState): ProfileState {
  const restaurant = txnBy(state, "TANDOORI NIGHTS");
  state = createSharedExpense(state, {
    txnId: restaurant.id,
    date: restaurant.txnDate,
    description: "Team dinner",
    categoryId: "food",
    paidBy: "you",
    split: { method: "exact", totalMinor: 18_000, currency: "USD", others: ["Priya Shah", "Jordan Lee"], values: [6_000, 6_000, 6_000] },
    now: FIXED_NOW,
  });
  const shared = state.sharedExpenses[0];
  state = applyReimbursement(state, txnBy(state, "SWIFTPAY FROM PRIYA SHAH").id, [
    { sharedExpenseId: shared.id, participant: "Priya Shah", amountMinor: 6_000 },
  ]);
  state = setHousingShare(state, txnBy(state, "MAPLE COURT APTS RENT ACH").id, 100_000);
  for (const q of MONTH_QUESTIONS) state = answerMonthQuestion(state, MONTH, q.id, { answer: "no", note: null });
  return state;
}

function assertExpectedTotals(state: ProfileState) {
  const view = buildMonthView(state, MONTH);
  const totals = view.officialTotals ?? view.draftTotals;
  const e = expected.expected;
  for (const [category, amount] of Object.entries(e.categoryExpensesMinor)) {
    expect(totals.expensesByCategory[category] ?? 0, `category ${category}`).toBe(amount);
  }
  expect(totals.expensesMinor).toBe(e.totalExpensesMinor);
  expect(totals.incomeMinor).toBe(e.totalIncomeMinor);
  expect(totals.netSavingsMinor).toBe(e.netSavingsMinor);
  expect(totals.savingsRatePercent).toBe(e.savingsRatePercent);
  expect(totals.investmentsMinor).toBe(e.investmentContributionsMinor);
  const owed = profileObligations(state);
  expect(owed.receivablesMinor).toBe(e.outstandingReceivablesMinor);
  expect(owed.payablesMinor).toBe(e.outstandingPayablesMinor);
  return view;
}

describe("Mandatory financial acceptance test (spec §27)", () => {
  it("classifies the clear transactions automatically and asks about the rest", async () => {
    const state = await importBoth(acceptanceProfileState());
    const view = buildMonthView(state, MONTH);
    expect(view.transactions).toHaveLength(9);
    expect(view.status).toBe("review_required");
    const kinds = view.issues.map((i) => i.kind).sort();
    // restaurant ≥ threshold, unknown P2P credit, shared-housing rent, four month-end questions
    expect(kinds).toEqual(["classify", "housing_share", "question", "question", "question", "question", "shared_suggestion"]);
    const type = (d: string) => view.transactions.find((v) => v.txn.description === d)!.effectiveType;
    expect(type("NORTHWIND DATA LLC PAYROLL")).toBe("income");
    expect(type("BRIGHTVEST BROKERAGE ACH")).toBe("investment");
    expect(type("RWDS CARD PAYMENT - THANK YOU")).toBe("credit_card_repayment");
    expect(type("PAYMENT RECEIVED - THANK YOU")).toBe("credit_card_repayment");
    expect(type("GREENLEAF GROCERS #212 REFUND")).toBe("merchant_refund");
    expect(approveMonthSafely(state)).toMatch(/Resolve 7 review items/);
  });

  it("reconciles to the expected figures after the user's decisions", async () => {
    const state = applyDecisions(await importBoth(acceptanceProfileState()));
    const view = assertExpectedTotals(state);
    expect(view.ready).toBe(true);
    expect(view.status).toBe("ready_for_approval");

    // Credit card repayment contributes zero spending on both sides.
    for (const v of view.transactions.filter((t) => t.effectiveType === "credit_card_repayment")) {
      expect(v.contribution.expenseMinor).toBe(0);
      expect(v.contribution.incomeMinor).toBe(0);
    }
    // Reimbursement: zero income, no second reduction of expenses.
    const reimbursement = view.transactions.find((v) => v.effectiveType === "reimbursement")!;
    expect(reimbursement.contribution.incomeMinor).toBe(0);
    expect(reimbursement.contribution.expenseMinor).toBe(0);
  });

  it("keeps the same figures after approval, in the approved ledger snapshot", async () => {
    let state = applyDecisions(await importBoth(acceptanceProfileState()));
    state = approveMonth(state, MONTH, null, FIXED_NOW);
    const view = assertExpectedTotals(state);
    expect(view.status).toBe("approved");
    expect(view.approved!.version).toBe(1);
    const entries = view.approved!.entries;
    expect(entries.reduce((a, e) => a + e.expenseMinor, 0)).toBe(expected.expected.totalExpensesMinor);
    expect(entries.reduce((a, e) => a + e.incomeMinor, 0)).toBe(expected.expected.totalIncomeMinor);
  });

  it("re-importing the same statements does not change any figure", async () => {
    let state = applyDecisions(await importBoth(acceptanceProfileState()));
    const before = state.transactions.length;
    const again = await importFixture(state, "acceptance/acceptance-checking-2026-06.csv", "acc-checking");
    expect(again.alreadyImported).toBe(true);
    state = again.state;
    // Same rows inside a different file (different fingerprint) are still recognised.
    const copy = await importFixture(state, "acceptance/acceptance-card-2026-06.csv", "acc-card");
    expect(copy.alreadyImported).toBe(true);
    expect(state.transactions).toHaveLength(before);
    assertExpectedTotals(state);
  });

  it("re-importing after approval does not change the approved month", async () => {
    let state = approveMonth(applyDecisions(await importBoth(acceptanceProfileState())), MONTH, null, FIXED_NOW);
    const text = readFixture("acceptance/acceptance-card-2026-06.csv") + "\n";
    const { importText } = await import("./helpers");
    const outcome = await importText(state, text, "card-copy.csv", "acc-card");
    expect(outcome.imported).toBe(0);
    state = outcome.state;
    assertExpectedTotals(state);
  });
});

function approveMonthSafely(state: ProfileState): string {
  try {
    approveMonth(state, MONTH);
    return "approved";
  } catch (error) {
    return (error as Error).message;
  }
}
