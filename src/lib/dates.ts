/**
 * Strict statement-date parsing. Never guesses: a date that does not exist on
 * the calendar, or does not match the declared format, is rejected so the user
 * can review it (docs/FINANCIAL_RULES.md §13.1 — never invent dates).
 */

export const STATEMENT_DATE_FORMATS = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD.MM.YYYY", "DD-MM-YYYY"] as const;
export type StatementDateFormat = (typeof STATEMENT_DATE_FORMATS)[number];

export type ParseDateResult = { ok: true; isoDate: string } | { ok: false; error: string };

const PATTERNS: Record<StatementDateFormat, { regex: RegExp; order: ["y" | "m" | "d", "y" | "m" | "d", "y" | "m" | "d"] }> = {
  "YYYY-MM-DD": { regex: /^(\d{4})-(\d{2})-(\d{2})$/, order: ["y", "m", "d"] },
  "DD/MM/YYYY": { regex: /^(\d{2})\/(\d{2})\/(\d{4})$/, order: ["d", "m", "y"] },
  "MM/DD/YYYY": { regex: /^(\d{2})\/(\d{2})\/(\d{4})$/, order: ["m", "d", "y"] },
  "DD.MM.YYYY": { regex: /^(\d{2})\.(\d{2})\.(\d{4})$/, order: ["d", "m", "y"] },
  "DD-MM-YYYY": { regex: /^(\d{2})-(\d{2})-(\d{4})$/, order: ["d", "m", "y"] },
};

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= lastDay;
}

export function parseStatementDate(text: string, format: StatementDateFormat): ParseDateResult {
  const { regex, order } = PATTERNS[format];
  const match = regex.exec(text.trim());
  if (!match) return { ok: false, error: `"${text}" does not match the date format ${format}.` };
  const parts = { y: 0, m: 0, d: 0 };
  order.forEach((key, index) => {
    parts[key] = Number(match[index + 1]);
  });
  if (!isValidCalendarDate(parts.y, parts.m, parts.d)) {
    return { ok: false, error: `"${text}" is not a real calendar date.` };
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return { ok: true, isoDate: `${parts.y}-${pad(parts.m)}-${pad(parts.d)}` };
}

/** Calendar month key ("2026-10") for an ISO date — MoneyBhai accounts by calendar month. */
export function monthKey(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) throw new Error(`Expected an ISO date, received "${isoDate}"`);
  return isoDate.slice(0, 7);
}
