import { describe, expect, it } from "vitest";
import {
  addMoney,
  allocateByWeights,
  CurrencyMismatchError,
  formatMoney,
  minorUnitExponent,
  money,
  parseDecimalAmount,
  percentageOf,
  sumMoney,
  toDecimalString,
} from "./money";

describe("money", () => {
  it("knows currency minor units", () => {
    expect([minorUnitExponent("USD"), minorUnitExponent("INR"), minorUnitExponent("JPY"), minorUnitExponent("KWD")]).toEqual([2, 2, 0, 3]);
  });

  it("parses statement amounts exactly, without floating point", () => {
    expect(parseDecimalAmount("1,234.56", "USD")).toEqual({ ok: true, amountMinor: 123456 });
    expect(parseDecimalAmount("(12.00)", "USD")).toEqual({ ok: true, amountMinor: -1200 });
    expect(parseDecimalAmount("-312,00", "EUR", { decimalSeparator: "," })).toEqual({ ok: true, amountMinor: -31200 });
    expect(parseDecimalAmount("0.1", "USD")).toEqual({ ok: true, amountMinor: 10 });
    expect(parseDecimalAmount("1500", "JPY")).toEqual({ ok: true, amountMinor: 1500 });
  });

  it("refuses to round or guess", () => {
    expect(parseDecimalAmount("4.505", "USD").ok).toBe(false);
    expect(parseDecimalAmount("12.5", "JPY").ok).toBe(false);
    expect(parseDecimalAmount("$12", "USD").ok).toBe(false);
    expect(parseDecimalAmount("", "USD").ok).toBe(false);
  });

  it("formats exactly", () => {
    expect(toDecimalString(money(-5, "USD"))).toBe("-0.05");
    expect(formatMoney(money(123456, "USD"))).toBe("$1,234.56");
    expect(formatMoney(money(123456, "INR"), "en-IN")).toBe("₹1,234.56");
  });

  it("never adds different currencies", () => {
    expect(() => addMoney(money(1, "USD"), money(1, "EUR"))).toThrow(CurrencyMismatchError);
    expect(sumMoney([money(10, "USD"), money(-3, "USD")], "USD").amountMinor).toBe(7);
  });

  it("allocates with exact remainders", () => {
    expect(allocateByWeights(money(100, "USD"), [1, 1, 1]).map((m) => m.amountMinor)).toEqual([34, 33, 33]);
    expect(allocateByWeights(money(-100, "USD"), [1, 1, 1]).map((m) => m.amountMinor)).toEqual([-34, -33, -33]);
  });

  it("returns null for undefined percentages", () => {
    expect(percentageOf(money(188000, "USD"), money(300000, "USD"))).toBeCloseTo(62.6667, 3);
    expect(percentageOf(money(-5, "USD"), money(0, "USD"))).toBeNull();
  });
});
