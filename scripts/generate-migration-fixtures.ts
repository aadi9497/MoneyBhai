/**
 * Synthetic historical workbooks for the migration feature (no real data).
 * Two deliberately different structures:
 *   A. "classic-tracker" (USD): Summary sheet, one sheet per month with a title
 *      row, serial-number formulas, a Total row, a fractional-cent formula, an
 *      Excel floating-point artefact, a refund, custom categories; Income and
 *      Other Entries sheets; a Rules sheet with written rules.
 *   B. "custom-ledger" (GBP): one ledger sheet with Debit/Credit columns,
 *      Bucket / Sub-bucket, card labels, income credits mixed in; Notes; a
 *      pivot-style Totals sheet.
 * Plus the next month's bank statement (CSV) for tracker A.
 * Run: npm run fixtures:migration  (writes fixtures/synthetic/migration/)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";

const FIXED = new Date(Date.UTC(2026, 8, 1));
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

type Line = [date: string, description: string, category: string, amount: number | { formula: string; result: number }, via: string];

const MONTHS: Record<string, { title: string; lines: Line[] }> = {
  "Jun 2026": {
    title: "June 2026 — expenses",
    lines: [
      ["2026-06-02", "Coles groceries", "Groceries", 82.4, "Visa card"],
      ["2026-06-03", "Uber trip", "Transport", 18.5, "Visa card"],
      ["2026-06-05", "Netflix", "Subscriptions", 15.99, "Visa card"],
      ["2026-06-01", "Rent - Oak St", "Rent", 1500, "Everyday account"],
      ["2026-06-14", "Cafe Milano", "Dining", 24, "Visa card"],
      ["2026-06-20", "Coles groceries", "Groceries", 64.1, "Visa card"],
      ["2026-06-22", "Kmart", "Shopping", 45, "Visa card"],
      ["2026-06-25", "Kmart refund", "Shopping", -20, "Visa card"],
    ],
  },
  "Jul 2026": {
    title: "July 2026 — expenses",
    lines: [
      ["2026-07-03", "Coles groceries", "Groceries", 90, "Visa card"],
      ["2026-07-04", "Uber trip", "Transport", 22.3, "Visa card"],
      ["2026-07-05", "Netflix", "Subscriptions", 15.99, "Visa card"],
      ["2026-07-01", "Rent - Oak St", "Rent", 1500, "Everyday account"],
      ["2026-07-18", "Cafe Milano", "Dining", 31.5, "Visa card"],
      ["2026-07-21", "Electricity (my half)", "Utilities", { formula: "120.25/2", result: 60.125 }, "Everyday account"],
      ["2026-07-26", "Pet food", "Pets", 30, "Visa card"],
    ],
  },
  "Aug 2026": {
    title: "August 2026 — expenses",
    lines: [
      ["2026-08-02", "Coles groceries", "Groceries", 71.25, "Visa card"],
      ["2026-08-06", "Uber trip", "Transport", 19.9, "Visa card"],
      ["2026-08-05", "Netflix", "Subscriptions", 15.99, "Visa card"],
      ["2026-08-01", "Rent - Oak St", "Rent", 1500, "Everyday account"],
      ["2026-08-16", "Cafe Milano", "Dining", 27, "Visa card"],
      ["2026-08-19", "Parking", "Transport", { formula: "0.1+0.2", result: 0.1 + 0.2 }, "Visa card"],
      ["2026-08-27", "Pet food", "Pets", 32, "Visa card"],
    ],
  },
};

const value = (a: Line[3]) => (typeof a === "number" ? a : a.result);

export async function classicTrackerWorkbook(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.created = wb.modified = FIXED;
  wb.creator = "MoneyBhai synthetic fixtures";
  const summary = wb.addWorksheet("Summary");
  summary.addRow(["Month", "Income", "Expenses", "Savings"]);
  for (const [name, m] of Object.entries(MONTHS)) {
    const sheet = wb.addWorksheet(name);
    sheet.addRow([m.title]);
    sheet.addRow([]);
    sheet.addRow(["S.No", "Date", "Description", "Category", "Amount", "Paid via"]);
    m.lines.forEach((l, i) => {
      const r = 4 + i;
      sheet.addRow([i === 0 ? 1 : { formula: `A${r - 1}+1`, result: i + 1 }, d(l[0]), l[1], l[2], l[3], l[4]]);
    });
    const last = 3 + m.lines.length;
    const total = m.lines.reduce((s, l) => s + value(l[3]), 0);
    sheet.addRow(["", "", "Total", "", { formula: `SUM(E4:E${last})`, result: total }, ""]);
    summary.addRow([name, { formula: `Income!C2`, result: 5000 }, { formula: `'${name}'!E${last + 1}`, result: total }, { formula: `B${summary.rowCount + 1}-C${summary.rowCount + 1}`, result: 5000 - total }]);
  }
  const income = wb.addWorksheet("Income");
  income.addRow(["Date", "Source", "Amount"]);
  for (const [date, src, amt] of [["2026-06-30", "Acme Corp salary", 5000], ["2026-07-15", "Freelance logo design", 300], ["2026-07-31", "Acme Corp salary", 5000], ["2026-08-31", "Acme Corp salary", 5000]] as const) income.addRow([d(date), src, amt]);
  income.addRow(["", "Total", { formula: "SUM(C2:C5)", result: 15300 }]);
  const other = wb.addWorksheet("Other Entries");
  other.addRow(["Date", "Description", "Type", "Amount"]);
  for (const [date, desc, type, amt] of [["2026-06-10", "Sent to Priya", "Sent", 50], ["2026-07-12", "Received from Sam", "Received", 30], ["2026-08-01", "Transfer to savings", "Transfer", 500], ["2026-08-05", "Vanguard ETF", "Investment", 400]] as const) other.addRow([d(date), desc, type, amt]);
  const rules = wb.addWorksheet("Rules");
  for (const t of ["Coles = Groceries", "Uber -> Transport", "Netflix is Subscriptions", "Anything from the farmers market is Groceries unless I say otherwise"]) rules.addRow([t]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

export async function customLedgerWorkbook(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.created = wb.modified = FIXED;
  wb.creator = "MoneyBhai synthetic fixtures";
  const ledger = wb.addWorksheet("Ledger 2025-26");
  ledger.addRow(["When", "Payee", "Bucket", "Sub-bucket", "Debit", "Credit", "Card"]);
  const rows: [string, string, string, string, number | null, number | null, string][] = [
    ["2026-04-01", "Northwind Payroll", "Income", "Salary", null, 3200, "Current"],
    ["2026-04-03", "Pets at Home", "Pets", "Food", 42, null, "Amex"],
    ["2026-04-08", "Little Oaks School", "Kids", "School", 250, null, "Current"],
    ["2026-04-12", "Next Kids", "Kids", "Clothes", 35.5, null, "Amex"],
    ["2026-04-20", "Garden Centre", "Home", "Garden", 18.75, null, "Amex"],
    ["2026-04-22", "Pets at Home refund", "Pets", "Food", null, 5, "Amex"],
    ["2026-05-01", "Northwind Payroll", "Income", "Salary", null, 3200, "Current"],
    ["2026-05-04", "Pets at Home", "Pets", "Food", 39, null, "Amex"],
    ["2026-05-08", "Little Oaks School", "Kids", "School", 250, null, "Current"],
    ["2026-05-19", "Vet Clinic", "Pets", "Vet", 120, null, "Amex"],
  ];
  for (const r of rows) ledger.addRow(r);
  ledger.addRow(["Total", "", "", "", { formula: "SUM(E2:E11)", result: 754.25 }, { formula: "SUM(F2:F11)", result: 6405 }, ""]);
  const notes = wb.addWorksheet("Notes");
  for (const t of ["Pets at Home is Pets", "School fees go to Kids", "Amazon is tricky: sometimes gifts, sometimes household"]) notes.addRow([t]);
  const totals = wb.addWorksheet("Totals");
  totals.addRow(["Bucket", "Apr", "May"]);
  totals.addRow(["Pets", { formula: "SUMIFS(...)", result: 37 }, { formula: "SUMIFS(...)", result: 159 }]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/**
 * C. "fractional-amounts" (USD): amounts with more decimal places than USD allows (split formulas and
 * floating-point artefacts), a refund with extra decimals, a missing amount (a formula with no stored
 * result) and an invalid amount. Fractional values are rounded automatically; the last two need the user.
 */
