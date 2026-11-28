import { describe, expect, it } from "vitest";
import {
  addManualTransaction,
  answerMonthQuestion,
  approveMonth,
  confirmNoActivity,
  correctTransaction,
  createSharedExpense,
  markNotShared,
  recordSettlement,
  reopenMonth,
  resolveDuplicate,
  setFxBaseAmount,
  setHousingShare,
  updateProfile,
} from "@/lib/finance/actions";
import { applyMapping, detectDateFormats, parseCsvText, suggestMapping } from "@/lib/finance/csv";
import { normaliseMerchant, sanitiseCellText } from "@/lib/finance/normalise";
import { buildMonthView, MONTH_QUESTIONS, profileObligations } from "@/lib/finance/reconcile";
import { computeSplit, isReminderEligible, obligations } from "@/lib/finance/shared";
import { acceptanceProfileState, CARD_MAPPING, CHECKING_MAPPING, demoProfileState } from "@/lib/finance/state";
import type { ProfileState } from "@/lib/finance/types";
import { importFixture, importText, txnBy } from "./helpers";

const CARD_HEADER = "Transaction Date,Posting Date,Description,Amount,Reference\n";
const card = (rows: string[]) => CARD_HEADER + rows.join("\n") + "\n";

async function cardState(rows: string[], fileName = "card.csv") {
  return (await importText(acceptanceProfileState(), card(rows), fileName, "acc-card", CARD_MAPPING)).state;
}

const answerAll = (state: ProfileState, month: string) =>
  MONTH_QUESTIONS.reduce((s, q) => answerMonthQuestion(s, month, q.id, { answer: "no", note: null }), state);

/** Resolve the checking-account coverage gap that single-account tests create. */
const coverChecking = (state: ProfileState, month: string) => confirmNoActivity(state, month, "acc-checking");

describe("CSV mapping", () => {
  it("suggests a debit/credit mapping and reads DD/MM/YYYY unambiguously", () => {
    const parsed = parseCsvText("Date,Description,Debit,Credit,Balance\n31/08/2026,RENT,\"1,000.00\",,500.00\n");
    const s = suggestMapping(parsed.rows);
    expect(s.mapping.amountMode).toBe("debit_credit");
    expect(s.dateFormatCandidates).toEqual(["DD/MM/YYYY"]);
  });

  it("reports ambiguous date formats instead of guessing", () => {
    expect(detectDateFormats(["03/04/2026", "05/06/2026"])).toEqual(["DD/MM/YYYY", "MM/DD/YYYY"]);
  });

  it("rejects invalid dates and amounts row by row", () => {
    const parsed = parseCsvText(card(["2026-02-30,,COFFEE,4.50,R1", "2026-06-01,,COFFEE,4.505,R2", "2026-06-02,,TEA,3.00,R3"]));
    const result = applyMapping(parsed.rows, CARD_MAPPING, "USD");
    expect(result.rows).toHaveLength(1);
    expect(result.errors.map((e) => e.rowRef)).toEqual([1, 2]);
  });

  it("flags a statement whose running balance does not reconcile", () => {
    const parsed = parseCsvText("Date,Description,Debit,Credit,Balance\n01/06/2026,A,10.00,,90.00\n02/06/2026,B,10.00,,75.00\n");
    expect(applyMapping(parsed.rows, CHECKING_MAPPING, "USD").balanceCheck).toBe("failed");
  });

  it("marks posting-date-only rows as date-uncertain", () => {
    const parsed = parseCsvText(card([",2026-06-03,COFFEE,4.50,R1"]));
    const [row] = applyMapping(parsed.rows, CARD_MAPPING, "USD").rows;
    expect(row).toMatchObject({ txnDate: "2026-06-03", dateUncertain: true });
  });
});

