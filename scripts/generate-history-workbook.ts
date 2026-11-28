/**
 * Deterministic generator for MoneyBhai's SYNTHETIC Excel fixtures (Phase 2):
 *
 *  - history-workbook-2026-h1.xlsx — a personal finance tracker kept in Excel for
 *    January–July 2026 (one sheet per month with a formula "Total" row, plus a
 *    Summary sheet that must never be imported as transactions).
 *  - rewards-card-2026-10.xlsx — the October card statement exported as Excel,
 *    identical in content to the CSV (proves cross-format duplicate prevention).
 *
 * Everything is fictional. XLSX archives embed timestamps, so the files are
 * compared by cell content (tests/workbook.test.ts) and only rewritten when that
 * content changes.
 *
 *   npm run fixtures:generate
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ExcelJS from "exceljs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const HISTORY_FILE = "history-workbook-2026-h1.xlsx";
export const CARD_XLSX_FILE = "rewards-card-2026-10.xlsx";
export const HISTORY_COLUMNS = ["Date", "Description", "Category", "Type", "Amount", "Account", "My share", "Notes"] as const;

export type Cell = string | number | Date | null | { formula: string; result: number };
export interface FixtureSheet {
  name: string;
  rows: Cell[][];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (rand: () => number, min: number, max: number, step = 5) => min + Math.floor(rand() * (Math.floor((max - min) / step) + 1)) * step;
const date = (m: number, d: number) => new Date(Date.UTC(2026, m - 1, d));
const major = (cents: number) => cents / 100;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul"];

interface Entry {
  day: number;
  description: string;
  category: string;
  type: string;
  cents: number;
  account: "Everyday Checking" | "Rewards Credit Card";
  shareCents?: number;
  note?: string;
}

function monthEntries(m: number, rand: () => number): Entry[] {
  const chk = "Everyday Checking" as const;
  const card = "Rewards Credit Card" as const;
  const electricity = [16420, 15180, 13260, 11040, 9880, 12460, 14720][m - 1];
  const salary = m <= 3 ? 470000 : 485000;
  const e: Entry[] = [
    { day: 1, description: "MAPLE COURT APTS RENT ACH", category: "Rent & Utilities", type: "Expense", cents: 240000, account: chk, shareCents: 120000, note: "Jordan pays half" },
    { day: 3, description: "CITY POWER & LIGHT AUTOPAY", category: "Rent & Utilities", type: "Expense", cents: electricity, account: chk, shareCents: electricity / 2 },
    { day: 5, description: "FIBERLINK INTERNET", category: "Rent & Utilities", type: "Expense", cents: 7000, account: chk, shareCents: 3500 },
    { day: 6, description: "SWIFTPAY FROM JORDAN LEE", category: "", type: "Reimbursement", cents: 120000 + electricity / 2 + 3500, account: chk, note: "Roommate share of rent and bills" },
    { day: 12, description: "SKYTEL MOBILE BILL", category: "Miscellaneous", type: "Expense", cents: 4500, account: chk },
    { day: 20, description: "RWDS CARD PAYMENT - THANK YOU", category: "", type: "Card payment", cents: 0, account: chk },
    { day: 28, description: "NORTHWIND DATA LLC PAYROLL", category: "", type: "Income", cents: salary, account: chk },
    { day: 29, description: "TRANSFER TO SAVINGS XX3307", category: "", type: "Transfer", cents: m <= 3 ? 40000 : 50000, account: chk },
    { day: 29, description: "BRIGHTVEST BROKERAGE ACH", category: "", type: "Investment", cents: m <= 3 ? 30000 : 40000, account: chk },
    { day: 1, description: "IRONPEAK GYM MEMBERSHIP", category: "Fitness", type: "Expense", cents: 3900, account: card },
    { day: 4, description: "METRO TRANSIT RELOAD", category: "Transport", type: "Expense", cents: 4000, account: card },
    { day: 9, description: "STREAMFLIX.COM", category: "Subscriptions", type: "Expense", cents: 1549, account: card },
    { day: 11, description: "CLOUDBOX STORAGE", category: "Subscriptions", type: "Expense", cents: 299, account: card },
  ];
  for (const day of [2, 9, 16, 23]) e.push({ day, description: "GREENLEAF GROCERS #212", category: "Groceries", type: "Expense", cents: between(rand, 5200, 11800), account: card });
  for (let i = 0; i < 6; i++) e.push({ day: 1 + Math.floor(rand() * 27), description: "BEAN THERE CAFE", category: "Dining", type: "Expense", cents: between(rand, 425, 675), account: card });
  for (let i = 0; i < 2; i++) e.push({ day: 3 + Math.floor(rand() * 24), description: "CITYRIDE TRIP", category: "Transport", type: "Expense", cents: between(rand, 1200, 2800), account: card });
  e.push({ day: 6 + Math.floor(rand() * 20), description: "LUCKY NOODLE BAR", category: "Dining", type: "Expense", cents: between(rand, 2400, 3800), account: card });

  const extras: Record<number, Entry[]> = {
    1: [{ day: 14, description: "CITYCARE PHARMACY", category: "Miscellaneous", type: "Expense", cents: 2680, account: card }],
    2: [
      { day: 14, description: "TASCA DO PORTO", category: "Dining", type: "Expense", cents: 9240, account: card, note: "Valentine's dinner" },
      { day: 20, description: "HOMEWORKS SUPPLY", category: "Household", type: "Expense", cents: 4315, account: card },
    ],
    3: [{ day: 18, description: "URBAN THREADS", category: "Shopping", type: "Expense", cents: 12450, account: card }],
    4: [
      { day: 8, description: "VOLTA ELECTRONICS", category: "Shopping", type: "Expense", cents: 34999, account: card },
      { day: 22, description: "PIXELCRAFT STUDIO INV-0422", category: "", type: "Income", cents: 65000, account: chk, note: "Freelance project" },
    ],
    5: [
      { day: 9, description: "SKYWAY AIRLINES", category: "Transport", type: "Expense", cents: 28900, account: card, note: "Flight home" },
      { day: 2, description: "URBAN THREADS REFUND", category: "Shopping", type: "Refund", cents: 4500, account: card },
    ],
    6: [
      { day: 13, description: "SUNSET CINEMA", category: "Miscellaneous", type: "Expense", cents: 3200, account: card },
      { day: 27, description: "CASHBACK REWARD CREDIT", category: "", type: "Cashback", cents: 1840, account: card },
    ],
    7: [
      { day: 4, description: "HOMEWORKS SUPPLY", category: "Household", type: "Expense", cents: 6720, account: card },
      { day: 24, description: "PIXELCRAFT STUDIO INV-0724", category: "", type: "Income", cents: 42000, account: chk, note: "Freelance project" },
    ],
  };
  e.push(...(extras[m] ?? []));

  // Never generate look-alike duplicates (same merchant and amount within 3 days).
  const sorted = e.sort((a, b) => a.day - b.day || a.description.localeCompare(b.description));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = sorted[i];
      const b = sorted[j];
      if (a.description === b.description && a.cents === b.cents && Math.abs(a.day - b.day) <= 3) a.cents += 15;
    }
  }
  // The card is repaid in full from checking each month.
  sorted.find((x) => x.type === "Card payment")!.cents = sorted.filter((x) => x.account === card && x.type === "Expense").reduce((s, x) => s + x.cents, 0);
  return sorted;
}

export function buildHistorySheets(): FixtureSheet[] {
  const rand = mulberry32(20260101);
  const sheets: FixtureSheet[] = [];
  const summary: Cell[][] = [["MoneyBhai demo — personal finance tracker (SYNTHETIC)"], [], ["Month", "Rows", "Amount column total"]];
  for (let m = 1; m <= 7; m++) {
    const entries = monthEntries(m, rand);
    const name = `${MONTH_NAMES[m - 1]} 2026`;
    const rows: Cell[][] = [[...HISTORY_COLUMNS]];
    for (const x of entries) {
      rows.push([date(m, x.day), x.description, x.category || null, x.type, major(x.cents), x.account, x.shareCents === undefined ? null : major(x.shareCents), x.note ?? null]);
    }
    const total = entries.reduce((s, x) => s + x.cents, 0);
    rows.push([null, "Total", null, null, { formula: `SUM(E2:E${entries.length + 1})`, result: major(total) }, null, null, null]);
    sheets.push({ name, rows });
    summary.push([name, entries.length, { formula: `'${name}'!E${entries.length + 2}`, result: major(total) }]);
  }
  return [{ name: "Summary", rows: summary }, ...sheets];
}

export function buildCardStatementSheet(csv: string): FixtureSheet {
  const lines = csv.trim().split(/\r?\n/).map((l) => l.split(","));
  const rows: Cell[][] = [lines[0]];
  let total = 0;
  for (const [txn, post, description, amount, ref] of lines.slice(1)) {
    const [y, m, d] = txn.split("-").map(Number);
    const [py, pm, pd] = post.split("-").map(Number);
    const cents = Math.round(Number(amount) * 100);
    total += cents;
    rows.push([new Date(Date.UTC(y, m - 1, d)), new Date(Date.UTC(py, pm - 1, pd)), description, Number(amount), ref]);
  }
  rows.push([null, null, "Total", { formula: `SUM(D2:D${lines.length})`, result: major(total) }, null]);
  return { name: "Statement", rows };
}

/** Plain cell values as ExcelJS reads them back (formulas → cached result). */
export function plainRows(sheet: FixtureSheet): (string | number | Date | null)[][] {
  return sheet.rows.map((r) => r.map((c) => (c !== null && typeof c === "object" && !(c instanceof Date) ? c.result : c)));
}

