/**
 * Deterministic generator for MoneyBhai's SYNTHETIC financial fixtures.
 *
 *   npm run fixtures:generate
 *
 * Everything produced here is fictional: people, employers, merchants, account
 * numbers and amounts are invented. Running the script twice produces
 * byte-identical files (a seeded PRNG is used, no clock or randomness), and
 * tests/fixtures.test.ts fails if the committed files drift from this source.
 *
 * Written in erasable TypeScript so Node runs it directly (no build step).
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FIXTURE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "synthetic");
/** Public copies of the sample statements so demo visitors can download and import them. */
export const PUBLIC_SAMPLES_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "samples");

// ---------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------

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

/** Random integer number of cents in [min, max] (inclusive), in steps of `step`. */
function centsBetween(rand: () => number, min: number, max: number, step = 5): number {
  const steps = Math.floor((max - min) / step);
  return min + Math.floor(rand() * (steps + 1)) * step;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return iso(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function toDmy(isoDate: string, sep: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}${sep}${m}${sep}${y}`;
}

/** Format cents as a plain decimal, optionally with thousands grouping / decimal comma. */
function formatCents(cents: number, opts: { group?: boolean; decimalComma?: boolean } = {}): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  let whole = String(Math.floor(abs / 100));
  if (opts.group) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, opts.decimalComma ? "." : ",");
  const fraction = pad(abs % 100);
  return `${negative ? "-" : ""}${whole}${opts.decimalComma ? "," : "."}${fraction}`;
}

function csvLine(cells: string[], delimiter = ","): string {
  return cells
    .map((cell) => (/["\n]/.test(cell) || cell.includes(delimiter) ? `"${cell.replace(/"/g, '""')}"` : cell))
    .join(delimiter);
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// ---------------------------------------------------------------------------
// Manifest types (validated by src/lib/fixtures/schema.ts)
// ---------------------------------------------------------------------------

type FixtureSet = "demo" | "acceptance";

interface ScenarioRef {
  file: string;
  /** 1-based data row (header excluded). */
  row: number;
}

interface Scenario {
  id: string;
  fixtureSet: FixtureSet;
  title: string;
  expectedHandling: string;
  refs: ScenarioRef[];
}

interface FileEntry {
  path: string;
  fixtureSet: FixtureSet;
  accountId: string;
  format: string;
  period: { start: string; end: string };
  rows: number;
  sha256: string;
  openingBalance?: string;
  closingBalance?: string;
}

// ---------------------------------------------------------------------------
// Statement formats — three deliberately different layouts
// ---------------------------------------------------------------------------

export const FORMATS = {
  "checking-dmy-debit-credit-v1": {
    description: "Bank account export: DD/MM/YYYY dates, separate Debit and Credit columns, grouped thousands, running balance.",
    delimiter: ",",
    columns: ["Date", "Description", "Debit", "Credit", "Balance"],
    dateFormat: "DD/MM/YYYY",
    decimalSeparator: ".",
    amountConvention: "separate-debit-credit",
  },
  "card-iso-signed-v1": {
    description: "Credit card export: ISO dates with separate transaction and posting dates; positive amounts are charges, negative amounts are credits.",
    delimiter: ",",
    columns: ["Transaction Date", "Posting Date", "Description", "Amount", "Reference"],
    dateFormat: "YYYY-MM-DD",
    decimalSeparator: ".",
    amountConvention: "signed-positive-is-debit",
  },
  "wallet-semicolon-decimal-comma-v1": {
    description: "European multi-currency travel card export: semicolon-delimited, DD.MM.YYYY dates, decimal comma; negative amounts are spending.",
    delimiter: ";",
    columns: ["Datum", "Beschreibung", "Währung", "Betrag", "Saldo"],
    dateFormat: "DD.MM.YYYY",
    decimalSeparator: ",",
    amountConvention: "signed-negative-is-debit",
  },
} as const;

type FormatId = keyof typeof FORMATS;