describe("Merchant normalisation", () => {
  it("strips store numbers, refunds and masked account numbers", () => {
    expect(normaliseMerchant("GREENLEAF GROCERS #212 REFUND")).toBe("GREENLEAF GROCERS");
    expect(normaliseMerchant("STREAMFLIX.COM")).toBe("STREAMFLIX");
    expect(normaliseMerchant("TRANSFER TO SAVINGS XX3307")).toBe("TRANSFER TO SAVINGS");
  });
  it("neutralises spreadsheet formulas", () => {
    expect(sanitiseCellText("=HYPERLINK(\"x\")")).toBe("'=HYPERLINK(\"x\")");
  });
});

describe("Deduplication", () => {
  it("keeps genuine identical purchases that have distinct statement references", async () => {
    const state = await cardState(["2026-06-14,2026-06-15,BEAN THERE CAFE,5.40,R1", "2026-06-14,2026-06-15,BEAN THERE CAFE,5.40,R2"]);
    expect(state.transactions).toHaveLength(2);
    expect(buildMonthView(state, "2026-06").issues.some((i) => i.kind === "duplicate")).toBe(false);
  });

  it("keeps identical rows without references but flags them for review", async () => {
    const state = await cardState(["2026-06-14,,BEAN THERE CAFE,5.40,", "2026-06-14,,BEAN THERE CAFE,5.40,"]);
    expect(state.transactions).toHaveLength(2);
    expect(buildMonthView(state, "2026-06").issues.filter((i) => i.kind === "duplicate")).toHaveLength(1);
  });

  it("skips rows already imported from an overlapping statement", async () => {
    let state = await cardState(["2026-06-01,2026-06-02,BEAN THERE CAFE,5.40,R1"]);
    const outcome = await importText(state, card(["2026-06-01,2026-06-02,BEAN THERE CAFE,5.40,R1", "2026-06-05,2026-06-06,LUCKY NOODLE BAR,22.00,R9"]), "overlap.csv", "acc-card", CARD_MAPPING);
    expect(outcome).toMatchObject({ imported: 1, skippedDuplicate: 1, alreadyImported: false });
    state = outcome.state;
    expect(state.transactions).toHaveLength(2);
  });

  it("excluding a duplicate removes its contribution", async () => {
    let state = await cardState(["2026-06-14,,BEAN THERE CAFE,5.40,", "2026-06-14,,BEAN THERE CAFE,5.40,"]);
    const issue = buildMonthView(state, "2026-06").issues.find((i) => i.kind === "duplicate")!;
    state = resolveDuplicate(state, issue.txnId!, "exclude");
    expect(buildMonthView(state, "2026-06").draftTotals.expensesMinor).toBe(540);
  });
});

describe("Rule precedence and correction scopes", () => {
  it("a one-time correction never becomes a permanent rule", async () => {
    let state = await cardState(["2026-06-01,,MYSTERY SHOP,20.00,R1", "2026-06-20,,MYSTERY SHOP,30.00,R2"]);
    const [first, second] = state.transactions;
    state = correctTransaction(state, first.id, { type: "personal_expense", categoryId: "shopping", incomeSourceId: null, note: null }, "this");
    expect(state.rules).toHaveLength(0);
    const view = buildMonthView(state, "2026-06");
    expect(view.transactions.find((v) => v.txn.id === second.id)!.effectiveType).toBe("pending");
  });

  it("a monthly adjustment applies to matching transactions in that month only", async () => {
    let state = await cardState(["2026-06-01,,MYSTERY SHOP,20.00,R1", "2026-06-20,,MYSTERY SHOP,30.00,R2", "2026-07-02,,MYSTERY SHOP,40.00,R3"]);
    state = correctTransaction(state, state.transactions[0].id, { type: "personal_expense", categoryId: "shopping", incomeSourceId: null, note: null }, "month");
    expect(buildMonthView(state, "2026-06").transactions.every((v) => v.classification.source === "monthly_adjustment")).toBe(true);
    expect(buildMonthView(state, "2026-07").transactions[0].effectiveType).toBe("pending");
  });

  it("a permanent rule applies to future months, and a correction still beats it", async () => {
    let state = await cardState(["2026-06-01,,MYSTERY SHOP,20.00,R1", "2026-07-02,,MYSTERY SHOP,40.00,R3", "2026-07-09,,MYSTERY SHOP,10.00,R4"]);
    state = correctTransaction(state, state.transactions[0].id, { type: "personal_expense", categoryId: "shopping", incomeSourceId: null, note: null }, "permanent");
    expect(state.rules).toHaveLength(1);
    state = correctTransaction(state, state.transactions[2].id, { type: "personal_expense", categoryId: "household", incomeSourceId: null, note: null }, "this");
    const july = buildMonthView(state, "2026-07").transactions;
    expect(july.map((v) => [v.classification.source, v.classification.categoryId])).toEqual([
      ["user_rule", "shopping"],
      ["correction", "household"],
    ]);
  });
});