async function toXlsx(sheets: FixtureSheet[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "MoneyBhai synthetic fixture generator";
  wb.created = wb.modified = new Date(Date.UTC(2026, 0, 1));
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    for (const r of s.rows) ws.addRow(r);
    ws.getRow(s.name === "Summary" ? 3 : 1).font = { bold: true };
    ws.columns.forEach((col, i) => {
      col.width = i === 1 || i === 2 ? 30 : 16;
    });
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        if (cell.value instanceof Date) cell.numFmt = "yyyy-mm-dd";
        else if (typeof cell.value === "number" || (cell.value && typeof cell.value === "object" && "formula" in cell.value)) cell.numFmt = "#,##0.00";
      }),
    );
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

async function readPlain(path: string): Promise<unknown> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  return wb.worksheets.map((ws) => {
    const rows: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      rows[n - 1] = (row.values as unknown[]).slice(1).map((v) => (v && typeof v === "object" && !(v instanceof Date) && "result" in v ? (v as { result: unknown }).result : (v ?? null)));
    });
    return { name: ws.name, rows };
  });
}

async function writeIfChanged(sheets: FixtureSheet[], file: string) {
  const targets = [join(ROOT, "fixtures", "synthetic", "demo", file), join(ROOT, "public", "samples", file)];
  const expected = JSON.stringify(sheets.map((s) => ({ name: s.name, rows: plainRows(s).map((r) => { const out = [...r]; while (out.length && out.at(-1) === null) out.pop(); return out; }) })));
  const bytes = existsSync(targets[0]) && JSON.stringify(await readPlain(targets[0])) === expected ? readFileSync(targets[0]) : await toXlsx(sheets);
  for (const target of targets) {
    mkdirSync(dirname(target), { recursive: true });
    if (!existsSync(target) || !readFileSync(target).equals(bytes)) writeFileSync(target, bytes);
  }
}

async function main() {
  await writeIfChanged(buildHistorySheets(), HISTORY_FILE);
  const csv = readFileSync(join(ROOT, "fixtures", "synthetic", "demo", "rewards-card-2026-10.csv"), "utf8");
  await writeIfChanged([buildCardStatementSheet(csv)], CARD_XLSX_FILE);
  console.log(`Wrote ${HISTORY_FILE} and ${CARD_XLSX_FILE} (synthetic)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