// ---------------------------------------------------------------------------
// Statement builders
// ---------------------------------------------------------------------------

interface CheckingEvent {
  date: string;
  description: string;
  /** Positive cents. Exactly one of debit / credit. */
  debit?: number;
  credit?: number;
  scenario?: string;
}

interface CardEvent {
  txnDate: string;
  postDate: string;
  description: string;
  /** Signed cents: positive = charge, negative = credit. */
  amount: number;
  scenario?: string;
}

interface WalletEvent {
  date: string;
  description: string;
  /** Signed cents: negative = spending. */
  amount: number;
  scenario?: string;
}

interface BuiltFile {
  content: string;
  rows: number;
  scenarioRows: Map<string, number[]>;
  openingBalance?: number;
  closingBalance?: number;
}

function collectScenario(map: Map<string, number[]>, scenario: string | undefined, row: number) {
  if (!scenario) return;
  map.set(scenario, [...(map.get(scenario) ?? []), row]);
}

function buildChecking(events: CheckingEvent[], openingBalance: number): BuiltFile {
  const fmt = FORMATS["checking-dmy-debit-credit-v1"];
  const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date));
  const lines = [csvLine([...fmt.columns])];
  const scenarioRows = new Map<string, number[]>();
  let balance = openingBalance;
  sorted.forEach((event, index) => {
    if ((event.debit === undefined) === (event.credit === undefined)) {
      throw new Error(`Checking event needs exactly one of debit/credit: ${event.description}`);
    }
    balance += (event.credit ?? 0) - (event.debit ?? 0);
    lines.push(
      csvLine([
        toDmy(event.date, "/"),
        event.description,
        event.debit !== undefined ? formatCents(event.debit, { group: true }) : "",
        event.credit !== undefined ? formatCents(event.credit, { group: true }) : "",
        formatCents(balance, { group: true }),
      ]),
    );
    collectScenario(scenarioRows, event.scenario, index + 1);
  });
  return { content: lines.join("\n") + "\n", rows: sorted.length, scenarioRows, openingBalance, closingBalance: balance };
}

function buildCard(events: CardEvent[], refPrefix: string): BuiltFile {
  const fmt = FORMATS["card-iso-signed-v1"];
  const sorted = [...events].sort((a, b) => a.postDate.localeCompare(b.postDate) || a.txnDate.localeCompare(b.txnDate));
  const lines = [csvLine([...fmt.columns])];
  const scenarioRows = new Map<string, number[]>();
  sorted.forEach((event, index) => {
    const reference = `${refPrefix}${event.postDate.replace(/-/g, "").slice(2)}${pad(index + 1, 3)}`;
    lines.push(csvLine([event.txnDate, event.postDate, event.description, formatCents(event.amount), reference]));
    collectScenario(scenarioRows, event.scenario, index + 1);
  });
  return { content: lines.join("\n") + "\n", rows: sorted.length, scenarioRows };
}

function buildWallet(events: WalletEvent[], currency: string, openingBalance: number): BuiltFile {
  const fmt = FORMATS["wallet-semicolon-decimal-comma-v1"];
  const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date));
  const lines = [csvLine([...fmt.columns], fmt.delimiter)];
  const scenarioRows = new Map<string, number[]>();
  let balance = openingBalance;
  sorted.forEach((event, index) => {
    balance += event.amount;
    lines.push(
      csvLine(
        [
          toDmy(event.date, "."),
          event.description,
          currency,
          formatCents(event.amount, { decimalComma: true }),
          formatCents(balance, { group: true, decimalComma: true }),
        ],
        fmt.delimiter,
      ),
    );
    collectScenario(scenarioRows, event.scenario, index + 1);
  });
  return { content: lines.join("\n") + "\n", rows: sorted.length, scenarioRows, openingBalance, closingBalance: balance };
}

// ---------------------------------------------------------------------------
// Demo persona: "Sam Demo" — shares a flat with a roommate, has a salary,
// occasional freelance work, a rewards credit card and a September trip.
// ---------------------------------------------------------------------------

