/**
 * Financial rule parity for the reconciliation skill, on a neutral profile
 * built here (no fixture person, no assumed circumstances).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsvText } from "@/lib/finance/csv";
import { buildMonthView, buildTxnViews } from "@/lib/finance/reconcile";
import {
  applyDecisions,
  buildPreview,
  clarificationsInput,
  confirmSourceGate,
  createWorkspace,
  decisionInput,
  extractTabular,
  gateStatus,
  generatedQuestions,
  onboardingInput,
  recordClarifications,
  type Workspace,
} from "@/lib/reconciliation";

const T0 = new Date("2026-10-02T09:00:00Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);

function workspace(profile: Partial<{ sharedHousing: boolean; cashPolicy: "withdrawal_expense" | "cash_wallet" }> = {}, extra: unknown[] = []): Workspace {
  return createWorkspace(
    onboardingInput.parse({
      profile: { id: "p1", alias: "Test person", country: "DE", baseCurrency: "EUR", timezone: "Europe/Berlin", sharedHousing: profile.sharedHousing ?? false, cashPolicy: profile.cashPolicy ?? "withdrawal_expense", sharedExpenseQuestionThreshold: null },
      accounts: [
        { id: "bank", alias: "Current account", kind: "bank", currency: "EUR", last4: "1111" },
        { id: "card", alias: "Credit card", kind: "credit_card", currency: "EUR", last4: "2222" },
        { id: "usd", alias: "Overseas USD account", kind: "bank", currency: "USD", last4: "3333" },
        { id: "invest", alias: "Brokerage", kind: "investment", currency: "EUR", last4: "5555", requiresStatements: false },
      ],
      incomeSources: [],
      categories: extra,
      rules: [],
      userStatement: "Test profile.",
    }),
    "2026-09",
    T0,
  );
}

let seq = 0;
/** A statement with signed amounts and a running balance (proves the sign) and a printed period. */
function statement(ws: Workspace, accountId: string, rows: [string, string, string][], month = "2026-09", t = T0): Workspace {
  let bal = 100_000_00;
  const toCents = (s: string) => Math.round(Number(s) * 100); // test-only helper on literal 2-dp strings
  const lines = rows.map(([d, desc, amt]) => {
    bal += toCents(amt);
    return `${d},"${desc}",${amt},${(bal / 100).toFixed(2)}`;
  });
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const text = [`Statement period ${month}-01 to ${month}-${last}`, "", "Date,Description,Amount,Balance", ...lines].join("\n");
  return extractTabular(ws, { fileName: `s${++seq}.csv`, fingerprint: String(seq).padStart(16, "0").padEnd(64, "0"), kind: "csv", sheet: null, rows: parseCsvText(text).rows, searchableText: text, accountId, month, documentType: "statement", positiveMeans: { value: "money_in", userStatement: "Minus means money out." }, period: { start: `${month}-01`, end: `${month}-${last}`, evidence: `Statement period ${month}-01 to ${month}-${last}` }, now: t }).ws;
}
const decide = (ws: Workspace, ...raw: unknown[]) => applyDecisions(ws, raw.map((r) => decisionInput.parse({ userStatement: "As the user said.", ...(r as object) })), T0).ws;
const view = (ws: Workspace, description: string, month = "2026-09") => buildMonthView(ws.engine, month).transactions.find((v) => v.txn.description === description)!;
const ref = (account: string, date: string, desc: string) => `ref:${account}|${date}|${desc}`;
const kinds = (ws: Workspace, month = "2026-09") => generatedQuestions(ws, month).map((q) => q.kind);

