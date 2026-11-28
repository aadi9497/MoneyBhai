/**
 * Strict statement-date parsing. Never guesses: a date that does not exist on
 * the calendar, or does not match the declared format, is rejected so the user
 * can review it (docs/FINANCIAL_RULES.md §13.1 — never invent dates).
 */

export const STATEMENT_DATE_FORMATS = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD.MM.YYYY", "DD-MM-YYYY", "MM-DD-YYYY", "YYYY/MM/DD", "DD MMM YYYY"] as const;
export type StatementDateFormat = (typeof STATEMENT_DATE_FORMATS)[number];

export type ParseDateResult = { ok: true; isoDate: string } | { ok: false; error: string };

type Part = "y" | "m" | "d";
// Day and month may be written with one or two digits (1/5/2026 or 01/05/2026).
const PATTERNS: Record<StatementDateFormat, { regex: RegExp; order: [Part, Part, Part] }> = {
  "YYYY-MM-DD": { regex: /^(\d{4})-(\d{1,2})-(\d{1,2})$/, order: ["y", "m", "d"] },
  "DD/MM/YYYY": { regex: /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, order: ["d", "m", "y"] },
  "MM/DD/YYYY": { regex: /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, order: ["m", "d", "y"] },
  "DD.MM.YYYY": { regex: /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/, order: ["d", "m", "y"] },
  "DD-MM-YYYY": { regex: /^(\d{1,2})-(\d{1,2})-(\d{4})$/, order: ["d", "m", "y"] },
  "MM-DD-YYYY": { regex: /^(\d{1,2})-(\d{1,2})-(\d{4})$/, order: ["m", "d", "y"] },
  "YYYY/MM/DD": { regex: /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/, order: ["y", "m", "d"] },
  // 05 Oct 2026, 5-Oct-2026, 05/Oct/2026 — the month name is never ambiguous.
  "DD MMM YYYY": { regex: /^(\d{1,2})[\s\-/]([A-Za-z]{3,9})[\s\-/,]+(\d{4})$/, order: ["d", "m", "y"] },
};

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Drop a time-of-day suffix ("2026-10-03 00:00:00", "2026-10-03T08:15:00Z"); the date itself is never altered. */
const stripTime = (text: string) => text.trim().replace(/(?:[T\s]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[AP]M)?(?:Z|[+-]\d{2}:?\d{2})?)$/i, "");

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= lastDay;
}

export function parseStatementDate(text: string, format: StatementDateFormat): ParseDateResult {
  const { regex, order } = PATTERNS[format];
  const match = regex.exec(stripTime(text));
  if (!match) return { ok: false, error: `"${text}" does not match the date format ${format}.` };
  const parts = { y: 0, m: 0, d: 0 };
  order.forEach((key, index) => {
    const raw = match[index + 1];
    parts[key] = key === "m" && /[a-z]/i.test(raw) ? MONTH_NAMES.indexOf(raw.slice(0, 3).toLowerCase()) + 1 : Number(raw);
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