const YEAR = 2026;
const DEMO_MONTHS = [8, 9, 10] as const;

const SCENARIO_TEXT: Record<string, Omit<Scenario, "id" | "fixtureSet" | "refs">> = {
  "salary": { title: "Monthly salary", expectedHandling: "Income (salary) once the user confirms the income source." },
  "freelance-income": { title: "Freelance invoice payment", expectedHandling: "Freelance income after user confirmation." },
  "housing-full-bill": {
    title: "Full rent paid by the user for a shared flat",
    expectedHandling: "Ask for the user's final personal share every month; never reuse last month's split. Only the confirmed share counts as Rent.",
  },
  "utility-shared": {
    title: "Shared utility bill paid in full",
    expectedHandling: "Ask for the personal share each month; the roommate's portion is a receivable, not spending.",
  },
  "roommate-reimbursement": {
    title: "Roommate transfers their share of rent and utilities",
    expectedHandling: "Settlement of receivables — not income and must not reduce already-adjusted expenses again.",
  },
  "card-repayment": {
    title: "Credit card repayment (both sides)",
    expectedHandling: "Transfer between the user's own accounts. Contributes zero spending; pair the bank debit with the card credit.",
  },
  "internal-transfer": {
    title: "Transfer to / from the user's own savings account",
    expectedHandling: "Internal transfer — neither income nor expense. Savings statement is not supplied, so coverage is flagged.",
  },
  "investment": { title: "Brokerage contribution", expectedHandling: "Investment contribution, tracked separately from expenses." },
  "p2p-ambiguous": {
    title: "Person-to-person payment with unclear purpose",
    expectedHandling: "Pending clarification — purpose cannot be inferred from the counterparty name or platform.",
  },
  "cash-withdrawal": {
    title: "ATM cash withdrawal",
    expectedHandling: "Handled according to the user's approved cash policy (withdrawal-based or cash-wallet).",
  },
  "interest-unconfirmed": {
    title: "Small interest credit",
    expectedHandling: "Not assumed to be income until the user confirms the treatment.",
  },
  "genuine-identical-purchases": {
    title: "Two identical coffees on the same day",
    expectedHandling: "Genuine independent purchases — distinct statement references, so both are kept (not deduplicated).",
  },
  "posted-next-month": {
    title: "Purchase posted in the following month",
    expectedHandling: "Belongs to the month of the transaction date, not the posting date or statement.",
  },
  "refund-prior-month": {
    title: "Merchant refund for a previous month's purchase",
    expectedHandling: "Negative Shopping expense dated in the refund month; the earlier (closed) month is not modified.",
  },
  "cashback": {
    title: "Card cashback credit",
    expectedHandling: "Tracked separately as cashback; does not reduce spending unless the user approves that policy.",
  },
  "subscription-price-change": {
    title: "Streaming subscription price increase",
    expectedHandling: "Recurring subscription detected; price change from 15.49 to 17.99 surfaced as an insight.",
  },
  "shared-dinner": {
    title: "Dinner paid in full for three people",
    expectedHandling: "Shared expense: only the confirmed personal share is Food spending; others' shares become receivables.",
  },
  "partial-reimbursement": {
    title: "One participant repays their share of the shared dinner",
    expectedHandling: "Settlement against that participant's receivable; the other participant still owes their share.",
  },
  "international-self-transfer": {
    title: "Loading the user's own EUR travel card from the USD account",
    expectedHandling: "International self-transfer (not spending). Both sides should be paired.",
  },
  "fx-rate-needed": {
    title: "EUR spending on a USD-based profile",
    expectedHandling: "Statement gives no USD settlement amount: ask the user to confirm the conversion. Never invent a rate.",
  },
  "fee-travel": {
    title: "ATM fee while travelling",
    expectedHandling: "Fee assigned to the underlying travel purpose where the user's policy allows, otherwise Miscellaneous.",
  },
  "missing-coverage": {
    title: "Accounts configured without statements",
    expectedHandling: "Savings and brokerage statements are not supplied: coverage must be flagged, never assumed to be zero activity.",
  },
};