describe("housing — asked every month, never assumed", () => {
  it("asks for the final personal amount of every housing bill even when the home is not shared", () => {
    let ws = statement(workspace(), "bank", [["2026-09-01", "MAPLE COURT RENT", "-900.00"], ["2026-09-04", "CITY WATER BILL", "-40.00"]]);
    expect(kinds(ws).filter((k) => k === "housing_confirm")).toHaveLength(2);
    expect(view(ws, "MAPLE COURT RENT").contribution.expenseMinor).toBe(90000);
    ws = decide(ws, { kind: "housing_share", txnId: ref("bank", "2026-09-01", "MAPLE COURT RENT"), personalShare: "900.00" }, { kind: "housing_share", txnId: ref("bank", "2026-09-04", "CITY WATER BILL"), personalShare: "40.00" });
    expect(kinds(ws)).not.toContain("housing_confirm");
  });

  it("covers housing subcategories, not only the Rent category itself", () => {
    let ws = workspace({ sharedHousing: true }, [{ op: "add", id: "utilities", name: "Utilities", description: "Power, water, internet", parentId: "rent", userStatement: "Utilities under Rent." }]);
    ws = statement(ws, "bank", [["2026-09-03", "NORTHGRID POWER", "-80.00"]]);
    ws = decide(ws, { kind: "classify", txnId: ref("bank", "2026-09-03", "NORTHGRID POWER"), classification: { type: "personal_expense", categoryId: "utilities" } });
    expect(generatedQuestions(ws, "2026-09").find((q) => q.kind === "housing_confirm")?.question).toMatch(/NORTHGRID POWER/);
  });

  it("does not carry a housing amount into the next month, and checks the confirmed total", () => {
    let ws = statement(workspace({ sharedHousing: true }), "bank", [["2026-09-01", "MAPLE COURT RENT", "-900.00"]]);
    ws = decide(ws, { kind: "housing_share", txnId: ref("bank", "2026-09-01", "MAPLE COURT RENT"), personalShare: "450.00" });
    ws = statement(ws, "bank", [["2026-10-01", "MAPLE COURT RENT", "-900.00"]], "2026-10");
    expect(view(ws, "MAPLE COURT RENT", "2026-10").housingShareMinor).toBeNull();
    expect(generatedQuestions(ws, "2026-10").some((q) => q.kind === "housing_share")).toBe(true);
    expect(ws.months["2026-10"].clarifications.find((c) => c.id === "mandatory:housing")!.answer).toBeNull();
    ws = confirmSourceGate(ws, "2026-09", "That's everything.", T0);
    ws = recordClarifications(ws, "2026-09", clarificationsInput.parse({ answers: [{ id: "mandatory:housing", answer: "My share was 400.", finalPersonalHousing: "400.00" }] }), T0);
    const check = buildPreview(ws, "2026-09", T0).validation.find((v) => v.check.startsWith("Rent (housing) total"))!;
    expect(check).toMatchObject({ ok: false, expected: "40000", actual: "45000" });
  });
});

describe("mandatory questions come after source collection", () => {
  it("refuses mandatory answers before the source gate, and re-asks them when a document arrives later", () => {
    let ws = statement(workspace(), "bank", [["2026-09-02", "CORNER CAFE", "-4.50"]]);
    const answers = clarificationsInput.parse({ answers: [{ id: "mandatory:shared", answer: "Nothing shared." }] });
    expect(() => recordClarifications(ws, "2026-09", answers, T0)).toThrow(/after source collection/);
    ws = confirmSourceGate(ws, "2026-09", "That's all my statements.", at(1));
    ws = recordClarifications(ws, "2026-09", answers, at(2));
    expect(gateStatus(ws, "2026-09").clarifications.unanswered.map((c) => c.id)).not.toContain("mandatory:shared");
    ws = statement(ws, "card", [["2026-09-05", "BOOK NOOK", "-12.00"]], "2026-09", at(3));
    expect(ws.months["2026-09"].sourceGate).toBeNull();
    ws = confirmSourceGate(ws, "2026-09", "Now that's everything.", at(4));
    const open = gateStatus(ws, "2026-09").clarifications.unanswered.find((c) => c.id === "mandatory:shared")!;
    expect(open.question).toMatch(/ask again/);
  });

  it("a new account reopens the source gate", () => {
    let ws = confirmSourceGate(workspace(), "2026-09", "That's all.", T0);
    ws = decide(ws, { kind: "add_account", account: { id: "wallet", alias: "Phone wallet", kind: "wallet", currency: "EUR" } });
    expect(ws.months["2026-09"].sourceGate).toBeNull();
    expect(ws.months["2026-09"].inventory.wallet.status).toBe("expected");
  });
});

