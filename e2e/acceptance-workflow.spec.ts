import { expect, test, type Page } from "@playwright/test";

/**
 * The mandatory acceptance test (spec §27) driven through the real UI:
 * import → review → shared split → reimbursement → housing share →
 * month-end questions → approval → dashboard figures → re-import.
 */
test.describe.configure({ mode: "serial" });

/** Wait until the latest change is persisted locally, then navigate with a full page load. */
async function go(page: Page, path: string) {
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await page.goto(path);
}

const issue = (page: Page, kind: string, text?: string) => {
  const cards = page.locator(`[data-testid="issue-card"][data-issue-kind="${kind}"]`);
  return text ? cards.filter({ hasText: text }) : cards.first();
};

test("acceptance fixture reconciles to the expected figures through the UI", async ({ page }) => {
  await page.goto("/");
  await page.locator("#profile-select").selectOption("acceptance");
  await page.getByRole("button", { name: "Load sample statements" }).click();
  await expect(page.getByRole("heading", { name: "June 2026" })).toBeVisible();
  await expect(page.getByTestId("review-count")).toHaveText("7");

  await go(page, "/review");
  await expect(page.getByTestId("open-issues")).toHaveText("7");

  // Shared restaurant: $180 split exactly $60 each between me, Priya and Jordan.
  const dinner = issue(page, "shared_suggestion", "TANDOORI NIGHTS");
  await dinner.getByRole("button", { name: "Yes, split it" }).click();
  await dinner.getByLabel("Split method").selectOption("exact");
  await dinner.getByLabel("Person 1 name").fill("Priya Shah");
  await dinner.getByRole("button", { name: "Add person" }).click();
  await dinner.getByLabel("Person 2 name").fill("Jordan Lee");
  await dinner.getByLabel("Your amount").fill("60.00");
  await dinner.getByLabel("Person 1 amount").fill("60.00");
  await dinner.getByLabel("Person 2 amount").fill("60.00");
  await expect(dinner.getByText("Your share: $60.00")).toBeVisible();
  await dinner.getByRole("button", { name: "Save split" }).click();
  await expect(issue(page, "shared_suggestion", "TANDOORI NIGHTS")).toHaveCount(0);

  // Priya's $60 transfer settles her share — a reimbursement, not income.
  const transfer = issue(page, "classify", "SWIFTPAY FROM PRIYA SHAH");
  await transfer.getByRole("tab", { name: "It repays money owed to me" }).click();
  await transfer.getByLabel("Receivable to settle").selectOption({ label: "Priya Shah — TANDOORI NIGHTS ($60.00 outstanding)" });
  await transfer.getByRole("button", { name: "Record reimbursement" }).click();
  await expect(issue(page, "classify", "SWIFTPAY FROM PRIYA SHAH")).toHaveCount(0);

  // Rent: the full $1,000 is my personal share.
  await issue(page, "housing_share", "MAPLE COURT").getByRole("button", { name: /The full \$1,000\.00 is mine/ }).click();

  // Month-end questions.
  for (let i = 0; i < 4; i++) await issue(page, "question").getByRole("button", { name: "No", exact: true }).click();
  await expect(page.getByTestId("open-issues")).toHaveText("0");

  // Approve.
  await page.getByRole("link", { name: "Preview & approve month" }).click();
  await page.getByRole("button", { name: "Approve June 2026" }).click();
  await page.getByRole("button", { name: "Approve and close" }).click();
  await expect(page.getByText(/Approved \(version 1\)/)).toBeVisible();
  const totals = page.getByTestId("approval-totals");
  await expect(totals).toContainText("Income$3,000.00");
  await expect(totals).toContainText("Personal expenses$1,120.00");
  await expect(totals).toContainText("Net savings$1,880.00");
  await expect(totals).toContainText("Savings rate62.67%");
  await expect(totals).toContainText("Investments$400.00");

  // Dashboard and Money Owed reconcile to the same figures.
  await go(page, "/");
  await expect(page.getByTestId("kpi-income")).toHaveText("$3,000.00");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("$1,120.00");
  await expect(page.getByTestId("kpi-net-savings")).toHaveText("$1,880.00");
  await expect(page.getByTestId("kpi-savings-rate")).toHaveText("62.67%");
  await expect(page.getByTestId("kpi-investments")).toHaveText("$400.00");
  await go(page, "/money-owed");
  await expect(page.getByTestId("receivables-total")).toHaveText("$60.00");

  // Re-importing the same statement changes nothing.
  await go(page, "/import");
  await page.getByRole("button", { name: "Acceptance Checking · Jun 2026" }).click();
  await page.getByRole("button", { name: /^Import \d+ transactions$/ }).click();
  await expect(page.getByText("acceptance-checking-2026-06.csv was already imported — nothing changed.")).toBeVisible();

  // State survives a reload (IndexedDB).
  await go(page, "/");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("$1,120.00");
});