function demoCheckingEvents(month: number, cardRepayment: number): CheckingEvent[] {
  const d = (day: number) => iso(YEAR, month, day);
  const electricity = { 8: 12840, 9: 14175, 10: 9620 }[month]!;
  const internet = 7000;
  const events: CheckingEvent[] = [
    { date: d(1), description: "MAPLE COURT APTS RENT ACH", debit: 240000, scenario: "housing-full-bill" },
    { date: d(3), description: "CITY POWER & LIGHT AUTOPAY", debit: electricity, scenario: "utility-shared" },
    { date: d(5), description: "FIBERLINK INTERNET", debit: internet, scenario: "utility-shared" },
    { date: d(12), description: "SKYTEL MOBILE BILL", debit: 4500 },
    { date: d(20), description: "RWDS CARD PAYMENT - THANK YOU", debit: cardRepayment, scenario: "card-repayment" },
    { date: d(28), description: "NORTHWIND DATA LLC PAYROLL", credit: 485000, scenario: "salary" },
    { date: d(29), description: "TRANSFER TO SAVINGS XX3307", debit: 50000, scenario: "internal-transfer" },
    { date: d(29), description: "BRIGHTVEST BROKERAGE ACH", debit: 40000, scenario: "investment" },
    { date: d(daysInMonth(YEAR, month)), description: "INTEREST PAYMENT", credit: { 8: 42, 9: 47, 10: 39 }[month]!, scenario: "interest-unconfirmed" },
  ];
  // Roommate Jordan pays half of rent + utilities. In October only the rent half arrives.
  const roommate = month === 10 ? 120000 : 120000 + Math.round((electricity + internet) / 2);
  events.push({ date: d(6), description: "SWIFTPAY FROM JORDAN LEE", credit: roommate, scenario: "roommate-reimbursement" });

  if (month === 8) {
    events.push({ date: d(7), description: "ATM WITHDRAWAL 5TH AVE", debit: 10000, scenario: "cash-withdrawal" });
    events.push({ date: d(25), description: "SWIFTPAY TO PRIYA SHAH CONCERT", debit: 4500, scenario: "p2p-ambiguous" });
  }
  if (month === 9) {
    events.push({ date: d(10), description: "FOREX CARD LOAD TRAVEL CARD XX7710", debit: 65000, scenario: "international-self-transfer" });
    events.push({ date: d(22), description: "PIXELCRAFT STUDIO INV-0912", credit: 65000, scenario: "freelance-income" });
  }
  if (month === 10) {
    events.push({ date: d(15), description: "TRANSFER FROM SAVINGS XX3307", credit: 30000, scenario: "internal-transfer" });
    events.push({ date: d(26), description: "SWIFTPAY FROM PRIYA SHAH", credit: 6000, scenario: "partial-reimbursement" });
  }
  return events;
}