describe("refunds, rewards and cash", () => {
  it("separates merchant refunds from credit-balance refunds", () => {
    let ws = statement(workspace(), "card", [["2026-09-02", "VOLTA ELECTRONICS", "-200.00"], ["2026-09-09", "VOLTA ELECTRONICS REFUND", "50.00"], ["2026-09-20", "CREDIT BALANCE REFUND", "-30.00"]]);
    ws = statement(ws, "bank", [["2026-09-21", "CARD CREDIT BALANCE REFUND", "30.00"]]);
    expect(view(ws, "VOLTA ELECTRONICS REFUND")).toMatchObject({ effectiveType: "merchant_refund", contribution: { expenseMinor: -5000, categoryId: "shopping" } });
    for (const d of ["CREDIT BALANCE REFUND", "CARD CREDIT BALANCE REFUND"]) expect(view(ws, d).classification.reason, d).toMatch(/Credit-balance refund/);
    ws = decide(ws, { kind: "classify", txnId: ref("card", "2026-09-20", "CREDIT BALANCE REFUND"), classification: { type: "internal_transfer" } }, { kind: "classify", txnId: ref("bank", "2026-09-21", "CARD CREDIT BALANCE REFUND"), classification: { type: "internal_transfer" } });
    const t = buildMonthView(ws.engine, "2026-09").draftTotals;
    expect(t).toMatchObject({ expensesMinor: 15000, incomeMinor: 0, otherReceivedMinor: 0, otherSentMinor: 0 });
  });

  it("tracks rewards and promotional credits separately; a purchase-specific offer can be treated as a refund by the user", () => {
    let ws = statement(workspace(), "card", [["2026-09-02", "VOLTA ELECTRONICS", "-200.00"], ["2026-09-10", "CASHBACK", "2.00"], ["2026-09-11", "PROMOTIONAL CREDIT", "5.00"], ["2026-09-12", "STATEMENT CREDIT VOLTA OFFER", "20.00"]]);
    const t = buildMonthView(ws.engine, "2026-09").draftTotals;
    expect(t).toMatchObject({ rewardsMinor: 2700, expensesMinor: 20000, incomeMinor: 0 });
    ws = decide(ws, { kind: "classify", txnId: ref("card", "2026-09-12", "STATEMENT CREDIT VOLTA OFFER"), classification: { type: "merchant_refund", categoryId: "shopping" } });
    expect(buildMonthView(ws.engine, "2026-09").draftTotals).toMatchObject({ rewardsMinor: 700, expensesMinor: 18000 });
  });

  it("applies the configured cash-withdrawal treatment and lets the user change it", () => {
    let ws = statement(workspace({ cashPolicy: "withdrawal_expense" }), "bank", [["2026-09-05", "ATM CASH WITHDRAWAL", "-100.00"]]);
    expect(view(ws, "ATM CASH WITHDRAWAL").contribution).toMatchObject({ expenseMinor: 10000, categoryId: "miscellaneous" });
    ws = decide(ws, { kind: "update_policy", cashPolicy: "cash_wallet" });
    expect(view(ws, "ATM CASH WITHDRAWAL").contribution.expenseMinor).toBe(0);
  });
});

describe("transfers and investments", () => {
  it("treats own-account and overseas-account transfers as neither income nor spending", () => {
    let ws = statement(workspace(), "bank", [["2026-09-03", "TRANSFER TO XX3333", "-500.00"], ["2026-09-04", "TRANSFER TO SOMEONE ELSE", "-20.00"]]);
    ws = statement(ws, "usd", [["2026-09-03", "TRANSFER FROM XX1111", "540.00"]]);
    expect(view(ws, "TRANSFER TO XX3333").effectiveType).toBe("international_self_transfer");
    expect(view(ws, "TRANSFER FROM XX1111").effectiveType).toBe("international_self_transfer");
    expect(view(ws, "TRANSFER TO SOMEONE ELSE").effectiveType).toBe("pending");
    ws = statement(ws, "card", [["2026-09-08", "PAYMENT FROM XX1111", "300.00"]]);
    expect(view(ws, "PAYMENT FROM XX1111").effectiveType).toBe("internal_transfer");
    const t = buildMonthView(ws.engine, "2026-09").draftTotals;
    expect(t).toMatchObject({ incomeMinor: 0, expensesMinor: 0, otherReceivedMinor: 0, otherSentMinor: 0 });
  });

  it("asks about money returned from investments and records a withdrawal only on the user's word", () => {
    let ws = statement(workspace(), "bank", [["2026-09-02", "MONTHLY PLAN XX5555", "-250.00"], ["2026-09-15", "TRANSFER FROM XX5555", "400.00"], ["2026-09-16", "MUTUAL FUND REDEMPTION", "100.00"]]);
    expect(view(ws, "MONTHLY PLAN XX5555")).toMatchObject({ effectiveType: "investment", contribution: { investmentMinor: 25000 } });
    for (const d of ["TRANSFER FROM XX5555", "MUTUAL FUND REDEMPTION"]) expect(view(ws, d).classification.reason, d).toMatch(/returned from an investment/);
    ws = decide(ws, { kind: "classify", txnId: ref("bank", "2026-09-15", "TRANSFER FROM XX5555"), classification: { type: "investment" } });
    expect(buildMonthView(ws.engine, "2026-09").draftTotals).toMatchObject({ investmentsMinor: -15000, incomeMinor: 0 });
  });
});