export const FRACTIONAL_VALUES: [date: string, description: string, category: string, amount: number][] = [
  ["2026-06-03", "Hardware store", "Household", 53.125],
  ["2026-06-07", "Groceries split", "Groceries", 55.625],
  ["2026-06-11", "Dinner split", "Dining", 37.125],
  ["2026-06-15", "Pharmacy split", "Health", 73.125],
  ["2026-06-20", "Furniture split", "Household", 1012.075],
  ["2026-07-02", "Phone plan split", "Bills", 84.125],
  ["2026-07-05", "Bus fare", "Transport", 1.2799999999999994],
  ["2026-07-08", "Parking meter", "Transport", 0.5099999999999998],
  ["2026-07-12", "Coffee", "Dining", 6.460000000000001],
  ["2026-07-15", "Stamps", "Bills", 0.9800000000000004],
  ["2026-07-20", "Groceries refund split", "Groceries", -12.345],
];

export async function fractionalWorkbook(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.created = wb.modified = FIXED;
  wb.creator = "MoneyBhai synthetic fixtures";
  const sheet = wb.addWorksheet("Expenses");
  sheet.addRow(["Date", "Description", "Category", "Amount"]);
  for (const [date, desc, cat, amount] of FRACTIONAL_VALUES) sheet.addRow([d(date), desc, cat, amount]);
  sheet.addRow([d("2026-07-25"), "Missing amount (formula without a stored result)", "Bills", { formula: "Z1*Z2" }]);
  sheet.addRow([d("2026-07-26"), "Invalid amount", "Bills", "n/a"]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/**
 * D. "ambiguous-history" (USD): a plain ledger with no category or type column, so MoneyBhai's generic
 * rules classify what they can and the rest (an unknown shop, person-to-person transfers, housing
 * amounts) must be decided by the user, across two months.
 */
export const AMBIGUOUS_ROWS: [date: string, description: string, amount: number][] = [
  ["2026-06-01", "RENT OAK ST", -1500],
  ["2026-06-05", "MYSTERY SHOP 42", -45.1],
  ["2026-06-12", "ZELLE TO SAM", -30],
  ["2026-06-15", "CORNER BAKERY", -12.5],
  ["2026-06-30", "ACME CORP SALARY", 5000],
  ["2026-07-01", "RENT OAK ST", -1500],
  ["2026-07-06", "MYSTERY SHOP 42", -38],
  ["2026-07-14", "ZELLE FROM SAM", 30],
  ["2026-07-31", "ACME CORP SALARY", 5000],
];

export async function ambiguousWorkbook(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.created = wb.modified = FIXED;
  wb.creator = "MoneyBhai synthetic fixtures";
  const sheet = wb.addWorksheet("My ledger");
  sheet.addRow(["Date", "Description", "Amount"]);
  for (const [date, desc, amount] of AMBIGUOUS_ROWS) sheet.addRow([d(date), desc, amount]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** The month after tracker A, as a bank CSV (signed amounts, running balance). */
export const SEPTEMBER_STATEMENT = [
  "Date,Description,Amount,Balance",
  "01/09/2026,RENT OAK ST LANDLORD,-1500.00,3500.00",
  "03/09/2026,COLES 1234 SYDNEY,-76.40,3423.60",
  "05/09/2026,NETFLIX.COM,-15.99,3407.61",
  "07/09/2026,UBER *TRIP HELP.UBER.COM,-21.10,3386.51",
  "15/09/2026,CAFE MILANO,-28.00,3358.51",
  "18/09/2026,PETBARN,-33.00,3325.51",
  "22/09/2026,HARBOUR HARDWARE,-12.00,3313.51",
  "30/09/2026,ACME CORP SALARY,5000.00,8313.51",
].join("\n");

/**
 * A September statement for the housing scenario: the rent is paid in full to the landlord by a
 * person-to-person transfer (the user's share is half), the electricity bill is split, the user's WiFi
 * share goes to a housemate, and renters insurance is on no statement at all.
 */
export const HOUSING_STATEMENT = [
  "Date,Description,Amount,Balance",
  "01/09/2026,ZELLE TO OAK ST LANDLORD,-2044.00,2956.00",
  "05/09/2026,CITY POWER ELECTRIC,-116.00,2840.00",
  "10/09/2026,ZELLE TO SAM WIFI SHARE,-25.00,2815.00",
  "15/09/2026,COLES 1234 SYDNEY,-76.40,2738.60",
  "30/09/2026,ACME CORP SALARY,5000.00,7738.60",
].join("\n");

async function main() {
  const dir = join(process.cwd(), "fixtures", "synthetic", "migration");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "classic-tracker-2026-06-to-08.xlsx"), await classicTrackerWorkbook());
  writeFileSync(join(dir, "custom-ledger-2026-04-to-05.xlsx"), await customLedgerWorkbook());
  writeFileSync(join(dir, "everyday-account-2026-09.csv"), `${SEPTEMBER_STATEMENT}\n`);
  writeFileSync(join(dir, "housing-account-2026-09.csv"), `${HOUSING_STATEMENT}\n`);
  writeFileSync(join(dir, "ambiguous-history-2026-06-to-07.xlsx"), await ambiguousWorkbook());
  writeFileSync(join(dir, "fractional-amounts-2026-06-to-07.xlsx"), await fractionalWorkbook());
  console.log(`Wrote synthetic migration fixtures to ${dir}`);
}

if (process.argv[1]?.includes("generate-migration-fixtures")) void main();