function demoCardEvents(month: number, rand: () => number): CardEvent[] {
  const d = (day: number) => iso(YEAR, month, day);
  const charge = (day: number, description: string, amount: number, scenario?: string, lag = 1): CardEvent => ({
    txnDate: d(day),
    postDate: addDays(d(day), lag),
    description,
    amount,
    scenario,
  });
  const events: CardEvent[] = [];
  const last = daysInMonth(YEAR, month);

  for (const day of [2, 9, 16, 23]) events.push(charge(day, "GREENLEAF GROCERS #212", centsBetween(rand, 5200, 11800)));
  for (let i = 0; i < 7; i++) events.push(charge(1 + Math.floor(rand() * 27), "BEAN THERE CAFE", centsBetween(rand, 425, 675, 5)));
  events.push(charge(4, "METRO TRANSIT RELOAD", 4000));
  for (let i = 0; i < 2; i++) events.push(charge(3 + Math.floor(rand() * 24), "CITYRIDE TRIP", centsBetween(rand, 1200, 2800)));
  events.push(charge(1, "IRONPEAK GYM MEMBERSHIP", 3900));
  events.push(charge(9, "STREAMFLIX.COM", month === 10 ? 1799 : 1549, "subscription-price-change"));
  events.push(charge(11, "CLOUDBOX STORAGE", 299));
  events.push(charge(6 + Math.floor(rand() * 20), "LUCKY NOODLE BAR", centsBetween(rand, 2400, 3800)));
  events.push(charge(21, "PAYMENT RECEIVED - THANK YOU", 0, "card-repayment", 0)); // amount filled in later

  if (month === 8) {
    events.push(charge(14, "TANDOORI NIGHTS", 5640));
    events.push(charge(19, "URBAN THREADS", 8450));
    events.push(charge(last, "LUCKY NOODLE BAR", 3120, "posted-next-month")); // posts 1 Sep
  }
  if (month === 9) {
    events.push(charge(3, "URBAN THREADS REFUND", -3450, "refund-prior-month"));
    events.push(charge(20, "HOMEWORKS SUPPLY", 2375));
    events.push(charge(28, "CASHBACK REWARD CREDIT", -1240, "cashback", 0));
    events.push(charge(last, "GREENLEAF GROCERS #212", 4710, "posted-next-month")); // posts 1 Oct
  }
  if (month === 10) {
    events.push(charge(8, "VOLTA ELECTRONICS", 12999));
    events.push(charge(14, "BEAN THERE CAFE", 540, "genuine-identical-purchases"));
    events.push(charge(14, "BEAN THERE CAFE", 540, "genuine-identical-purchases"));
    events.push(charge(18, "TANDOORI NIGHTS", 18000, "shared-dinner"));
    events.push(charge(21, "CITYCARE PHARMACY", 1860));
  }
  return events;
}

function demoWalletEvents(): WalletEvent[] {
  const d = (day: number) => iso(YEAR, 9, day);
  return [
    { date: d(10), description: "AUFLADUNG VON USD-KONTO", amount: 60000, scenario: "international-self-transfer" },
    { date: d(12), description: "AEROPORTO METRO LISBOA", amount: -650, scenario: "fx-rate-needed" },
    { date: d(12), description: "HOTEL ALFAMA LISBOA", amount: -31200, scenario: "fx-rate-needed" },
    { date: d(13), description: "CAFE DO RIO LISBOA", amount: -840 },
    { date: d(13), description: "TASCA DO BAIRRO", amount: -3850 },
    { date: d(14), description: "MUSEU NACIONAL DO AZULEJO", amount: -800 },
    { date: d(15), description: "MERCADO CENTRAL LISBOA", amount: -2135 },
    { date: d(16), description: "TUK TOURS LISBOA", amount: -4500 },
    { date: d(17), description: "ATM FEE NON-NETWORK", amount: -250, scenario: "fee-travel" },
    { date: d(17), description: "ATM WITHDRAWAL LISBOA", amount: -4000, scenario: "cash-withdrawal" },
  ];
}

// ---------------------------------------------------------------------------
// Acceptance fixture — spec §42, June 2026
// ---------------------------------------------------------------------------

function acceptanceChecking(): CheckingEvent[] {
  const d = (day: number) => iso(YEAR, 6, day);
  return [
    { date: d(1), description: "MAPLE COURT APTS RENT ACH", debit: 100000, scenario: "acc-rent" },
    { date: d(5), description: "RWDS CARD PAYMENT - THANK YOU", debit: 50000, scenario: "acc-card-repayment" },
    { date: d(15), description: "BRIGHTVEST BROKERAGE ACH", debit: 40000, scenario: "acc-investment" },
    { date: d(20), description: "SWIFTPAY FROM PRIYA SHAH", credit: 6000, scenario: "acc-reimbursement" },
    { date: d(30), description: "NORTHWIND DATA LLC PAYROLL", credit: 300000, scenario: "acc-salary" },
  ];
}