describe("fees, consolidation and rule scopes", () => {
  it("makes a fee follow its purchase when the fee names it, and asks when it cannot tell", () => {
    let ws = statement(workspace(), "card", [["2026-09-10", "VOLTA ELECTRONICS", "-200.00"], ["2026-09-10", "INTL TXN FEE VOLTA ELECTRONICS", "-3.50"], ["2026-09-12", "HARBOUR HOTEL", "-120.00"], ["2026-09-13", "FX MARKUP FEE", "-2.40"]]);
    expect(view(ws, "INTL TXN FEE VOLTA ELECTRONICS").contribution).toMatchObject({ categoryId: "shopping", expenseMinor: 350 });
    expect(view(ws, "FX MARKUP FEE").contribution.categoryId).toBe("miscellaneous");
    const q = generatedQuestions(ws, "2026-09").find((x) => x.kind === "fee_link")!;
    expect(q.question).toMatch(/HARBOUR HOTEL/);
    ws = decide(ws, { kind: "classify", txnId: ref("card", "2026-09-12", "HARBOUR HOTEL"), classification: { type: "personal_expense", categoryId: "transport" } });
    ws = decide(ws, { kind: "link_fee", txnId: ref("card", "2026-09-13", "FX MARKUP FEE"), purchaseTxnId: ref("card", "2026-09-12", "HARBOUR HOTEL") });
    expect(view(ws, "FX MARKUP FEE").contribution.categoryId).toBe("transport");
    expect(kinds(ws)).not.toContain("fee_link");
  });

  it("consolidates transactions only when explicitly authorised, keeping the originals and the totals", () => {
    let ws = statement(workspace(), "card", [["2026-09-05", "TICKETS PART 1", "-60.00"], ["2026-09-05", "TICKETS PART 2", "-40.00"]]);
    const before = buildMonthView(ws.engine, "2026-09").transactions.length;
    const base = { kind: "consolidate", txnIds: [ref("card", "2026-09-05", "TICKETS PART 1"), ref("card", "2026-09-05", "TICKETS PART 2")], description: "Concert tickets", classification: { type: "personal_expense", categoryId: "miscellaneous" } };
    expect(() => decide(ws, base)).toThrow();
    ws = decide(ws, { ...base, confirmConsolidation: true });
    const mv = buildMonthView(ws.engine, "2026-09");
    expect(mv.transactions).toHaveLength(before + 1);
    expect(mv.draftTotals.expensesMinor).toBe(10000);
    expect(mv.transactions.filter((v) => v.effectiveType === "excluded")).toHaveLength(2);
    const consolidated = mv.transactions.find((v) => v.txn.description === "Concert tickets")!;
    expect(consolidated.txn).toMatchObject({ extractionMethod: "user_authorised_consolidation", amountMinor: -10000 });
    expect(buildPreview(ws, "2026-09", T0).adjustments.map((a) => a.kind)).toEqual(expect.arrayContaining(["Consolidation", "Consolidated"]));
    ws = decide(ws, { kind: "remove_consolidation", txnId: consolidated.txn.id });
    expect(buildMonthView(ws.engine, "2026-09").transactions.filter((v) => v.effectiveType === "excluded")).toHaveLength(0);
  });

  it("keeps transaction-specific, monthly and permanent decisions apart", () => {
    let ws = statement(workspace(), "card", [["2026-09-02", "GLOBEX STORE", "-10.00"], ["2026-09-20", "GLOBEX STORE", "-15.00"]]);
    ws = statement(ws, "card", [["2026-10-02", "GLOBEX STORE", "-12.00"]], "2026-10");
    ws = decide(ws, { kind: "classify", txnId: ref("card", "2026-09-02", "GLOBEX STORE"), classification: { type: "personal_expense", categoryId: "household" } });
    expect(view(ws, "GLOBEX STORE").classification.source).toBe("correction");
    expect(buildMonthView(ws.engine, "2026-09").transactions.filter((v) => v.classification.categoryId === "household")).toHaveLength(1);
    ws = decide(ws, { kind: "classify", txnId: ref("card", "2026-09-20", "GLOBEX STORE"), classification: { type: "personal_expense", categoryId: "shopping" }, scope: "month" });
    expect(view(ws, "GLOBEX STORE", "2026-10").effectiveType).toBe("pending");
    expect(ws.engine.rules).toHaveLength(0);
    expect(() => decide(ws, { kind: "classify", txnId: ref("card", "2026-10-02", "GLOBEX STORE"), classification: { type: "personal_expense", categoryId: "shopping" }, scope: "permanent" })).toThrow(/confirmPermanent/);
    ws = decide(ws, { kind: "classify", txnId: ref("card", "2026-10-02", "GLOBEX STORE"), classification: { type: "personal_expense", categoryId: "shopping" }, scope: "permanent", confirmPermanent: true });
    expect(ws.engine.rules).toHaveLength(1);
  });
});