describe("Monthly approval", () => {
  it("missing statement coverage blocks approval until confirmed", async () => {
    let state = answerAll(await cardState(["2026-06-01,,LUCKY NOODLE BAR,20.00,R1"]), "2026-06");
    expect(buildMonthView(state, "2026-06").issues.map((i) => i.kind)).toEqual(["coverage"]);
    expect(() => approveMonth(state, "2026-06")).toThrow(/Resolve 1 review item/);
    state = coverChecking(state, "2026-06");
    expect(buildMonthView(state, "2026-06").ready).toBe(true);
  });

  it("locks an approved month, and reopening keeps the approval history", async () => {
    let state = coverChecking(answerAll(await cardState(["2026-06-01,,LUCKY NOODLE BAR,20.00,R1"]), "2026-06"), "2026-06");
    state = approveMonth(state, "2026-06");
    const txn = state.transactions[0];
    expect(() => correctTransaction(state, txn.id, { type: "excluded", categoryId: null, incomeSourceId: null, note: null }, "this")).toThrow(/approved and closed/);
    const locked = await importText(state, card(["2026-06-03,,BEAN THERE CAFE,4.00,R7"]), "late.csv", "acc-card", CARD_MAPPING);
    expect(locked).toMatchObject({ imported: 0, skippedLockedMonth: 1, lockedMonths: ["2026-06"] });

    state = reopenMonth(state, "2026-06", "Found a missing receipt");
    expect(buildMonthView(state, "2026-06").status).toBe("reopened");
    state = correctTransaction(state, txn.id, { type: "personal_expense", categoryId: "household", incomeSourceId: null, note: null }, "this");
    state = approveMonth(state, "2026-06");
    const closure = state.closures["2026-06"];
    expect(closure.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(closure.versions[0].totals.expensesByCategory).toEqual({ food: 2000 });
    expect(closure.versions[1].totals.expensesByCategory).toEqual({ household: 2000 });
  });

  it("a rule created after approval never changes the approved month", async () => {
    let state = coverChecking(answerAll(await cardState(["2026-06-01,,LUCKY NOODLE BAR,20.00,R1", "2026-07-03,,LUCKY NOODLE BAR,25.00,R2"]), "2026-06"), "2026-06");
    state = approveMonth(state, "2026-06");
    const july = state.transactions.find((t) => t.txnDate.startsWith("2026-07"))!;
    state = correctTransaction(state, july.id, { type: "personal_expense", categoryId: "shopping", incomeSourceId: null, note: null }, "permanent");
    state = { ...state, rules: state.rules.map((r) => ({ ...r, effectiveFrom: "2026-01" })) };
    const june = buildMonthView(state, "2026-06");
    expect(june.transactions[0].contribution.categoryId).toBe("food");
    expect(june.officialTotals!.expensesByCategory).toEqual({ food: 2000 });
  });

  it("handles zero income and negative refund-only categories", async () => {
    const state = await cardState(["2026-06-05,,URBAN THREADS REFUND,-34.50,R1"]);
    const totals = buildMonthView(state, "2026-06").draftTotals;
    expect(totals.expensesByCategory).toEqual({ shopping: -3450 });
    expect(totals.expensesMinor).toBe(-3450);
    expect(totals.savingsRatePercent).toBeNull();
  });
});

describe("Currency", () => {
  it("never converts without a confirmed amount, and blocks approval until then", async () => {
    let state = demoProfileState();
    state = (await importFixture(state, "demo/travel-forex-card-2026-09.csv", "demo-travel")).state;
    const hotel = txnBy(state, "HOTEL ALFAMA LISBOA");
    let view = buildMonthView(state, "2026-09");
    expect(view.issues.some((i) => i.id === `fx_rate:${hotel.id}`)).toBe(true);
    expect(view.transactions.find((v) => v.txn.id === hotel.id)!.contribution.expenseMinor).toBe(0);
    state = setFxBaseAmount(state, hotel.id, 33_890, "Card statement: USD 338.90");
    view = buildMonthView(state, "2026-09");
    expect(view.issues.some((i) => i.id === `fx_rate:${hotel.id}`)).toBe(false);
    expect(view.transactions.find((v) => v.txn.id === hotel.id)!.contribution.expenseMinor).toBe(33_890);
  });
});

describe("Shared expenses and settlements", () => {
  it("splits evenly so shares sum exactly to the total", () => {
    const split = computeSplit({ method: "equal", totalMinor: 10_000, currency: "USD", others: ["A", "B"] });
    expect([split.userShareMinor, ...split.participants.map((p) => p.shareMinor)]).toEqual([3334, 3333, 3333]);
  });

  it("supports percentage splits and rejects exact splits that do not add up", () => {
    const split = computeSplit({ method: "percentage", totalMinor: 999, currency: "USD", others: ["A"], values: [3333, 6667] });
    expect(split.userShareMinor + split.participants[0].shareMinor).toBe(999);
    expect(() => computeSplit({ method: "exact", totalMinor: 1000, currency: "USD", others: ["A"], values: [500, 400] })).toThrow(/add up/);
  });

  it("partial and full settlements reduce receivables; overpayment is refused; waivers are not collections", async () => {
    let state = await cardState(["2026-06-10,,TANDOORI NIGHTS,90.00,R1"]);
    state = createSharedExpense(state, {
      txnId: state.transactions[0].id,
      date: "2026-06-10",
      description: "Dinner",
      categoryId: "food",
      paidBy: "you",
      split: { method: "equal", totalMinor: 9000, currency: "USD", others: ["Priya", "Jordan"] },
    });
    const id = state.sharedExpenses[0].id;
    state = recordSettlement(state, { sharedExpenseId: id, participant: "Priya", kind: "collected", amountMinor: 1000, date: "2026-06-11" });
    let list = obligations(state.sharedExpenses, state.settlements);
    expect(list.find((o) => o.participant === "Priya")).toMatchObject({ outstandingMinor: 2000, status: "partially_settled" });
    expect(() => recordSettlement(state, { sharedExpenseId: id, participant: "Priya", kind: "collected", amountMinor: 5000, date: "2026-06-12" })).toThrow(/more than the outstanding/);
    state = recordSettlement(state, { sharedExpenseId: id, participant: "Priya", kind: "collected", amountMinor: 2000, date: "2026-06-12" });
    state = recordSettlement(state, { sharedExpenseId: id, participant: "Jordan", kind: "waived", amountMinor: 3000, date: "2026-06-12" });
    list = obligations(state.sharedExpenses, state.settlements);
    expect(list.find((o) => o.participant === "Priya")).toMatchObject({ outstandingMinor: 0, status: "settled" });
    expect(list.find((o) => o.participant === "Jordan")).toMatchObject({ settledMinor: 0, waivedMinor: 3000, status: "waived" });
    expect(list.filter(isReminderEligible)).toHaveLength(0);
    // Only the personal share is spending.
    expect(buildMonthView(state, "2026-06").draftTotals.expensesMinor).toBe(3000);
  });

  it("when someone else pays, the user's share is an expense and a payable; settling it adds no expense", async () => {
    let state = coverChecking(acceptanceProfileState(), "2026-06");
    state = (await importText(state, card(["2026-06-01,,LUCKY NOODLE BAR,10.00,R1"]), "c.csv", "acc-card", CARD_MAPPING)).state;
    state = createSharedExpense(state, {
      txnId: null,
      date: "2026-06-15",
      description: "Concert tickets",
      categoryId: "miscellaneous",
      paidBy: "Priya",
      split: { method: "equal", totalMinor: 8000, currency: "USD", others: ["Priya"] },
    });
    expect(profileObligations(state)).toMatchObject({ payablesMinor: 4000, receivablesMinor: 0 });
    const before = buildMonthView(state, "2026-06").draftTotals.expensesMinor;
    expect(before).toBe(1000 + 4000);
    state = recordSettlement(state, { sharedExpenseId: state.sharedExpenses[0].id, participant: "Priya", kind: "paid", amountMinor: 4000, date: "2026-06-20" });
    expect(profileObligations(state).payablesMinor).toBe(0);
    expect(buildMonthView(state, "2026-06").draftTotals.expensesMinor).toBe(before);
  });
});

describe("Housing, cash policy and manual entries", () => {
  it("uses the confirmed personal share, never the full shared bill", async () => {
    let state = (await importFixture(acceptanceProfileState(), "acceptance/acceptance-checking-2026-06.csv", "acc-checking")).state;
    const rent = txnBy(state, "MAPLE COURT APTS RENT ACH");
    expect(buildMonthView(state, "2026-06").transactions.find((v) => v.txn.id === rent.id)!.contribution.expenseMinor).toBe(100_000);
    state = setHousingShare(state, rent.id, 50_000);
    expect(buildMonthView(state, "2026-06").draftTotals.expensesByCategory.rent).toBe(50_000);
    expect(() => setHousingShare(state, rent.id, 100_001)).toThrow(/cannot be more/);
  });

  it("follows the approved cash policy", async () => {
    let state = (await importText(acceptanceProfileState(), "Date,Description,Debit,Credit,Balance\n07/06/2026,ATM WITHDRAWAL 5TH AVE,100.00,,900.00\n", "atm.csv", "acc-checking")).state;
    expect(buildMonthView(state, "2026-06").draftTotals.expensesByCategory).toEqual({ miscellaneous: 10_000 });
    state = updateProfile(state, { cashPolicy: "cash_wallet" });
    expect(buildMonthView(state, "2026-06").draftTotals.expensesMinor).toBe(0);
  });

  it("records manual transactions with validation", () => {
    let state = acceptanceProfileState();
    state = addManualTransaction(state, { accountId: "acc-checking", date: "2026-06-09", description: "Farmers market (cash)", amountMinor: -1250, currency: "USD" });
    expect(state.transactions[0]).toMatchObject({ origin: "manual", merchant: "FARMERS MARKET CASH" });
    expect(() => addManualTransaction(state, { accountId: "acc-checking", date: "2026-06-09", description: "", amountMinor: -1, currency: "USD" })).toThrow();
  });

  it("does not ask about shared expenses once the user says it was theirs alone", async () => {
    let state = await cardState(["2026-06-10,,TANDOORI NIGHTS,180.00,R1"]);
    expect(buildMonthView(state, "2026-06").issues.some((i) => i.kind === "shared_suggestion")).toBe(true);
    state = markNotShared(state, state.transactions[0].id);
    expect(buildMonthView(state, "2026-06").issues.some((i) => i.kind === "shared_suggestion")).toBe(false);
  });
});
