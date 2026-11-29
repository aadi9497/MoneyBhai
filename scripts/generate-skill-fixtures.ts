/**
 * Deterministic generator for the SYNTHETIC documents used to verify the
 * moneybhai-financial-reconciliation skill (fixtures/reconciliation-skill/).
 *
 * Everything is fictional: people, institutions, account numbers and amounts.
 * The formats are deliberately unfamiliar to the importer:
 *
 *  - lotus-bank-savings-2026-09.csv           metadata lines, DD/MM/YYYY, Withdrawal/Deposit columns, running balance
 *  - lotus-bank-savings-2026-09-15-to-30.csv  an overlapping second download (must not double count)
 *  - orbit-credit-card-2026-09.xlsx           metadata rows, real Excel dates, unsigned amounts + Dr/Cr column, formula total row
 *  - wanderlust-travel-card-2026-09.pdf       text-based PDF, USD, "DD MMM YYYY", DR/CR suffixes, stated totals and balances
 *  - notes-september-2026.txt                 the user's written notes (someone else paid; cash already counted)
 *  - expense-tracker-2026-jul-aug.xlsx        the user's own historical tracker (generic format, positive amounts + Type)
 *
 *   npm run skill:fixtures
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "reconciliation-skill", "documents");
mkdirSync(ROOT, { recursive: true });
const FIXED = new Date(Date.UTC(2026, 9, 1, 9, 0, 0));
const d = (day: number, month = 9) => new Date(Date.UTC(2026, month - 1, day));

function writeIfChanged(name: string, data: string | Uint8Array, compare?: (old: Buffer) => boolean) {
  const path = join(ROOT, name);
  if (existsSync(path)) {
    const old = readFileSync(path);
    const same = compare ? compare(old) : Buffer.compare(old, Buffer.from(data)) === 0;
    if (same) return console.log(`= ${name} (unchanged)`);
  }
  writeFileSync(path, data);
  console.log(`✎ ${name}`);
}

// ---------------------------------------------------------------------------
// Lotus Bank savings (CSV)
// ---------------------------------------------------------------------------

interface BankRow {
  day: number;
  narration: string;
  ref: string;
  out?: string;
  in?: string;
}
const BANK: BankRow[] = [
  { day: 1, narration: "NEFT SALARY NORTHWIND ANALYTICS", ref: "NEFT90011", in: "185000.00" },
  { day: 2, narration: "GREENVIEW RESIDENCY RENT", ref: "IMPS40021", out: "60000.00" },
  { day: 5, narration: "CITYPOWER ELECTRICITY BILL", ref: "BBPS70051", out: "3200.00" },
  { day: 7, narration: "TIFFINBOX DELIVERY", ref: "UPI610071", out: "850.00" },
  { day: 10, narration: "CREDIT CARD PAYMENT XX9021", ref: "AUTO10101", out: "42310.00" },
  { day: 12, narration: "SIP BRIGHTFUND MUTUAL FUND", ref: "NACH12012", out: "15000.00" },
  { day: 15, narration: "UPI-RAHUL SHARMA-DINNER SPLIT", ref: "UPI615151", in: "1400.00" },
  { day: 15, narration: "UPI-ANANYA RAO-RENT SHARE", ref: "UPI615152", in: "30000.00" },
  { day: 18, narration: "TRANSFER TO FOREX CARD XX7788", ref: "IMPS18181", out: "40000.00" },
  { day: 20, narration: "ATM CASH WITHDRAWAL", ref: "ATM202001", out: "5000.00" },
  { day: 22, narration: "INTEREST CREDIT", ref: "", in: "412.50" },
  { day: 25, narration: "FRESHMART SUPERMARKET", ref: "POS252501", out: "4250.75" },
  { day: 26, narration: "DR MEHTA CLINIC", ref: "UPI626261", out: "1500.00" },
  { day: 28, narration: "FRESHMART SUPERMARKET REFUND", ref: "POS282801", in: "620.00" },
  { day: 29, narration: "PHARMA PLUS CHEMIST", ref: "POS292901", out: "1180.00" },
];
const OPENING_CENTS = 5_000_000;
const cents = (s: string) => {
  const [w, f = ""] = s.split(".");
  return Number(w) * 100 + Number(f.padEnd(2, "0"));
};
const fmt = (c: number) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;

function bankCsv(rows: BankRow[], from: number, to: number) {
  let bal = OPENING_CENTS;
  const lines: string[] = [];
  const dd = (day: number) => `${String(day).padStart(2, "0")}/09/2026`;
  const body: string[] = [];
  let openingForRange = OPENING_CENTS;
  for (const r of rows) {
    if (r.day < from) {
      bal += r.in ? cents(r.in) : -cents(r.out!);
      openingForRange = bal;
      continue;
    }
    if (r.day > to) break;
    bal += r.in ? cents(r.in) : -cents(r.out!);
    body.push([dd(r.day), dd(r.day), `"${r.narration}"`, r.ref, r.out ?? "", r.in ?? "", fmt(bal)].join(","));
  }
  lines.push("Lotus Bank Ltd - Savings Account Statement (SYNTHETIC TEST DATA)");
  lines.push("Account Holder,A. Synthetic");
  lines.push("Account Number,XXXXXXXX4417");
  lines.push(`Statement Period,${dd(from)} to ${dd(to)}`);
  lines.push(`Opening Balance,${fmt(openingForRange)}`);
  lines.push("");
  lines.push("Txn Date,Value Date,Narration,Chq/Ref No,Withdrawal (Dr),Deposit (Cr),Closing Balance");
  lines.push(...body);
  lines.push(`Closing Balance,,,,,,${fmt(bal)}`);
  return lines.join("\n") + "\n";
}
writeIfChanged("lotus-bank-savings-2026-09.csv", bankCsv(BANK, 1, 30));
writeIfChanged("lotus-bank-savings-2026-09-15-to-30.csv", bankCsv(BANK, 15, 30));

// ---------------------------------------------------------------------------
// Orbit credit card (XLSX)
// ---------------------------------------------------------------------------

const CARD: [Date, Date, string, number, "Dr" | "Cr"][] = [
  [d(31, 8), d(1), "CINEPLEX MOVIES", 600, "Dr"],
  [d(3), d(4), "MORNING BREW CAFE", 420, "Dr"],
  [d(6), d(7), "CITYRIDE CABS", 380, "Dr"],
  [d(8), d(9), "SPICE ROUTE RESTAURANT", 4200, "Dr"],
  [d(11), d(11), "PAYMENT RECEIVED - THANK YOU", 42310, "Cr"],
  [d(14), d(15), "URBAN THREADS APPAREL", 3499, "Dr"],
  [d(16), d(17), "URBAN THREADS APPAREL REFUND", 1200, "Cr"],
  [d(19), d(19), "STREAMFLIX SUBSCRIPTION", 649, "Dr"],
  [d(21), d(22), "QUICKFUEL PETROL", 2000, "Dr"],
  [d(24), d(25), "GADGET HUB ELECTRONICS", 12999, "Dr"],
  [d(26), d(26), "CASHBACK CREDIT", 250, "Cr"],
  [d(27), d(28), "MORNING BREW CAFE", 420, "Dr"],
  [d(27), d(28), "MORNING BREW CAFE", 420, "Dr"],
];

async function cardXlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Synthetic fixture";
  wb.created = wb.modified = FIXED;
  const ws = wb.addWorksheet("Statement");
  ws.addRow(["Orbit Bank - Credit Card Statement (SYNTHETIC TEST DATA)"]);
  ws.addRow(["Card Number: XXXX XXXX XXXX 9021"]);
  ws.addRow(["Statement Period: 01/09/2026 - 30/09/2026"]);
  ws.addRow(["Payment Due Date: 18/10/2026"]);
  ws.addRow([]);
  ws.addRow(["Trans. Date", "Posting Date", "Transaction Details", "Amount (INR)", "Dr / Cr"]);
  const first = ws.rowCount + 1;
  for (const [t, p, desc, amt, dc] of CARD) ws.addRow([t, p, desc, amt, dc]);
  const last = ws.rowCount;
  const debits = CARD.filter((c) => c[4] === "Dr").reduce((a, c) => a + c[3], 0);
  ws.addRow(["", "", "Total Debits", { formula: `SUMIF(E${first}:E${last},"Dr",D${first}:D${last})`, result: debits }, ""]);
  ws.getColumn(1).numFmt = "dd/mm/yyyy";
  ws.getColumn(2).numFmt = "dd/mm/yyyy";
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

async function cellsOf(data: Uint8Array | Buffer): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  return JSON.stringify(wb.worksheets.map((s) => ({ name: s.name, rows: s.getSheetValues() })));
}

// ---------------------------------------------------------------------------
// Wanderlust travel card (text-based PDF)
// ---------------------------------------------------------------------------

function travelPdf(): Uint8Array {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  doc.setCreationDate(FIXED);
  doc.setFileId("4D6F6E65794268616953796E74686574");
  doc.setProperties({ title: "Wanderlust Travel Card statement (synthetic)", creator: "Synthetic fixture" });
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("Wanderlust Travel Card - Monthly Statement", 15, 20);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text("Cardholder: A. Synthetic   Card ending 7788   Currency: USD", 15, 28);
  doc.text("Statement period: 01 Sep 2026 to 30 Sep 2026", 15, 34);
  doc.text("Opening balance", 15, 44);
  doc.text("0.00", 175, 44, { align: "right" });
  doc.setFont("helvetica", "bold");
  doc.text("Date", 15, 54);
  doc.text("Description", 50, 54);
  doc.text("Amount", 175, 54, { align: "right" });
  doc.setFont("helvetica", "normal");
  const rows: [string, string, string][] = [
    ["18 Sep 2026", "CARD LOAD FROM LOTUS BANK", "480.00 CR"],
    ["19 Sep 2026", "HARBOURVIEW HOTEL", "210.00 DR"],
    ["20 Sep 2026", "METRO TRANSIT FARE", "12.50 DR"],
    ["21 Sep 2026", "NOODLE HOUSE", "38.40 DR"],
    ["22 Sep 2026", "AIRPORT DUTY FREE", "95.00 DR"],
  ];
  rows.forEach(([date, desc, amt], i) => {
    const y = 62 + i * 7;
    doc.text(date, 15, y);
    doc.text(desc, 50, y);
    doc.text(amt, 175, y, { align: "right" });
  });
  const totals: [string, string][] = [
    ["Total debits", "355.90"],
    ["Total credits", "480.00"],
    ["Closing balance", "124.10"],
  ];
  totals.forEach(([label, amt], i) => {
    const y = 104 + i * 7;
    doc.text(label, 15, y);
    doc.text(amt, 175, y, { align: "right" });
  });
  doc.setFontSize(8);
  doc.text("Synthetic document generated for testing MoneyBhai. Not a real statement.", 15, 135);
  return new Uint8Array(doc.output("arraybuffer"));
}

// ---------------------------------------------------------------------------
// Written notes (plain text)
// ---------------------------------------------------------------------------

const NOTES = `My notes for September 2026 (synthetic)
13/09/2026  Movie tickets - Priya paid 900.00 for both of us, my share is 300.00
14/09/2026  Haircut, paid cash 400.00 (from the ATM cash)
Remember: Priya still owes me her part of the Spice Route dinner.
`;

// ---------------------------------------------------------------------------
// The user's own historical tracker (generic XLSX)
// ---------------------------------------------------------------------------

const HISTORY: Record<string, [Date, string, string, string, number, string, number | null, string][]> = {
  "Jul 2026": [
    [d(1, 7), "NEFT SALARY NORTHWIND ANALYTICS", "", "Income", 185000, "Lotus Bank Savings", null, ""],
    [d(2, 7), "GREENVIEW RESIDENCY RENT", "Rent", "Expense", 60000, "Lotus Bank Savings", 30000, "Flat shared with Ananya"],
    [d(3, 7), "UPI-ANANYA RAO-RENT SHARE", "", "Money received", 30000, "Lotus Bank Savings", null, "Ananya's half"],
    [d(6, 7), "FRESHMART SUPERMARKET", "Household", "Expense", 5120.4, "Lotus Bank Savings", null, ""],
    [d(9, 7), "TIFFINBOX DELIVERY", "Food", "Expense", 1240, "Lotus Bank Savings", null, ""],
    [d(12, 7), "SIP BRIGHTFUND MUTUAL FUND", "", "Investment", 15000, "Lotus Bank Savings", null, ""],
    [d(20, 7), "CITYRIDE CABS", "Transport", "Expense", 560, "Lotus Bank Savings", null, ""],
  ],
  "Aug 2026": [
    [d(1, 8), "NEFT SALARY NORTHWIND ANALYTICS", "", "Income", 185000, "Lotus Bank Savings", null, ""],
    [d(2, 8), "GREENVIEW RESIDENCY RENT", "Rent", "Expense", 60000, "Lotus Bank Savings", 30000, "Flat shared with Ananya"],
    [d(3, 8), "UPI-ANANYA RAO-RENT SHARE", "", "Money received", 30000, "Lotus Bank Savings", null, "Ananya's half"],
    [d(7, 8), "FRESHMART SUPERMARKET", "Household", "Expense", 4380.25, "Lotus Bank Savings", null, ""],
    [d(12, 8), "SIP BRIGHTFUND MUTUAL FUND", "", "Investment", 15000, "Lotus Bank Savings", null, ""],
    [d(13, 8), "PHARMA PLUS CHEMIST", "Miscellaneous", "Expense", 760, "Lotus Bank Savings", null, ""],
    [d(22, 8), "MORNING BREW CAFE", "Food", "Expense", 380, "Lotus Bank Savings", null, ""],
  ],
};

async function historyXlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Synthetic fixture";
  wb.created = wb.modified = FIXED;
  for (const [name, rows] of Object.entries(HISTORY)) {
    const ws = wb.addWorksheet(name);
    ws.addRow(["Date", "Description", "Category", "Type", "Amount", "Account", "My share", "Notes"]);
    for (const r of rows) ws.addRow(r);
    const n = rows.length + 1;
    const total = rows.reduce((a, r) => a + Math.round(r[4] * 100), 0) / 100;
    ws.addRow(["", "Total", "", "", { formula: `SUM(E2:E${n})`, result: total }, "", "", ""]);
    ws.getColumn(1).numFmt = "dd/mm/yyyy";
  }
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

/** XLSX archives embed timestamps, so workbooks are compared by cell content and rewritten only when it changes. */
async function writeWorkbook(name: string, data: Uint8Array) {
  const path = join(ROOT, name);
  const same = existsSync(path) && (await cellsOf(readFileSync(path))) === (await cellsOf(data));
  writeIfChanged(name, data, () => same);
}

await writeWorkbook("orbit-credit-card-2026-09.xlsx", await cardXlsx());
writeIfChanged("wanderlust-travel-card-2026-09.pdf", travelPdf());
writeIfChanged("notes-september-2026.txt", NOTES);
await writeWorkbook("expense-tracker-2026-jul-aug.xlsx", await historyXlsx());
