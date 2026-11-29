/**
 * Investment interpretation (synthetic data only): contributions, withdrawals,
 * returned principal vs income, dividends, transfers between owned investment
 * accounts, trades inside an investment account, and matching funding/receiving
 * records — every underlying event counted once; uncertain ones asked.
 */
import { describe, expect, it } from "vitest";
import { parseCsvText } from "@/lib/finance/csv";
import { buildMonthView, buildTxnViews } from "@/lib/finance/reconcile";
import { applyDecisions, createWorkspace, decisionInput, extractTabular, onboardingInput, type Workspace } from "@/lib/reconciliation";

const NOW = new Date("2026-04-03T08:00:00Z");
const M = "2026-03";
const base = () =>
  createWorkspace(
    onboardingInput.parse({
      profile: { id: "rin-synthetic", alias: "Rin (synthetic)", country: "SG", baseCurrency: "SGD", timezone: "Asia/Singapore", sharedHousing: false, cashPolicy: "withdrawal_expense", sharedExpenseQuestionThreshold: null },
      accounts: [
        { id: "bank", alias: "Everyday (fictional)", kind: "bank", currency: "SGD", last4: "1111", documentTypes: [] },
        { id: "broker", alias: "Broker (fictional)", kind: "investment", currency: "SGD", last4: "2222", documentTypes: [] },
        { id: "fund", alias: "Fund platform (fictional)", kind: "investment", currency: "SGD", last4: "3333", documentTypes: [] },
      ],
      userStatement: "Synthetic onboarding.",
    }),
    M,
    NOW,
  );

function load(ws: Workspace, accountId: string, rows: string[]): Workspace {
  const csv = ["Date,Description,Amount,Reference", ...rows].join("\n");
  return extractTabular(ws, { fileName: `${accountId}.csv`, fingerprint: accountId.padEnd(64, "0"), kind: "csv", sheet: null, rows: parseCsvText(csv).rows, searchableText: csv, accountId, month: M, documentType: "CSV", positiveMeans: { value: "money_in", userStatement: "Positive is money in." }, now: NOW }).ws;
}
const view = (ws: Workspace, account: string, description: string) => buildTxnViews(ws.engine).find((v) => v.txn.accountId === account && v.txn.description === description)!;
const net = (ws: Workspace) => buildMonthView(ws.engine, M).draftTotals.investmentsMinor;

describe("investment interpretation", () => {
  it("counts a contribution once when both the funding and the receiving account report it", () => {
    let ws = load(base(), "bank", ["2026-03-02,MONTHLY PORTFOLIO TOP UP,-500.00,R1"]);
    ws = load(ws, "broker", ["2026-03-03,Cash received,500.00,R1"]);
    expect(view(ws, "bank", "MONTHLY PORTFOLIO TOP UP").effectiveType).toBe("investment");
    expect(view(ws, "broker", "Cash received").effectiveType).toBe("internal_transfer");
    expect(net(ws)).toBe(50000);
  });

  it("counts a contribution from the investment account's own statement when no funding record exists", () => {
    const ws = load(base(), "broker", ["2026-03-05,Contribution received,300.00,"]);
    expect(view(ws, "broker", "Contribution received").contribution.investmentMinor).toBe(30000);
    expect(net(ws)).toBe(30000);
  });

  it("asks about unexplained money into an investment account instead of calling it income or a return", () => {
    const ws = load(base(), "broker", ["2026-03-06,Unidentified incoming amount,120.00,"]);
    const v = view(ws, "broker", "Unidentified incoming amount");
    expect(v.effectiveType).toBe("pending");
    expect(v.classification.reason).toMatch(/contribution from your own money, or something else/);
    expect(v.contribution.incomeMinor + v.contribution.investmentMinor).toBe(0);
  });

  it("treats a withdrawal to the user's bank once, and asks whether it is returned principal or income", () => {
    let ws = load(base(), "broker", ["2026-03-10,Withdrawal to bank,-800.00,W9"]);
    ws = load(ws, "bank", ["2026-03-11,FUNDS FROM BROKER,800.00,W9"]);
    expect(view(ws, "broker", "Withdrawal to bank").effectiveType).toBe("internal_transfer");
    const bank = view(ws, "bank", "FUNDS FROM BROKER");
    expect(bank.effectiveType).toBe("pending");
    expect(bank.classification.reason).toMatch(/invested money coming back.*investment income/);
    // The user says it is returned principal: a withdrawal, never income.
    const principal = applyDecisions(ws, [decisionInput.parse({ kind: "classify", txnId: bank.txn.id, classification: { type: "investment", categoryId: null, incomeSourceId: null }, userStatement: "That was my own money coming back." })], NOW).ws;
    expect(net(principal)).toBe(-80000);
    expect(buildMonthView(principal.engine, M).draftTotals.incomeMinor).toBe(0);
  });

  it("asks about dividends credited inside the investment account", () => {
    const ws = load(base(), "broker", ["2026-03-15,DIVIDEND ACME FUND,42.00,"]);
    const v = view(ws, "broker", "DIVIDEND ACME FUND");
    expect(v.effectiveType).toBe("pending");
    expect(v.classification.reason).toMatch(/Investment income.*income source.*stay invested/);
  });

  it("does not count purchases and sales inside the investment account", () => {
    const ws = load(base(), "broker", ["2026-03-16,BUY 10 UNITS GLOBAL ETF,-400.00,", "2026-03-20,SELL 5 UNITS GLOBAL ETF,210.00,"]);
    expect(view(ws, "broker", "BUY 10 UNITS GLOBAL ETF").effectiveType).toBe("informational");
    expect(view(ws, "broker", "SELL 5 UNITS GLOBAL ETF").effectiveType).toBe("informational");
    expect(net(ws)).toBe(0);
  });

  it("treats a transfer between two owned investment accounts as neither contribution nor withdrawal", () => {
    let ws = load(base(), "broker", ["2026-03-21,TRANSFER TO FUND XX3333,-1000.00,"]);
    ws = load(ws, "fund", ["2026-03-21,TRANSFER IN FROM XX2222,1000.00,"]);
    expect(view(ws, "broker", "TRANSFER TO FUND XX3333").effectiveType).toBe("internal_transfer");
    expect(view(ws, "fund", "TRANSFER IN FROM XX2222").effectiveType).toBe("internal_transfer");
    expect(net(ws)).toBe(0);
  });

  it("asks about investment income paid to the bank rather than treating it as income automatically", () => {
    const ws = load(base(), "bank", ["2026-03-25,DIVIDEND PAYMENT ACME,15.00,"]);
    expect(view(ws, "bank", "DIVIDEND PAYMENT ACME").effectiveType).toBe("pending");
  });
});
