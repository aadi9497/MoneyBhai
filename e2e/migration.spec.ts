import { readFileSync, statSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { answerQuestions, approve, confirmSources, saved } from "./helpers";

/**
 * Historical workbook migration through the website, with independently built synthetic workbooks
 * (scripts/generate-migration-fixtures.ts). No AI service is used anywhere in this flow.
 */
const DIR = "fixtures/synthetic/migration";
const TRACKER = `${DIR}/classic-tracker-2026-06-to-08.xlsx`;
const LEDGER = `${DIR}/custom-ledger-2026-04-to-05.xlsx`;
const SEPTEMBER = `${DIR}/everyday-account-2026-09.csv`;
const FRACTIONAL = `${DIR}/fractional-amounts-2026-06-to-07.xlsx`;

async function profile(page: Page, alias: string, currency: string, accounts: string[], income?: { name: string; keywords: string }) {
  await page.getByLabel("Profile name or alias").fill(alias);
  await page.getByLabel("Country (two-letter code)").fill(currency === "GBP" ? "GB" : "AU");
  await page.getByLabel("Reporting currency").selectOption(currency);
  const rows = page.getByTestId("account-row");
  for (const [i, a] of accounts.entries()) {
    if (i > 0) await page.getByRole("button", { name: "Add account" }).click();
    await rows.nth(i).getByLabel("Name").fill(a);
  }
  if (income) {
    await page.getByRole("button", { name: "Add income source" }).click();
    await page.getByLabel("Income source").fill(income.name);
    await page.getByLabel("Words on your statement").fill(income.keywords);
  }
  await page.getByLabel("Yes", { exact: true }).check();
  await page.getByLabel("Which housing costs?").fill("Rent");
  await page.getByRole("button", { name: "Create my profile" }).click();
  await expect(page).toHaveURL(/\/migrate$/);
  await saved(page);
}

test("a new user migrates a classic tracker, approves history and rules, then reconciles the next month", async ({ page }) => {
  test.setTimeout(240_000);
  const before = statSync(TRACKER);
  const original = readFileSync(TRACKER);
  const posts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST") posts.push(r.url()); });

  await page.goto("/");
  await page.getByRole("link", { name: "Import existing finances" }).click();
  await profile(page, "Tracker Owner", "USD", ["Everyday account"], { name: "Acme salary", keywords: "ACME" });

  // 1. Workbook → sheets
  await page.getByTestId("history-file").setInputFiles(TRACKER);
  const sheet = (name: string) => page.getByTestId("sheet-row").filter({ hasText: name });
  await expect(page.getByTestId("sheet-row")).toHaveCount(7);
  await expect(page.getByLabel("Role of Summary")).toHaveValue("skip");
  await expect(page.getByLabel("Role of Jun 2026")).toHaveValue("transactions");
  await expect(page.getByLabel("Role of Income")).toHaveValue("income");
  await expect(page.getByLabel("Role of Other Entries")).toHaveValue("other_entries");
  await expect(page.getByLabel("Role of Rules")).toHaveValue("rules");
  await expect(sheet("Jul 2026")).toContainText("Categories: Dining, Groceries, Pets, Rent, Subscriptions, Transport, Utilities");
  await page.getByRole("button", { name: "Next: columns" }).click();

  // 2. Columns: three layouts; signs must be chosen explicitly
  const layouts = page.getByTestId("layout-card");
  await expect(layouts).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Next: labels" })).toBeDisabled();
  await layouts.filter({ hasText: "Jun 2026" }).getByLabel("Positive amounts are").selectOption("money_out");
  await layouts.filter({ hasText: "“Income”" }).getByLabel("Positive amounts are").selectOption("money_in");
  await expect(layouts.filter({ hasText: "Other Entries" }).getByRole("checkbox")).toBeChecked();
  await page.getByRole("button", { name: "Next: labels" }).click();

  // 3. Labels
  await expect(page.getByLabel("Type for Money in: Shopping")).toHaveValue("merchant_refund");
  await expect(page.getByLabel("Type for Sent")).toHaveValue("money_sent");
  await expect(page.getByLabel("Type for Investment")).toHaveValue("investment");
  await page.getByLabel("Account for Visa card").selectOption("__create");
  await page.getByRole("button", { name: "Next: categories" }).click();

  // 4. Categories: keep the user's own names (map Rent and Transport to the existing ones)
  await expect(page.getByTestId("category-choice")).toHaveCount(8);
  for (const label of ["Groceries", "Dining", "Subscriptions", "Utilities", "Pets", "Shopping"]) {
    const c = page.getByTestId("category-choice").filter({ hasText: new RegExp(`^${label}`) });
    await c.getByLabel(`Action for ${label}`).selectOption("create");
  }
  await expect(page.getByTestId("category-preview")).toContainText("Groceries");
  await page.getByRole("button", { name: "Next: check" }).click();

  // 5. Check: summary rows excluded, extra decimals rounded automatically (non-blocking), workbook totals compared
  await expect(page.getByTestId("dry-run-summary")).toContainText("total/summary row(s) not counted");
  await expect(page.getByTestId("rounding-summary")).toContainText("2 amount(s) had more decimal places than USD allows");
  await expect(page.getByTestId("rounded-row").filter({ hasText: "60.125" })).toContainText("→ 60.13");
  await expect(page.getByTestId("rounded-row").filter({ hasText: "0.30000000000000004" })).toContainText("→ 0.30");
  await expect(page.getByTestId("row-error")).toHaveCount(0);
  await expect(page.getByTestId("totals-checks")).toContainText("matches");
  await page.getByRole("checkbox", { name: /These are my final historical records/ }).check();
  await page.getByRole("button", { name: "Import as draft months" }).click();
  await expect(page.getByTestId("migration-notes")).toContainText("Imported 30 transaction(s) as draft months: June 2026, July 2026, August 2026");
  await saved(page);

  // 6. Review: housing amounts confirmed explicitly, then batch approval
  await expect(page.getByTestId("history-month")).toHaveCount(3);
  await page.getByTestId("history-housing").getByRole("checkbox").check();
  await page.getByRole("button", { name: "Confirm housing amounts" }).click();
  await expect(page.getByTestId("history-housing")).toHaveCount(0);
  await page.getByLabel("Historical approval statement").fill("Yes, I approve June, July and August 2026 as final.");
  await page.getByRole("button", { name: "Approve 3 historical month(s)" }).click();
  await expect(page.getByTestId("history-month").filter({ hasText: "Approved" })).toHaveCount(3);
  await saved(page);
  await page.getByRole("button", { name: "Next: rules" }).click();

  // 7. Rules: written rules and learned patterns are proposals until approved
  await expect(page.getByTestId("written-rule").filter({ hasText: "unless I say otherwise" })).toContainText("Guidance in your words");
  await expect(page.getByTestId("written-rule").filter({ hasText: "Coles = Groceries" })).toContainText("Automatic (explicit rule): description contains “COLES”");
  await expect(page.getByTestId("written-rule").filter({ hasText: "unless I say otherwise" })).toContainText("not applied automatically");
  const patterns = page.getByTestId("pattern-rule");
  await expect(patterns.filter({ hasText: "4 of 4 record(s) agree (100%)" })).toHaveCount(1);
  await expect(patterns.filter({ hasText: /Kmart|PRIYA|SAVINGS|RENT/i })).toHaveCount(0);
  for (const p of ["COLES", "UBER", "NETFLIX", "CAFE MILANO", "ACME"]) await page.getByRole("checkbox", { name: `Approve pattern ${p}` }).check();
  await page.getByRole("button", { name: "Add the selected rules" }).click();
  await expect(page.getByText("5 rule(s) added to your Rulebook")).toBeVisible();
  await saved(page);

  // History is official: Overview and All Transactions
  await page.goto("/");
  await expect(page.getByTestId("kpi-income")).toHaveText("$15,300.00");
  await page.goto("/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(30);
  await page.goto("/rulebook");
  await expect(page.getByTestId("rule-row").filter({ hasText: "Learned from history" })).toHaveCount(5);

  // 8. Next month: suggested, reconciled from a bank statement with the imported context
  await page.goto("/migrate");
  // (the migration screen starts again for another workbook; the next month is offered on the Rules step and in Monthly Reconciliation)
  await page.goto("/reconcile");
  await page.getByLabel("Month to reconcile").fill("2026-09");
  await page.getByRole("button", { name: /Start month|Open/ }).click();
  await page.getByTestId("statement-files").setInputFiles(SEPTEMBER);
  const card = page.getByTestId("document-card");
  await card.getByLabel("Account", { exact: true }).selectOption("everyday-account");
  const df = card.getByLabel("Date format");
  if (await df.count()) await df.selectOption("DD/MM/YYYY");
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await expect(card.getByText(/8 transactions imported/)).toBeVisible();
  await saved(page);
  await confirmSources(page);
  await page.getByTestId("step-classify").click();
  await expect(page.getByTestId("classification-sources")).toContainText("your learned patterns");
  // Mandatory monthly questions are still asked — including a fresh housing amount.
  await page.getByTestId("step-questions").click();
  await expect(page.locator('[data-question="mandatory:housing"]')).toHaveCount(1);
  await answerQuestions(page, { "mandatory:housing": { text: "Rent 1500 is all mine.", housingTotal: "1500.00" } });
  await page.getByTestId("step-classify").click();
  const q = (t: string) => page.getByTestId("txn-question").filter({ hasText: t });
  // The rent amount is asked again — never carried forward.
  await q("RENT OAK ST").getByRole("button", { name: "Decide" }).click();
  await page.getByTestId("txn-editor").getByLabel("Personal housing amount").fill("1500.00");
  await page.getByTestId("txn-editor").getByRole("button", { name: /Save/ }).nth(1).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  for (const [t, cat] of [["PETBARN", "pets"], ["HARBOUR HARDWARE", "miscellaneous"]] as const) {
    await q(t).getByRole("button", { name: "Decide" }).click();
    await page.getByTestId("txn-editor").getByLabel("Category").selectOption(cat);
    await page.getByTestId("txn-editor").getByRole("button", { name: "Save classification" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
  }
  await saved(page);
  await approve(page, "September 2026");

  // 9. Consolidated workbook: four approved months (three historical + September)
  await page.goto("/");
  const [xlsx] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-excel").click()]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(await xlsx.path()) as unknown as ArrayBuffer);
  const names = wb.worksheets.map((s) => s.name);
  expect(names).toEqual(expect.arrayContaining(["Overview", "Master Data", "Income", "Other Entries", "Rulebook"]));
  for (const m of ["2026-06", "2026-07", "2026-08", "2026-09"]) expect(names.some((n) => n.includes(m) || n.includes(new Date(`${m}-01T00:00:00Z`).toLocaleString("en-US", { month: "short", timeZone: "UTC" })))).toBe(true);

  // The original workbook is unchanged and nothing was posted anywhere.
  expect(readFileSync(TRACKER).equals(original)).toBe(true);
  expect(statSync(TRACKER).mtimeMs).toBe(before.mtimeMs);
  expect(posts.filter((u) => /\/api\/ai/.test(u))).toEqual([]);
});

test("a differently structured ledger (debit/credit, buckets and sub-buckets, cards) maps dynamically; re-import changes nothing", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/migrate");
  await profile(page, "Ledger Keeper", "GBP", ["Current"]);
  await page.getByTestId("history-file").setInputFiles(LEDGER);
  await expect(page.getByLabel("Role of Ledger 2025-26")).toHaveValue("transactions");
  await expect(page.getByLabel("Role of Notes")).toHaveValue("rules");
  await expect(page.getByLabel("Role of Totals")).toHaveValue("skip");
  await page.getByRole("button", { name: "Next: columns" }).click();
  const layout = page.getByTestId("layout-card");
  await expect(layout.getByLabel("Amount layout")).toHaveValue("debit_credit");
  await expect(layout.getByLabel("Subcategory column")).toHaveValue("3");
  await expect(layout.getByLabel("Category column", { exact: true })).toHaveValue("2");
  await expect(layout.getByLabel("Account column")).toHaveValue("6");
  await page.getByRole("button", { name: "Next: labels" }).click();
  await expect(page.getByLabel("Type for Money in: Income › Salary")).toHaveValue("income");
  await expect(page.getByLabel("Type for Money in: Pets › Food")).toHaveValue("merchant_refund");
  await expect(page.getByLabel("Type for Money out: Kids › School")).toHaveValue("personal_expense");
  await expect(page.getByLabel("Account for Current")).toHaveValue("current");
  await page.getByLabel("Account for Amex").selectOption("__create");
  await page.getByRole("button", { name: "Next: categories" }).click();
  // Custom categories and subcategories: no "Income › Salary" (income rows carry no expense category).
  await expect(page.getByTestId("category-choice")).toHaveCount(5);
  await expect(page.getByTestId("category-preview")).toContainText("Pets › Food (Pets)");
  await expect(page.getByTestId("category-preview")).toContainText("Kids › School");
  await page.getByRole("button", { name: "Next: check" }).click();
  await expect(page.getByTestId("dry-run-summary")).toContainText("10 transaction(s) across 2 month(s)");
  await page.getByRole("checkbox", { name: /These are my final historical records/ }).check();
  await page.getByRole("button", { name: "Import as draft months" }).click();
  await expect(page.getByTestId("migration-notes")).toContainText("Imported 10 transaction(s)");
  await page.getByLabel("Historical approval statement").fill("Yes, I approve April and May 2026 as final.");
  await page.getByRole("button", { name: "Approve 2 historical month(s)" }).click();
  await expect(page.getByTestId("history-month").filter({ hasText: "Approved" })).toHaveCount(2);
  await saved(page);

  await page.goto("/");
  await expect(page.getByTestId("kpi-income")).toHaveText("£6,400.00");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("£750.25");
  await page.goto("/rulebook");
  await expect(page.getByTestId("category-row").locator("summary", { hasText: /^Food \(Pets\) · in Pets/ })).toHaveCount(1);

  // Importing the same workbook again: approved history is never overwritten or duplicated.
  await page.goto("/settings");
  await page.getByRole("link", { name: "Import historical financial workbook" }).click();
  await page.getByTestId("history-file").setInputFiles(LEDGER);
  await page.getByRole("button", { name: "Next: columns" }).click();
  await page.getByRole("button", { name: "Next: labels" }).click();
  await page.getByLabel("Account for Amex").selectOption("amex");
  await page.getByRole("button", { name: "Next: categories" }).click();
  await page.getByRole("button", { name: "Next: check" }).click();
  await expect(page.getByText(/April 2026, May 2026 are already approved here: those rows are not imported/)).toBeVisible();
  await page.getByRole("checkbox", { name: /These are my final historical records/ }).check();
  await page.getByRole("button", { name: "Import as draft months" }).click();
  await expect(page.getByTestId("migration-notes")).toContainText("already approved — those records are unchanged");
  await page.goto("/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(10);
});

test("category-only migration creates categories and rules but no history, in its own profile only", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/migrate");
  await profile(page, "First Person", "USD", ["Everyday account"]);
  // A second profile, created from the profile menu, does the category-only migration.
  await page.getByRole("link", { name: "Add a profile" }).click();
  await page.getByRole("link", { name: "Import existing finances" }).click();
  await page.getByTestId("history-file").setInputFiles(TRACKER);
  await page.goto("/start");
  await page.getByLabel("Profile name or alias").fill("Categories Only");
  await page.getByLabel("Country (two-letter code)").fill("AU");
  await page.getByLabel("Reporting currency").selectOption("USD");
  await page.getByTestId("account-row").getByLabel("Name").fill("Everyday account");
  await page.getByLabel("No", { exact: true }).check();
  await page.getByRole("button", { name: "Create my profile" }).click();
  await saved(page);
  await page.goto("/migrate");
  await page.getByTestId("history-file").setInputFiles(TRACKER);
  await page.getByRole("button", { name: "Next: columns" }).click();
  const layouts = page.getByTestId("layout-card");
  await layouts.filter({ hasText: "Jun 2026" }).getByLabel("Positive amounts are").selectOption("money_out");
  await layouts.filter({ hasText: "“Income”" }).getByLabel("Positive amounts are").selectOption("money_in");
  await page.getByRole("button", { name: "Next: labels" }).click();
  await page.getByRole("button", { name: "Next: categories" }).click();
  await page.getByTestId("category-choice").filter({ hasText: /^Pets/ }).getByLabel("Action for Pets").selectOption("create");
  await page.getByRole("button", { name: "Next: check" }).click();
  await page.getByRole("button", { name: "Migrate categories and rules only" }).click();
  await expect(page.getByTestId("migration-notes")).toContainText("No historical records were created");
  await expect(page.getByTestId("pattern-rule").first()).toBeVisible();
  await page.getByRole("checkbox", { name: "Approve pattern NETFLIX" }).check();
  await page.getByRole("button", { name: "Add the selected rules" }).click();
  await expect(page.getByText("1 rule(s) added")).toBeVisible();
  await saved(page);

  await page.goto("/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByText("No approved months yet")).toBeVisible();
  await page.goto("/rulebook");
  await expect(page.getByTestId("category-row").locator("summary strong", { hasText: /^Pets$/ })).toHaveCount(1);
  // The other profile is untouched.
  await page.locator("#profile-select").selectOption({ label: "First Person" });
  await saved(page);
  await expect(page.getByTestId("category-row").locator("summary strong", { hasText: /^Pets$/ })).toHaveCount(0);
  await expect(page.getByTestId("rule-row")).toHaveCount(0);
});

test("fractional amounts are rounded automatically; overrides, undo, navigation and refresh never trap the user", async ({ page }) => {
  test.setTimeout(240_000);
  const posts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST") posts.push(r.url()); });
  await page.goto("/migrate");
  await profile(page, "Fraction Tester", "USD", ["Everyday account"]);
  const upload = async () => {
    await page.getByTestId("history-file").setInputFiles(FRACTIONAL);
  };
  await upload();
  await page.getByRole("button", { name: "Next: columns" }).click();
  const layout = page.getByTestId("layout-card");
  await expect(layout.getByLabel("Amount column")).toHaveValue("3");
  await layout.getByLabel("Positive amounts are").selectOption("money_out");
  await page.getByRole("button", { name: "Next: labels" }).click();
  await page.getByRole("button", { name: "Next: categories" }).click();
  await page.getByRole("button", { name: "Next: check" }).click();

  // 1–3. Every fractional value is rounded automatically; nothing blocks on it.
  const rounded = page.getByTestId("rounded-row");
  await expect(rounded).toHaveCount(11);
  for (const [from, to] of [["53.125", "53.13"], ["55.625", "55.63"], ["37.125", "37.13"], ["73.125", "73.13"], ["1012.075", "1012.08"], ["84.125", "84.13"], ["1.2799999999999994", "1.28"], ["0.5099999999999998", "0.51"], ["6.460000000000001", "6.46"], ["0.9800000000000004", "0.98"], ["-12.345", "-12.35"]]) {
    await expect(rounded.filter({ hasText: `${from} →` })).toContainText(`→ ${to}`);
  }
  // 7. Missing and invalid amounts still need the user — clearly explained, not a dead end.
  await expect(page.getByTestId("row-error")).toHaveCount(2);
  await expect(page.getByTestId("prerequisites")).toContainText("2 row(s) below need attention");
  await expect(page.getByRole("button", { name: "Import as draft months" })).toBeDisabled();
  for (const row of [13, 14]) await page.getByTestId("row-error").filter({ hasText: `row ${row}:` }).getByRole("button", { name: "Leave this row out" }).click();
  await expect(page.getByTestId("row-error")).toHaveCount(0);

  // 5. Undo an exclusion, then leave the row out again.
  await page.getByTestId("left-out").getByRole("listitem").filter({ hasText: "row 13" }).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("row-error")).toHaveCount(1);
  await page.getByTestId("row-error").getByRole("button", { name: "Leave this row out" }).click();

  // 4. Modify an automatically rounded amount; edit it; undo it.
  const hardware = rounded.filter({ hasText: "Hardware store" });
  await hardware.getByRole("button", { name: "Change" }).click();
  await hardware.getByLabel("Amount for Expenses row 2").fill("53.12");
  await hardware.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("override-row")).toContainText("53.125 → 53.12");
  await page.getByTestId("override-row").getByRole("button", { name: "Edit" }).click();
  await page.getByTestId("override-row").getByLabel("Amount for Expenses row 2").fill("53.13");
  await page.getByTestId("override-row").getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("override-row")).toContainText("53.125 → 53.13");
  await page.getByTestId("override-row").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("override-row")).toHaveCount(0);

  // The old trap: an amount the engine rejects is shown with its reason and can be undone at once.
  await rounded.filter({ hasText: "Hardware store" }).getByRole("button", { name: "Change" }).click();
  await rounded.filter({ hasText: "Hardware store" }).getByLabel("Amount for Expenses row 2").fill("60.00");
  await rounded.filter({ hasText: "Hardware store" }).getByRole("button", { name: "Save" }).click();
  const rejected = page.getByTestId("row-error").filter({ hasText: "differs from the cell value" });
  await expect(rejected).toBeVisible();
  await expect(page.getByRole("button", { name: "Import as draft months" })).toBeDisabled();
  await rejected.getByRole("button", { name: /Undo my amount/ }).click();
  await expect(page.getByTestId("row-error")).toHaveCount(0);
  // Keep a valid override for the import.
  await rounded.filter({ hasText: "Hardware store" }).getByRole("button", { name: "Change" }).click();
  await rounded.filter({ hasText: "Hardware store" }).getByLabel("Amount for Expenses row 2").fill("53.12");
  await rounded.filter({ hasText: "Hardware store" }).getByRole("button", { name: "Save" }).click();

  // 6. Back and forward keeps every choice (sign, exclusions, overrides).
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("layout-card").getByLabel("Positive amounts are")).toHaveValue("money_out");
  await page.getByRole("button", { name: "Next: labels" }).click();
  await page.getByRole("button", { name: "Next: categories" }).click();
  await page.getByRole("button", { name: "Next: check" }).click();
  await expect(page.getByTestId("override-row")).toContainText("→ 53.12");
  await expect(page.getByTestId("left-out")).toContainText("row 13");

  // An accidental refresh: choosing the same file resumes where the user left off.
  await saved(page);
  await page.reload();
  await expect(page.getByTestId("draft-note")).toContainText("fractional-amounts-2026-06-to-07.xlsx");
  await upload();
  await expect(page.getByTestId("migration-notes")).toContainText("Resumed your unfinished migration");
  await expect(page.getByTestId("override-row")).toContainText("→ 53.12");
  await expect(page.getByTestId("row-error")).toHaveCount(0);

  // 8. Import and approve.
  await page.getByRole("checkbox", { name: /These are my final historical records/ }).check();
  await expect(page.getByTestId("prerequisites")).toHaveCount(0);
  await page.getByRole("button", { name: "Import as draft months" }).click();
  await expect(page.getByTestId("migration-notes")).toContainText("Imported 11 transaction(s) as draft months: June 2026, July 2026");
  await page.getByLabel("Historical approval statement").fill("Yes, I approve June and July 2026 as final.");
  await page.getByRole("button", { name: "Approve 2 historical month(s)" }).click();
  await expect(page.getByTestId("history-month").filter({ hasText: "Approved" })).toHaveCount(2);
  await saved(page);

  // 9. Totals and audit records: June 53.12 + 55.63 + 37.13 + 73.13 + 1012.08; July 84.13 + 1.28 + 0.51 + 6.46 + 0.98 − 12.35.
  await page.goto("/");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("$1,312.10");
  await page.goto("/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(11);
  await page.getByTestId("transaction-row").filter({ hasText: "Furniture split" }).getByRole("button").first().click();
  await expect(page.getByTestId("evidence")).toContainText("cell value 1012.075 rounded half-up to 1012.08 (difference 0.005)");
  await page.keyboard.press("Escape");
  await page.getByTestId("transaction-row").filter({ hasText: "Hardware store" }).getByRole("button").first().click();
  await expect(page.getByTestId("evidence")).toContainText("cell value 53.125 confirmed by the user as 53.12");
  // 10. Privacy: nothing was posted anywhere.
  expect(posts.filter((u) => /\/api\/ai/.test(u))).toEqual([]);
});
