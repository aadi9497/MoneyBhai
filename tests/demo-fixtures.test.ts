import { describe, expect, it } from "vitest";
import { buildMonthView } from "@/lib/finance/reconcile";
import { demoProfileState, SAMPLE_STATEMENTS } from "@/lib/finance/state";
import type { ProfileState } from "@/lib/finance/types";
import { importFixture, txnBy } from "./helpers";

async function loadDemo(): Promise<ProfileState> {
  let state = demoProfileState();
  for (const sample of SAMPLE_STATEMENTS.filter((s) => s.profileId === "demo-sam")) {
    state = (await importFixture(state, `demo/${sample.file}`, sample.accountId)).state;
  }
  return state;
}

describe("Demo statements end to end", () => {
  it("imports every sample statement without row errors", async () => {
    const state = await loadDemo();
    expect(state.transactions).toHaveLength(36 + 69 + 10);
    expect(state.batches.every((b) => b.balanceCheck !== "failed")).toBe(true);
  });

  it("assigns transactions to the month of the transaction date, not the posting date", async () => {
    const state = await loadDemo();
    const august = buildMonthView(state, "2026-08");
    expect(august.transactions.some((v) => v.txn.txnDate === "2026-08-31" && v.txn.postingDate === "2026-09-01")).toBe(true);
  });

  it("surfaces the documented edge cases for review", async () => {
    const state = await loadDemo();
    const kinds = (month: string) => new Set(buildMonthView(state, month).issues.map((i) => i.kind));
    expect(kinds("2026-08")).toEqual(new Set(["classify", "housing_share", "coverage", "question"]));
    expect(kinds("2026-09")).toEqual(new Set(["classify", "housing_share", "fx_rate", "question"]));
    expect(kinds("2026-10")).toEqual(new Set(["classify", "housing_share", "shared_suggestion", "coverage", "question"]));
  });

  it("keeps both identical same-day coffees and records the prior-month refund as negative Shopping", async () => {
    const state = await loadDemo();
    const october = buildMonthView(state, "2026-10");
    expect(october.transactions.filter((v) => v.txn.txnDate === "2026-10-14" && v.txn.amountMinor === -540)).toHaveLength(2);
    const refund = buildMonthView(state, "2026-09").transactions.find((v) => v.txn.id === txnBy(state, "URBAN THREADS REFUND").id)!;
    expect(refund.contribution).toMatchObject({ expenseMinor: -3450, categoryId: "shopping" });
  });

  it("re-importing every statement adds nothing", async () => {
    let state = await loadDemo();
    for (const sample of SAMPLE_STATEMENTS.filter((s) => s.profileId === "demo-sam")) {
      const outcome = await importFixture(state, `demo/${sample.file}`, sample.accountId);
      expect(outcome.imported).toBe(0);
      state = outcome.state;
    }
    expect(state.transactions).toHaveLength(115);
  });
});