function acceptanceCard(): CardEvent[] {
  const d = (day: number) => iso(YEAR, 6, day);
  return [
    { txnDate: d(6), postDate: d(6), description: "PAYMENT RECEIVED - THANK YOU", amount: -50000, scenario: "acc-card-repayment" },
    { txnDate: d(10), postDate: d(11), description: "TANDOORI NIGHTS", amount: 18000, scenario: "acc-shared-restaurant" },
    { txnDate: d(12), postDate: d(13), description: "GREENLEAF GROCERS #212", amount: 8000, scenario: "acc-grocery" },
    { txnDate: d(18), postDate: d(19), description: "GREENLEAF GROCERS #212 REFUND", amount: -2000, scenario: "acc-grocery-refund" },
  ];
}

const ACCEPTANCE_SCENARIOS: Record<string, Omit<Scenario, "id" | "fixtureSet" | "refs">> = {
  "acc-salary": { title: "Salary 3,000 USD", expectedHandling: "Income: +3,000.00" },
  "acc-shared-restaurant": {
    title: "Shared restaurant payment 180 USD, personal share 60 USD",
    expectedHandling: "Food expense 60.00; receivables 60.00 from each of two participants.",
  },
  "acc-reimbursement": {
    title: "Reimbursement received 60 USD",
    expectedHandling: "Settles one participant's receivable. Zero income, zero expense reduction.",
  },
  "acc-grocery": { title: "Grocery expense 80 USD", expectedHandling: "Household expense +80.00" },
  "acc-grocery-refund": { title: "Grocery refund 20 USD", expectedHandling: "Household expense −20.00 (negative expense)" },
  "acc-rent": { title: "Confirmed rent 1,000 USD", expectedHandling: "Rent expense 1,000.00 (user confirms full amount is their share)" },
  "acc-investment": { title: "Investment transfer 400 USD", expectedHandling: "Investment contribution 400.00; not an expense" },
  "acc-card-repayment": {
    title: "Credit card repayment 500 USD (bank debit + card credit)",
    expectedHandling: "Transfer: zero additional spending on either side.",
  },
};

/** Expected results from spec §42 — expressed in integer cents. */
export const ACCEPTANCE_EXPECTED = {
  schemaVersion: 1,
  synthetic: true,
  profileId: "acceptance",
  month: "2026-06",
  currency: "USD",
  userDecisions: [
    { scenario: "acc-salary", decision: "confirm_income", incomeSource: "Salary" },
    {
      scenario: "acc-shared-restaurant",
      decision: "shared_expense",
      paidBy: "user",
      splitMethod: "exact",
      personalShareMinor: 6000,
      participants: [
        { name: "Priya Shah", shareMinor: 6000 },
        { name: "Jordan Lee", shareMinor: 6000 },
      ],
    },
    { scenario: "acc-reimbursement", decision: "settlement", participant: "Priya Shah", amountMinor: 6000 },
    { scenario: "acc-rent", decision: "housing_personal_share", personalShareMinor: 100000 },
    { scenario: "acc-investment", decision: "confirm_investment" },
    { scenario: "acc-card-repayment", decision: "credit_card_repayment" },
  ],
  expected: {
    categoryExpensesMinor: { food: 6000, transport: 0, shopping: 0, household: 6000, rent: 100000, miscellaneous: 0 },
    totalExpensesMinor: 112000,
    totalIncomeMinor: 300000,
    netSavingsMinor: 188000,
    savingsRatePercent: 62.67,
    investmentContributionsMinor: 40000,
    outstandingReceivablesMinor: 6000,
    outstandingPayablesMinor: 0,
    creditCardRepaymentSpendingMinor: 0,
    reimbursementIncomeMinor: 0,
  },
  invariants: [
    "Re-importing either statement file must not change any expected value.",
    "The credit card repayment contributes zero additional spending.",
    "The reimbursement contributes zero earned income.",
    "The reimbursement does not reduce personal spending a second time.",
    "Dashboards, database calculations, Excel workbooks and BI reports must all reconcile to these values.",
  ],
} as const;

