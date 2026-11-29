import { expect, test, type Page } from "@playwright/test";
import { answerQuestions, approve, confirmSources, noHorizontalScroll, saved } from "./helpers";

/**
 * Reconciliation state, editing and approval (PR #7 acceptance findings), through the real browser workflow
 * with synthetic data only: ambiguous historical months resolved by hand across months, then a September
 * whose housing amounts are entered, reconciled against statement and manual payments, edited and approved.
 */
const DIR = "fixtures/synthetic/migration";
const AMBIGUOUS = `${DIR}/ambiguous-history-2026-06-to-07.xlsx`;
const HOUSING_CSV = `${DIR}/housing-account-2026-09.csv`;

const openMonth = async (page: Page, month: string) => {
  await page.getByLabel("Month to reconcile").fill(month);
  await page.getByRole("button", { name: /Start month|Open/ }).click();
};
const editor = (page: Page) => page.getByTestId("txn-editor");
async function classify(page: Page, type: string, category?: string, scope?: "this" | "month" | "permanent") {
  await editor(page).getByLabel("Type").selectOption(type);
  if (category) await editor(page).getByLabel("Category").selectOption(category);
  if (scope) await editor(page).getByLabel("Apply to").selectOption(scope);
  if (scope === "permanent") await editor(page).getByRole("checkbox", { name: /create a permanent rule/ }).check();
  await editor(page).getByRole("button", { name: "Save classification" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
}

test("historical decisions persist across months; September housing is reconciled, editable and approvable", async ({ page }) => {
  test.setTimeout(240_000);
  const posts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST") posts.push(r.url()); });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // A profile with four housing expenses, created from "Import existing finances".
  await page.goto("/");
  await page.getByRole("link", { name: "Import existing finances" }).click();
  await page.getByLabel("Profile name or alias").fill("Housing Sharer");
  await page.getByLabel("Country (two-letter code)").fill("US");
  await page.getByLabel("Reporting currency").selectOption("USD");
  await page.getByTestId("account-row").first().getByLabel("Name").fill("Everyday account");
  await page.getByRole("button", { name: "Add income source" }).click();
  await page.getByLabel("Income source").fill("Acme salary");
  await page.getByLabel("Words on your statement").fill("ACME");
  await page.getByLabel("Yes", { exact: true }).check();
  await page.getByLabel("Which housing costs?").fill("Rent\nElectricity\nWiFi\nRenters insurance");
  await page.getByRole("button", { name: "Create my profile" }).click();
  await expect(page).toHaveURL(/\/migrate$/);
  await saved(page);

  // 1. Import historical months containing ambiguous transactions.
  await page.getByTestId("history-file").setInputFiles(AMBIGUOUS);
  await page.getByRole("button", { name: "Next: columns" }).click();
  await page.getByTestId("layout-card").first().getByLabel("Positive amounts are").selectOption("money_in");
  await page.getByRole("button", { name: "Next: labels" }).click();
  await page.getByRole("button", { name: "Next: categories" }).click();
  await page.getByRole("button", { name: "Next: check" }).click();
  await page.getByRole("checkbox", { name: /These are my final historical records/ }).check();
  await page.getByRole("button", { name: "Import as draft months" }).click();
  await saved(page);

  // Each unresolved month lists its own specific blockers, each with a direct way to resolve it.
  const june = page.getByTestId("history-month").filter({ hasText: "June 2026" });
  const july = page.getByTestId("history-month").filter({ hasText: "July 2026" });
  await expect(june.getByTestId("blocker").filter({ hasText: "MYSTERY SHOP 42" })).toHaveCount(1);
  await expect(june.getByTestId("blocker").filter({ hasText: "ZELLE TO SAM" })).toHaveCount(1);
  await expect(june.getByTestId("blocker").filter({ hasText: "RENT OAK ST" })).toHaveCount(1);
  await expect(july.getByTestId("blocker").filter({ hasText: "ZELLE FROM SAM" })).toHaveCount(1);

  // 2. Resolve transactions across months — from the review itself …
  await june.getByTestId("blocker").filter({ hasText: "MYSTERY SHOP 42" }).getByRole("button").first().click();
  await classify(page, "personal_expense", "shopping", "permanent");
  await saved(page);
  await expect(june.getByTestId("blocker").filter({ hasText: "MYSTERY SHOP 42" })).toHaveCount(0);
  // The permanent rule also classified July's purchase (generic rules could not).
  await expect(july.getByTestId("blocker").filter({ hasText: "MYSTERY SHOP 42" })).toHaveCount(0);
  await june.getByTestId("blocker").filter({ hasText: "ZELLE TO SAM" }).getByRole("button").first().click();
  await classify(page, "money_sent");
  await june.getByTestId("blocker").filter({ hasText: "RENT OAK ST" }).getByRole("button").first().click();
  await editor(page).getByLabel("Personal housing amount").fill("750.00");
  await editor(page).getByRole("button", { name: "Save amount" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await saved(page);
  await expect(june.getByTestId("blocker")).toHaveCount(0);

  // … and in Monthly Reconciliation, switching months in between.
  await page.goto("/reconcile");
  await page.getByRole("button", { name: /July 2026/ }).click();
  await page.getByTestId("step-classify").click();
  const q = (t: string) => page.getByTestId("txn-question").filter({ hasText: t });
  await q("ZELLE FROM SAM").getByRole("button", { name: "Decide" }).click();
  await classify(page, "money_received");
  // A housing amount of 0.00 (someone else paid all of it) is a valid decision.
  await q("RENT OAK ST").getByRole("button", { name: "Decide" }).click();
  await editor(page).getByLabel("Personal housing amount").fill("0.00");
  await editor(page).getByRole("button", { name: "Save amount" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await saved(page);

  // 4. A manual decision for one transaction overrides the rule (and generic rules) for it only.
  await page.getByTestId("step-preview").click();
  await page.getByTestId("preview-row").filter({ hasText: "MYSTERY SHOP 42" }).getByRole("button").first().click();
  await classify(page, "personal_expense", "household", "this");
  await saved(page);

  // 3. Decisions persist when switching between months (and after a reload).
  await page.getByRole("button", { name: /June 2026/ }).click();
  await page.getByTestId("step-preview").click();
  await expect(page.getByTestId("preview-row").filter({ hasText: "MYSTERY SHOP 42" })).toHaveCount(1);
  await expect(page.locator("h3", { hasText: /^Shopping —/ })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /July 2026/ }).click();
  await page.getByTestId("step-preview").click();
  await expect(page.locator("h3", { hasText: /^Household —/ })).toBeVisible();
  await expect(page.getByTestId("validation").getByLabel("fail")).toHaveCount(0);

  // 5. Correctly resolved historical months can be approved.
  await approve(page, "July 2026");
  await page.getByRole("button", { name: /June 2026/ }).click();
  await approve(page, "June 2026");
  const juneTotals = await page.getByTestId("approved-card").locator("dl").innerText();
  expect(juneTotals).toContain("$807.60"); // 750.00 rent share + 45.10 shop + 12.50 bakery

  // September: statement import, sources, questions.
  await openMonth(page, "2026-09");
  await page.getByTestId("statement-files").setInputFiles(HOUSING_CSV);
  const card = page.getByTestId("document-card");
  await card.getByLabel("Account", { exact: true }).selectOption("everyday-account");
  const df = card.getByLabel("Date format");
  if (await df.count()) await df.selectOption("DD/MM/YYYY");
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await saved(page);
  await confirmSources(page);

  // 12. Before answering, the preview lists every blocker with a direct action.
  await page.getByTestId("step-preview").click();
  await expect(page.getByTestId("approval-disabled")).toBeVisible();
  await page.getByTestId("blocker").filter({ hasText: "final personal amount this month for each of your housing expenses" }).getByRole("button", { name: "Answer" }).click();

  // 6. Enter September housing amounts through the Questions screen (natural language → structured fields).
  const housing = page.locator('[data-question="mandatory:housing"]');
  await expect(housing.getByLabel("Rent amount", { exact: true })).toHaveValue(""); // never carried forward
  await housing.getByRole("textbox").first().fill("Rent: USD 1022.00, Electricity: USD 58.00, WiFi: USD 25.00, Renters insurance: USD 8.25, Total: USD 1113.25");
  await housing.getByRole("button", { name: "Read the amounts from my text" }).click();
  await expect(housing.getByTestId("housing-reading")).toContainText("Rent 1022.00 · Electricity 58.00 · WiFi 25.00 · Renters insurance 8.25 · stated total 1113.25");
  await expect(housing.getByLabel("Electricity amount", { exact: true })).toHaveValue("58.00");
  await expect(housing.getByTestId("housing-total")).toContainText("$1,113.25");
  await noHorizontalScroll(page);
  const pick = async (name: string, label: string) => {
    const select = housing.getByLabel(`${name} payment`, { exact: true });
    await select.selectOption((await select.locator("option").filter({ hasText: label }).first().getAttribute("value"))!);
  };
  // 7. Source-backed payments are linked; the one with no statement becomes a manual entry. WiFi is left for later.
  await pick("Rent", "ZELLE TO OAK ST LANDLORD");
  await pick("Electricity", "CITY POWER ELECTRIC");
  await pick("Renters insurance", "Not on any statement");
  await housing.getByLabel("Renters insurance manual account").selectOption("everyday-account");
  await housing.getByLabel("Renters insurance manual date").fill("2026-09-20");
  await housing.getByRole("button", { name: "Save and apply housing amounts" }).click();
  await saved(page);
  await expect(housing.getByText("Answered", { exact: true })).toBeVisible();
  await expect(housing.getByTestId("housing-item-status").filter({ hasText: "WiFi" })).toHaveAttribute("data-status", "needs_transaction");

  // 12. The housing check fails with expected and actual amounts and a direct way back.
  await page.getByTestId("step-preview").click();
  const check = page.getByTestId("blocker").filter({ hasText: "Check failed: Housing counted" });
  await expect(check.getByTestId("blocker-amounts")).toContainText("Expected 1113.25 USD · actual 1088.25 USD");
  await noHorizontalScroll(page);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/blockers-${test.info().project.name}.png`, fullPage: true });
  await page.getByTestId("blocker").filter({ hasText: "WiFi: No payment is linked" }).getByRole("button", { name: "Edit housing amounts" }).click();
  // 9. Edit the previously answered housing question.
  await pick("WiFi", "ZELLE TO SAM WIFI");
  await housing.getByRole("button", { name: "Save and apply housing amounts" }).click();
  await saved(page);
  await expect(housing.getByTestId("treatment-status")).toHaveText("Applied");
  await expect(housing.getByTestId("housing-counted")).toHaveText("$1,113.25");
  await expect(housing.getByTestId("housing-confirmed")).toHaveText("$1,113.25");
  if (process.env.SHOTS) await housing.screenshot({ path: `${process.env.SHOTS}/housing-${test.info().project.name}.png` });

  // The other month-end questions: "No".
  await answerQuestions(page);

  // Groceries still need a category.
  await page.getByTestId("step-classify").click();
  await q("COLES").getByRole("button", { name: "Decide" }).click();
  await classify(page, "personal_expense", "household");
  await saved(page);

  // 8. The confirmed housing amount matches the preview, counted once (no duplication).
  await page.getByTestId("step-preview").click();
  await expect(page.getByTestId("category-totals").locator("li").filter({ hasText: /^Rent/ })).toContainText("$1,113.25");
  await expect(page.getByTestId("preview-expenses")).toHaveText("$1,189.65"); // 1,113.25 housing + 76.40 groceries
  await expect(page.getByTestId("validation").getByLabel("fail")).toHaveCount(0);

  // 10–11. Edit a classification and a manual entry after reaching Preview & Approve: the preview is recalculated
  // and the earlier review no longer counts.
  const approval = page.getByTestId("approval");
  await approval.getByRole("checkbox").check();
  await page.getByTestId("preview-row").filter({ hasText: "COLES" }).getByRole("button").first().click();
  await classify(page, "personal_expense", "food");
  await saved(page);
  await expect(page.getByTestId("preview-outdated")).toBeVisible();
  await expect(approval.getByRole("checkbox")).not.toBeChecked();
  await expect(page.locator("h3", { hasText: /^Food —/ })).toBeVisible();
  await page.getByTestId("preview-row").filter({ hasText: "Renters insurance" }).getByRole("button").first().click();
  await editor(page).getByLabel("Manual description").fill("Renters insurance (annual policy, monthly part)");
  await editor(page).getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await saved(page);
  await expect(page.getByTestId("preview-row").filter({ hasText: "annual policy" })).toHaveCount(1);
  await expect(page.getByTestId("preview-expenses")).toHaveText("$1,189.65");

  // Answered ≠ applied: every other answer was "No", so nothing else is pending; approve.
  await expect(page.getByTestId("blocker")).toHaveCount(0);
  await approve(page, "September 2026");

  // 13. Existing approved records are unchanged.
  await page.getByRole("button", { name: /June 2026/ }).click();
  await page.getByTestId("step-preview").click();
  expect(await page.getByTestId("approved-card").locator("dl").innerText()).toBe(juneTotals);

  // 14. Privacy: nothing was posted anywhere (no AI request, no upload).
  expect(posts).toEqual([]);
  expect(errors).toEqual([]);
});