describe("complete itemised preview", () => {
  it("lists every transaction — counted, neutral, excluded or unresolved — and every adjustment", () => {
    let ws = statement(workspace(), "bank", [["2026-09-01", "EMPLOYER PAYROLL", "2500.00"], ["2026-09-02", "MAPLE COURT RENT", "-900.00"], ["2026-09-03", "TRANSFER TO XX2222", "-300.00"], ["2026-09-04", "UNKNOWN THING", "-7.00"]]);
    ws = statement(ws, "usd", [["2026-09-06", "SKY CAFE", "-6.00"]]);
    ws = decide(ws, { kind: "housing_share", txnId: ref("bank", "2026-09-02", "MAPLE COURT RENT"), personalShare: "900.00" }, { kind: "exclude", txnId: ref("bank", "2026-09-04", "UNKNOWN THING"), reason: "Not mine — bank error, reversed next month." });
    const p = buildPreview(ws, "2026-09", T0);
    expect(p.validation.find((v) => v.check.startsWith("Every transaction appears"))!.ok).toBe(true);
    expect(p.unresolved.map((r) => r.description).sort()).toEqual(["EMPLOYER PAYROLL", "SKY CAFE"]); // payroll: no income source was designated, so it is asked, never assumed
    expect(p.exclusions.map((r) => r.description)).toEqual(["UNKNOWN THING"]);
    expect(p.neutral.map((r) => r.description)).toEqual(["TRANSFER TO XX2222"]);
    expect(p.adjustments.map((a) => a.kind)).toEqual(expect.arrayContaining(["Housing personal amount", "Excluded by you"]));
    expect(p.readyForApproval).toBe(false);
  });
});

describe("no hardcoded personal circumstances", () => {
  it("the skill library contains no fixture names, amounts or institutions", () => {
    const dir = join(process.cwd(), "src", "lib", "reconciliation");
    const text = readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
    for (const word of ["Alex", "Lotus", "Orbit", "Wanderlust", "BrightFund", "Priya", "Rahul", "Ananya", "NORTHWIND", "GREENVIEW", "INR", "Asia/Kolkata"]) expect(text, word).not.toContain(word);
  });

  it("nothing is assumed for a profile without income sources", () => {
    const ws = statement(workspace(), "bank", [["2026-09-01", "EMPLOYER PAYROLL", "2500.00"]]);
    expect(buildTxnViews(ws.engine)[0].effectiveType).toBe("pending");
  });
});