// ---------------------------------------------------------------------------
// Assemble everything
// ---------------------------------------------------------------------------

export const PROFILES = [
  {
    id: "demo-sam",
    fixtureSet: "demo" as FixtureSet,
    name: "Sam Demo",
    profileName: "Sam's Finances (Demo)",
    baseCurrency: "USD",
    country: "US",
    timezone: "America/New_York",
    livingArrangement: "Shares a two-bedroom flat with a roommate (Jordan Lee).",
  },
  {
    id: "acceptance",
    fixtureSet: "acceptance" as FixtureSet,
    name: "Acceptance Test",
    profileName: "Acceptance Test Profile",
    baseCurrency: "USD",
    country: "US",
    timezone: "America/New_York",
    livingArrangement: "Single occupancy for the acceptance scenario.",
  },
];

export const ACCOUNTS = [
  { id: "demo-checking", profileId: "demo-sam", alias: "Everyday Checking", kind: "bank", currency: "USD", last4: "4821", format: "checking-dmy-debit-credit-v1" },
  { id: "demo-card", profileId: "demo-sam", alias: "Rewards Credit Card", kind: "credit_card", currency: "USD", last4: "9034", format: "card-iso-signed-v1" },
  { id: "demo-travel", profileId: "demo-sam", alias: "Travel Forex Card", kind: "forex_card", currency: "EUR", last4: "7710", format: "wallet-semicolon-decimal-comma-v1" },
  { id: "demo-savings", profileId: "demo-sam", alias: "High-Yield Savings", kind: "savings", currency: "USD", last4: "3307", format: null },
  { id: "demo-brokerage", profileId: "demo-sam", alias: "BrightVest Brokerage", kind: "investment", currency: "USD", last4: "5512", format: null },
  { id: "acc-checking", profileId: "acceptance", alias: "Acceptance Checking", kind: "bank", currency: "USD", last4: "1111", format: "checking-dmy-debit-credit-v1" },
  { id: "acc-card", profileId: "acceptance", alias: "Acceptance Credit Card", kind: "credit_card", currency: "USD", last4: "2222", format: "card-iso-signed-v1" },
] as const;

