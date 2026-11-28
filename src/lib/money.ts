/**
 * Exact money arithmetic for MoneyBhai.
 *
 * Every amount is stored as an integer number of MINOR units (cents, paise,
 * yen …) together with its ISO 4217 currency code. Floating-point arithmetic is
 * never used for money. Amounts in different currencies can never be combined
 * without an explicit, approved conversion (see docs/FINANCIAL_RULES.md §17).
 *
 * Deterministic logic — runs on device and in the cloud. No AI involved.
 */

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

export class CurrencyMismatchError extends MoneyError {
  constructor(a: string, b: string) {
    super(`Cannot combine ${a} and ${b} amounts without an approved conversion.`);
    this.name = "CurrencyMismatchError";
  }
}

export interface Money {
  /** Signed integer amount in the currency's minor unit. */
  readonly amountMinor: number;
  /** Upper-case ISO 4217 code, e.g. "USD". */
  readonly currency: string;
}

const supportedCurrencies: ReadonlySet<string> = new Set(Intl.supportedValuesOf("currency"));
const exponentCache = new Map<string, number>();

export function isCurrencyCode(code: string): boolean {
  return /^[A-Z]{3}$/.test(code) && supportedCurrencies.has(code);
}

export function assertCurrencyCode(code: string): string {
  if (!isCurrencyCode(code)) throw new MoneyError(`"${code}" is not a supported ISO 4217 currency code.`);
  return code;
}

/** Number of minor-unit digits for a currency (USD → 2, JPY → 0, KWD → 3). */
export function minorUnitExponent(currency: string): number {
  assertCurrencyCode(currency);
  let exponent = exponentCache.get(currency);
  if (exponent === undefined) {
    exponent = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits as number;
    exponentCache.set(currency, exponent);
  }
  return exponent;
}

export function money(amountMinor: number, currency: string): Money {
  assertCurrencyCode(currency);
  if (!Number.isSafeInteger(amountMinor)) {
    throw new MoneyError(`Amount must be a safe integer number of minor units, received ${amountMinor}.`);
  }
  // Normalise -0 to 0 so equality checks are predictable.
  return Object.freeze({ amountMinor: amountMinor === 0 ? 0 : amountMinor, currency });
}

export const zero = (currency: string): Money => money(0, currency);

export type ParseAmountResult = { ok: true; amountMinor: number } | { ok: false; error: string };

export interface ParseAmountOptions {
  /** Character used as the decimal separator in the source document. Default ".". */
  decimalSeparator?: "." | ",";
}

/**
 * Parse a human/statement decimal string ("1,234.56", "(12.00)", "-0.5") into
 * minor units WITHOUT floating point. Never rounds: input with more decimal
 * places than the currency allows is rejected so a human can review it.
 */
export function parseDecimalAmount(
  input: string,
  currency: string,
  options: ParseAmountOptions = {},
): ParseAmountResult {
  const decimalSeparator = options.decimalSeparator ?? ".";
  const groupSeparator = decimalSeparator === "." ? "," : ".";
  const exponent = minorUnitExponent(currency);

  let text = input.trim().replace(/[\s  ']/g, "");
  if (text === "") return { ok: false, error: "Amount is empty." };

  let negative = false;
  if (text.startsWith("(") && text.endsWith(")")) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith("-") || text.startsWith("+")) {
    if (text.startsWith("-")) negative = !negative;
    text = text.slice(1);
  }
  text = text.split(groupSeparator).join("");

  const parts = text.split(decimalSeparator);
  if (parts.length > 2) return { ok: false, error: `"${input}" has more than one decimal separator.` };
  const [whole, fraction = ""] = parts;
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction)) {
    return { ok: false, error: `"${input}" is not a plain decimal amount.` };
  }
  if (fraction.length > exponent) {
    return {
      ok: false,
      error: `"${input}" has ${fraction.length} decimal places but ${currency} allows ${exponent}.`,
    };
  }

  const minor = BigInt(whole + fraction.padEnd(exponent, "0")) * (negative ? -1n : 1n);
  if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < BigInt(Number.MIN_SAFE_INTEGER)) {
    return { ok: false, error: `"${input}" is too large to process safely.` };
  }
  const amountMinor = Number(minor);
  return { ok: true, amountMinor: amountMinor === 0 ? 0 : amountMinor };
}

/** Exact decimal string, e.g. { 123456, USD } → "1234.56"; { -5, USD } → "-0.05". */
export function toDecimalString(value: Money): string {
  const exponent = minorUnitExponent(value.currency);
  const negative = value.amountMinor < 0;
  const digits = Math.abs(value.amountMinor).toString().padStart(exponent + 1, "0");
  const whole = exponent === 0 ? digits : digits.slice(0, -exponent);
  const fraction = exponent === 0 ? "" : `.${digits.slice(-exponent)}`;
  return `${negative ? "-" : ""}${whole}${fraction}`;
}

export function formatMoney(value: Money, locale = "en-US"): string {
  const formatter = new Intl.NumberFormat(locale, { style: "currency", currency: value.currency });
  // Intl accepts exact decimal strings, which avoids any float conversion.
  return formatter.format(toDecimalString(value) as Intl.StringNumericLiteral);
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new CurrencyMismatchError(a.currency, b.currency);
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtractMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export function negateMoney(a: Money): Money {
  return money(-a.amountMinor, a.currency);
}

/** Sum amounts that must all share `currency`. An empty list sums to zero. */
export function sumMoney(values: readonly Money[], currency: string): Money {
  return values.reduce<Money>((total, value) => addMoney(total, value), zero(currency));
}

/**
 * Split `total` proportionally to non-negative integer `weights` (use basis
 * points for percentage splits) so the shares ALWAYS sum exactly to the total.
 * Leftover minor units go to the largest fractional remainders, ties broken by
 * position — fully deterministic.
 */
export function allocateByWeights(total: Money, weights: readonly number[]): Money[] {
  if (weights.length === 0) throw new MoneyError("At least one participant is required to split an amount.");
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) {
    throw new MoneyError("Split weights must be non-negative integers.");
  }
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum === 0) throw new MoneyError("Split weights cannot all be zero.");

  const sign = total.amountMinor < 0 ? -1n : 1n;
  const absTotal = BigInt(Math.abs(total.amountMinor));
  const bigWeightSum = BigInt(weightSum);

  const shares = weights.map((w, index) => {
    const numerator = absTotal * BigInt(w);
    return { index, share: numerator / bigWeightSum, remainder: numerator % bigWeightSum };
  });
  let leftover = absTotal - shares.reduce((acc, s) => acc + s.share, 0n);
  const order = [...shares].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const entry of order) {
    if (leftover === 0n) break;
    entry.share += 1n;
    leftover -= 1n;
  }
  return shares.map((s) => money(Number(s.share * sign), total.currency));
}

export function splitEvenly(total: Money, participants: number): Money[] {
  return allocateByWeights(total, Array.from({ length: participants }, () => 1));
}

/**
 * numerator / denominator × 100, or `null` when the ratio is undefined
 * (denominator zero or negative) — e.g. Savings Rate with no income.
 */
export function percentageOf(numerator: Money, denominator: Money): number | null {
  assertSameCurrency(numerator, denominator);
  if (denominator.amountMinor <= 0) return null;
  return (numerator.amountMinor / denominator.amountMinor) * 100;
}
