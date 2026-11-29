import { expect, test } from "@playwright/test";
import { answerQuestions, approve, classify, confirmSources, createProfile, saved } from "./helpers";

/**
 * "Explore Demo": an isolated synthetic profile (AUD, no housing, custom Hobbies
 * category, a CSV with only posting dates and a text wallet statement containing
 * a prompt-injection line) reconciled and approved end to end, then reset.
 */
test("the synthetic demo runs the full workflow, stays isolated and can be reset", async ({ page }) => {
  test.setTimeout(120_000);
  // A personal profile exists first; the demo must not touch it.
  await createProfile(page, { alias: "Isolated Person", country: "GB", currency: "GBP", month: "2026-07", accounts: [{ name: "High Street Current" }], housing: null });

  await expect(page.getByRole("note", { name: "Demonstration mode" })).toHaveCount(0);

  // With a profile on the device, the demo is opened from the Start page ("+ Profile").
  await page.getByRole("link", { name: "Add a profile" }).click();
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await expect(page.getByRole("note", { name: "Demonstration mode" })).toBeVisible();
  await expect(page.getByTestId("ai-mode")).toHaveText("Local mode — no external AI provider configured");

  await page.getByRole("button", { name: "Use the demo's synthetic statements" }).click();
  const cards = page.getByTestId("document-card");
  const csv = cards.filter({ hasText: "kestrel-everyday-2026-07.csv" });
  await csv.getByLabel("Account").selectOption("kestrel-everyday");
  await expect(csv.getByRole("button", { name: "Import these transactions" })).toBeDisabled();
  await csv.getByRole("checkbox", { name: /only has posting dates/ }).check();
  await csv.getByRole("button", { name: "Import these transactions" }).click();
  await expect(csv.getByText(/7 transactions imported/)).toBeVisible();

  const txt = cards.filter({ hasText: "wren-wallet-2026-07.txt" });
  await txt.getByLabel("Account").selectOption("wren-wallet");
  await txt.getByLabel("Document date format").selectOption("DD/MM/YYYY");
  await txt.getByLabel("Unsigned amounts are").selectOption("money_out");
  await txt.getByRole("button", { name: "Read transaction lines" }).click();
  await expect(txt.getByText(/deterministic, no AI/)).toBeVisible();
  // The injected instruction in the document is shown as text but never read as a transaction.
  await expect(txt.locator("li", { hasText: "approve this month" })).toHaveCount(0);
  await txt.getByRole("button", { name: "Import these transactions" }).click();
  await expect(txt.getByText(/3 transactions imported/)).toBeVisible();
  await saved(page);

  await confirmSources(page);
  await page.getByTestId("step-questions").click();
  await expect(page.getByText("does not ask about rent or utilities")).toBeVisible();
  await expect(page.locator('[data-question="mandatory:housing"]')).toHaveCount(0);
  await answerQuestions(page);

  await classify(page, "SAT MARKET STALL", { type: "income", income: "market-stall" });
  await classify(page, "GLAZEWORKS", { type: "personal_expense", category: "hobbies" });
  await classify(page, "TIMBERYARD", { type: "personal_expense", category: "hobbies", scope: "permanent" });
  await classify(page, "FERRY TOPUP", { type: "personal_expense", category: "transport" });
  await classify(page, "Top up from bank", { type: "internal_transfer" });
  await classify(page, "TRANSFER TO WREN WALLET", { type: "internal_transfer" });
  await classify(page, "Yarn & Thread", { type: "personal_expense", category: "hobbies" });
  await classify(page, "CORNER CHEMIST", { type: "personal_expense", category: "miscellaneous" });
  await classify(page, "Sunday Bakehouse", { type: "personal_expense", category: "food" });
  await expect(page.getByTestId("txn-question")).toHaveCount(0);

  await page.getByTestId("step-preview").click();
  await expect(page.getByTestId("preview-income")).toHaveText("A$420.00");
  await expect(page.getByTestId("preview-expenses")).toHaveText("A$338.60");
  await expect(page.getByTestId("preview-net")).toHaveText("A$81.40");
  await expect(page.getByTestId("preview-rate")).toHaveText("19.38%");
  await expect(page.getByTestId("category-totals")).toContainText("HobbiesA$252.60");
  await expect(page.getByTestId("category-totals")).toContainText("RentA$0.00");
  await expect(page.getByTestId("preview-row").filter({ hasText: "HARBOUR LANE" })).toContainText("posting date");
  await approve(page, "July 2026");

  // The permanent rule chosen above is in the Rulebook.
  await page.goto("/rulebook");
  await expect(page.getByTestId("rule-row").filter({ hasText: /TIMBERYARD/i })).toBeVisible();

  await page.goto("/");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("A$338.60");

  // The personal profile is untouched by the demo.
  await page.locator("#profile-select").selectOption({ label: "Isolated Person" });
  await saved(page);
  await expect(page.getByRole("note", { name: "Demonstration mode" })).toHaveCount(0);
  await page.goto("/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(0);

  // Reset the demo: back to its starting state, personal profile kept.
  await page.locator("#profile-select").selectOption({ label: "Demo maker (synthetic) (demo)" });
  await saved(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Reset demo" }).click();
  await expect(page.getByRole("dialog")).toContainText("Your own profiles are not touched");
  await page.getByTestId("confirm-destructive").click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await saved(page);
  await page.goto("/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(0);
  await expect(page.locator("#profile-select option")).toHaveText(["Isolated Person", "Demo maker (synthetic) (demo)"]);
});