/** Returns every fixture file (relative path → contents), including manifest.json. */
export function buildFixtureFiles(): Map<string, string> {
  const files = new Map<string, string>();
  const entries: FileEntry[] = [];
  const scenarioRefs = new Map<string, { fixtureSet: FixtureSet; refs: ScenarioRef[] }>();

  const record = (
    path: string,
    fixtureSet: FixtureSet,
    accountId: string,
    format: FormatId,
    period: { start: string; end: string },
    built: BuiltFile,
  ) => {
    files.set(path, built.content);
    entries.push({
      path,
      fixtureSet,
      accountId,
      format,
      period,
      rows: built.rows,
      sha256: sha256(built.content),
      ...(built.openingBalance !== undefined ? { openingBalance: formatCents(built.openingBalance) } : {}),
      ...(built.closingBalance !== undefined ? { closingBalance: formatCents(built.closingBalance) } : {}),
    });
    for (const [scenario, rows] of built.scenarioRows) {
      const existing = scenarioRefs.get(scenario) ?? { fixtureSet, refs: [] };
      existing.refs.push(...rows.map((row) => ({ file: path, row })));
      scenarioRefs.set(scenario, existing);
    }
  };

  // --- Demo card statements (grouped by POSTING date, as real statements are) ---
  const rand = mulberry32(20260801);
  const allCard = DEMO_MONTHS.flatMap((m) => demoCardEvents(m, rand));
  const cardByMonth = new Map<number, CardEvent[]>();
  for (const event of allCard) {
    const postMonth = Number(event.postDate.slice(5, 7));
    if (!DEMO_MONTHS.includes(postMonth as (typeof DEMO_MONTHS)[number])) continue;
    cardByMonth.set(postMonth, [...(cardByMonth.get(postMonth) ?? []), event]);
  }

  // Card repayment each month = net of the previous statement (August pays July's 1,312.40).
  const repayments = new Map<number, number>([[8, 131240]]);
  for (const month of DEMO_MONTHS) {
    const events = cardByMonth.get(month)!;
    const payment = events.find((e) => e.scenario === "card-repayment")!;
    payment.amount = -repayments.get(month)!;
    const net = events.filter((e) => e !== payment).reduce((sum, e) => sum + e.amount, 0);
    repayments.set(month + 1, net);
  }

  let checkingBalance = 386215;
  for (const month of DEMO_MONTHS) {
    const period = { start: iso(YEAR, month, 1), end: iso(YEAR, month, daysInMonth(YEAR, month)) };
    const checking = buildChecking(demoCheckingEvents(month, repayments.get(month)!), checkingBalance);
    checkingBalance = checking.closingBalance!;
    record(`demo/everyday-checking-${YEAR}-${pad(month)}.csv`, "demo", "demo-checking", "checking-dmy-debit-credit-v1", period, checking);
    record(`demo/rewards-card-${YEAR}-${pad(month)}.csv`, "demo", "demo-card", "card-iso-signed-v1", period, buildCard(cardByMonth.get(month)!, "RC"));
  }
  record(
    `demo/travel-forex-card-${YEAR}-09.csv`,
    "demo",
    "demo-travel",
    "wallet-semicolon-decimal-comma-v1",
    { start: iso(YEAR, 9, 1), end: iso(YEAR, 9, 30) },
    buildWallet(demoWalletEvents(), "EUR", 0),
  );

  // --- Acceptance fixture ---
  const juneperiod = { start: iso(YEAR, 6, 1), end: iso(YEAR, 6, 30) };
  record("acceptance/acceptance-checking-2026-06.csv", "acceptance", "acc-checking", "checking-dmy-debit-credit-v1", juneperiod, buildChecking(acceptanceChecking(), 200000));
  record("acceptance/acceptance-card-2026-06.csv", "acceptance", "acc-card", "card-iso-signed-v1", juneperiod, buildCard(acceptanceCard(), "AC"));
  files.set("acceptance/expected-results.json", JSON.stringify(ACCEPTANCE_EXPECTED, null, 2) + "\n");

  const scenarios: Scenario[] = [];
  for (const [id, text] of Object.entries({ ...SCENARIO_TEXT, ...ACCEPTANCE_SCENARIOS })) {
    const found = scenarioRefs.get(id);
    if (id === "missing-coverage") {
      scenarios.push({ id, fixtureSet: "demo", ...text, refs: [] });
      continue;
    }
    if (!found) throw new Error(`Scenario "${id}" has no fixture rows`);
    scenarios.push({ id, fixtureSet: found.fixtureSet, ...text, refs: found.refs });
  }

  const manifest = {
    schemaVersion: 1,
    synthetic: true,
    notice:
      "SYNTHETIC DATA. Every person, employer, merchant, account and amount in these files is fictional. Never place real financial information in this directory.",
    generatedBy: "scripts/generate-demo-fixtures.ts",
    profiles: PROFILES,
    accounts: ACCOUNTS,
    formats: FORMATS,
    files: entries,
    scenarios,
  };
  files.set("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
  return files;
}

function main() {
  const files = buildFixtureFiles();
  for (const [path, content] of files) {
    const target = join(FIXTURE_ROOT, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
    if (path.endsWith(".csv")) {
      mkdirSync(PUBLIC_SAMPLES_ROOT, { recursive: true });
      writeFileSync(join(PUBLIC_SAMPLES_ROOT, path.split("/").pop()!), content, "utf8");
    }
  }
  console.log(`Wrote ${files.size} synthetic fixture files to ${FIXTURE_ROOT}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
