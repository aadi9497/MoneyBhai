import { describe, expect, it } from "vitest";
import { monthKey, parseStatementDate } from "./dates";

describe("statement dates", () => {
  it("parses declared formats", () => {
    expect(parseStatementDate("31/08/2026", "DD/MM/YYYY")).toEqual({ ok: true, isoDate: "2026-08-31" });
    expect(parseStatementDate("08/31/2026", "MM/DD/YYYY")).toEqual({ ok: true, isoDate: "2026-08-31" });
    expect(parseStatementDate("12.09.2026", "DD.MM.YYYY")).toEqual({ ok: true, isoDate: "2026-09-12" });
  });
  it("rejects impossible dates instead of rolling them over", () => {
    expect(parseStatementDate("2026-02-29", "YYYY-MM-DD").ok).toBe(false);
    expect(parseStatementDate("2028-02-29", "YYYY-MM-DD").ok).toBe(true);
    expect(parseStatementDate("31/04/2026", "DD/MM/YYYY").ok).toBe(false);
  });
  it("derives calendar months", () => {
    expect(monthKey("2026-10-31")).toBe("2026-10");
  });
});
