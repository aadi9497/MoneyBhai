import { readFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { readWorkbook } from "@/lib/files/xlsx";
import { importStatement } from "@/lib/finance/actions";
import { applyMapping, checkSavedMapping, parseCsvText, suggestMapping } from "@/lib/finance/csv";
import type { ColumnRole } from "@/lib/finance/columns";
import { CHECKING_MAPPING, demoProfileState } from "@/lib/finance/state";
import type { ColumnMapping } from "@/lib/finance/types";
import { sheetRows } from "@/lib/finance/workbook";

const DIR = join(process.cwd(), "fixtures", "real-world-layouts");
interface Expected {
  currency: string;
  country?: string;
  roles: Partial<Record<ColumnRole, string | null>>;
  amountMode: ColumnMapping["amountMode"];
  needs: { dateFormat: boolean; sign: boolean; postingDate: boolean };
  confirm: Partial<Pick<ColumnMapping, "dateFormat" | "positiveMeans" | "postingDateIsTransactionDate">>;
  recommendedDateFormat?: string;
  rows: number;
  moneyInMinor: number;
  moneyOutMinor: number;
  firstDate: string;
  balanceCheck?: string;
  summaryRows?: number;
  preserved?: { row: number; bankType: string; bankCategory: string | null };
}
const EXPECTED: Record<string, Expected> = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8"));

function analyse(file: string) {
  const e = EXPECTED[file];
  const rows = parseCsvText(readFileSync(join(DIR, file), "utf8")).rows;
  const s = suggestMapping(rows, { country: e.country });
  const header = (i: number | null | undefined) => (i === null || i === undefined ? null : s.headers[i]);
  return { e, rows, s, header };
}

describe("real-world statement layouts — no saved mappings", () => {
  for (const file of Object.keys(EXPECTED)) {
    it(`${file}: recommends the right columns and asks only what is uncertain`, () => {
      const { e, s } = analyse(file);
      for (const [role, headerName] of Object.entries(e.roles)) {
        const i = s.roles.indexOf(role as ColumnRole);
        expect(i >= 0 ? s.headers[i] : null, `${file} ${role}`).toBe(headerName);
      }
      expect(s.mapping.amountMode).toBe(e.amountMode);
      expect(s.needs).toEqual(e.needs);
      if (e.recommendedDateFormat) expect(s.mapping.dateFormat).toBe(e.recommendedDateFormat);
    });

    it(`${file}: after the required confirmations, reads every row with the right direction and totals`, () => {
      const { e, rows, s } = analyse(file);
      const result = applyMapping(rows, { ...s.mapping, ...e.confirm }, e.currency);
      expect(result.errors).toEqual([]);
      expect(result.rows).toHaveLength(e.rows);
      expect(result.rows.filter((r) => r.amountMinor > 0).reduce((a, r) => a + r.amountMinor, 0)).toBe(e.moneyInMinor);
      expect(-result.rows.filter((r) => r.amountMinor < 0).reduce((a, r) => a + r.amountMinor, 0)).toBe(e.moneyOutMinor);
      expect([...result.rows].map((r) => r.txnDate).sort()[0]).toBe(e.firstDate);
      expect(result.rows.every((r) => !r.dateUncertain)).toBe(true);
      if (e.balanceCheck) expect(result.balanceCheck).toBe(e.balanceCheck);
      if (e.summaryRows) expect(result.summaryRows).toHaveLength(e.summaryRows);
      if (e.preserved) expect(result.rows[e.preserved.row - 1]).toMatchObject({ bankType: e.preserved.bankType, bankCategory: e.preserved.bankCategory });
    });
  }

  it("never maps a DEBIT/CREDIT column to the date or description", () => {
    const { s } = analyse("bank-details-posting.csv");
    expect(s.mapping.dateColumn).toBeNull();
    expect(s.headers[s.mapping.descriptionColumn!]).toBe("Description");
    expect(s.headers[s.mapping.directionColumn!]).toBe("Details");
  });

  it("posting-date-only rows keep their provenance and stay uncertain until confirmed", () => {
    const { rows, s } = analyse("bank-details-posting.csv");
    const unconfirmed = applyMapping(rows, s.mapping, "USD");
    expect(unconfirmed.rows.every((r) => r.dateUncertain && r.dateSource === "posting")).toBe(true);
    const confirmed = applyMapping(rows, { ...s.mapping, postingDateIsTransactionDate: true }, "USD");
    expect(confirmed.rows.every((r) => !r.dateUncertain && r.dateSource === "posting" && r.postingDate === r.txnDate)).toBe(true);
    expect(confirmed.rows.find((r) => r.reference === "1042")).toMatchObject({ bankType: "CHECK_PAID", amountMinor: -12000 });
  });

  it("ambiguous dates are recommended from the country but never resolved silently", () => {
    const { rows, s } = analyse("us-ambiguous-dates.csv");
    expect(s.dateFormatCandidates).toEqual(["DD/MM/YYYY", "MM/DD/YYYY"]);
    expect(s.needs.dateFormat).toBe(true);
    expect(suggestMapping(rows, { country: "GB" }).mapping.dateFormat).toBe("DD/MM/YYYY");
    expect(suggestMapping(rows).needs.dateFormat).toBe(true);
    // The two readings really differ, so the confirmation matters.
    const dmy = applyMapping(rows, { ...s.mapping, dateFormat: "DD/MM/YYYY" }, "USD").rows.map((r) => r.txnDate);
    const mdy = applyMapping(rows, { ...s.mapping, dateFormat: "MM/DD/YYYY" }, "USD").rows.map((r) => r.txnDate);
    expect(dmy).not.toEqual(mdy);
  });

  it("a signed amount that contradicts its debit/credit marker is an error, never silently reversed", () => {
    const rows = parseCsvText("Details,Posting Date,Description,Amount\nCREDIT,10/28/2026,SHOP,-25.00\nCREDIT,10/29/2026,REFUND,5.00\n").rows;
    const s = suggestMapping(rows);
    const result = applyMapping(rows, { ...s.mapping, positiveMeans: "money_in", postingDateIsTransactionDate: true }, "USD");
    expect(result.errors.map((e) => e.rowRef)).toEqual([1]);
  });
});

describe("saved mappings", () => {
  const bank = () => parseCsvText(readFileSync(join(DIR, "bank-details-posting.csv"), "utf8")).rows;

  it("the demo checking mapping is never applied to an unfamiliar statement", () => {
    expect(checkSavedMapping(CHECKING_MAPPING, bank(), "USD").ok).toBe(false);
    expect(checkSavedMapping({ ...CHECKING_MAPPING, headers: undefined }, bank(), "USD")).toMatchObject({ ok: false });
  });

  it("a mapping confirmed for the same layout is reused; a reversed sign or changed values are rejected", () => {
    const s = suggestMapping(bank());
    const confirmed = { ...s.mapping, postingDateIsTransactionDate: true };
    expect(checkSavedMapping(confirmed, bank(), "USD").ok).toBe(true);
    expect(checkSavedMapping({ ...confirmed, positiveMeans: "money_out" }, bank(), "USD").ok).toBe(false);
    const changed = bank().map((r, i) => (i === 1 ? r.map((c, j) => (j === 3 ? "abc" : c)) : r));
    expect(checkSavedMapping(confirmed, changed, "USD").ok).toBe(false);
  });

  it("the synthetic demo statements still match their saved mappings", () => {
    const text = readFileSync(join(process.cwd(), "fixtures/synthetic/demo/everyday-checking-2026-08.csv"), "utf8");
    expect(checkSavedMapping(CHECKING_MAPPING, parseCsvText(text).rows, "USD").ok).toBe(true);
  });
});

describe("Excel statements and independent files", () => {
  it("reads a workbook with metadata rows, real Excel dates, a Total row and two account sheets", async () => {
    const wb = new ExcelJS.Workbook();
    const add = (name: string, data: [Date, string, number][]) => {
      const ws = wb.addWorksheet(name);
      ws.addRow(["Statement for SAMPLE HOLDER"]);
      ws.addRow([]);
      ws.addRow(["Booking date", "Narrative", "Value (EUR)"]);
      for (const r of data) ws.addRow(r);
      ws.addRow([null, "Total", { formula: `SUM(C4:C${3 + data.length})`, result: data.reduce((a, r) => a + r[2], 0) }]);
    };
    add("Current", [[new Date(Date.UTC(2026, 9, 2)), "BAKERY", -4.5], [new Date(Date.UTC(2026, 9, 14)), "SALARY", 2500]]);
    add("Savings", [[new Date(Date.UTC(2026, 9, 31)), "INTEREST", 1.23]]);
    const sheets = (await readWorkbook(new Uint8Array(await wb.xlsx.writeBuffer()))).map(sheetRows);
    expect(sheets.map((s) => s.name)).toEqual(["Current", "Savings"]);
    const [current, savings] = sheets.map((sheet) => {
      const s = suggestMapping(sheet.rows, { summaryRowIndices: sheet.summaryRowIndices });
      return { s, result: applyMapping(sheet.rows, { ...s.mapping, positiveMeans: "money_in" }, "EUR", { summaryRowIndices: sheet.summaryRowIndices }) };
    });
    expect(current.s.mapping.headerRow).toBe(2);
    expect(current.s.headers[current.s.mapping.descriptionColumn!]).toBe("Narrative");
    expect(current.result.rows.map((r) => [r.txnDate, r.amountMinor])).toEqual([["2026-10-02", -450], ["2026-10-14", 250000]]);
    expect(current.result.summaryRows).toHaveLength(1);
    expect(savings.result.rows.map((r) => r.amountMinor)).toEqual([123]);
  });

  it("files are analysed and imported independently, into different accounts, with deduplication intact", () => {
    let state = demoProfileState();
    const load = (file: string) => parseCsvText(readFileSync(join(DIR, file), "utf8")).rows;
    const imports = [
      { file: "card-category-type-memo.csv", account: "demo-card", confirm: {} },
      { file: "bank-details-posting.csv", account: "demo-checking", confirm: { postingDateIsTransactionDate: true } },
    ];
    for (const { file, account, confirm } of imports) {
      const s = suggestMapping(load(file));
      const mapped = applyMapping(load(file), { ...s.mapping, ...confirm }, "USD");
      const outcome = importStatement(state, { accountId: account, fileName: file, fileFingerprint: file, rows: mapped.rows, balanceCheck: mapped.balanceCheck, mapping: { ...s.mapping, ...confirm } });
      expect(outcome.imported).toBe(EXPECTED[file].rows);
      state = outcome.state;
      // Re-import of the same rows under a different fingerprint adds nothing.
      expect(importStatement(state, { accountId: account, fileName: `${file} (copy)`, fileFingerprint: `${file}#2`, rows: mapped.rows, balanceCheck: "not_available" }).imported).toBe(0);
    }
    expect(state.transactions.find((t) => t.description === "AUTOMATIC PAYMENT - THANK")).toMatchObject({ bankType: "Payment", amountMinor: 25000 });
    expect(state.transactions.find((t) => t.description === "CHECK 1042")).toMatchObject({ dateSource: "posting", reference: "1042", bankType: "CHECK_PAID" });
    expect(state.mappings["demo-checking"].headers).toEqual(["details", "posting date", "description", "amount", "type", "balance", "check or slip #"]);
  });
});
