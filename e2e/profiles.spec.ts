import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { answerQuestions, approve, classify, confirmApplied, confirmSources, createProfile, saved } from "./helpers";

/**
 * A different person: JPY (no minor units), no housing, a custom category,
 * pasted rows, a manual cash entry and a structured rule. Then a revision
 * (cancelled, then re-approved), backup and restore, and profile isolation.
 */
test("JPY profile without housing: custom category, paste, manual entry, rule, revision, backup and restore", async ({ page }) => {
  test.setTimeout(150_000);
  await createProfile(page, {
    alias: "Tokyo Cyclist", country: "JP", currency: "JPY", timezone: "Asia/Tokyo", month: "2026-08",
    accounts: [{ name: "Sakura Bank" }],
    income: [{ name: "Studio salary", keywords: "STUDIO KAZE" }],
    housing: null,
    categories: [{ name: "Cycling", definition: "Bike parts, repairs and club fees" }],
  });

  // Pasted rows with an ambiguous date format must be confirmed.
  await page.getByText("Paste transactions instead").click();
  await page.getByLabel("Pasted transactions").fill(["Date,Description,Amount,Balance", "03/08/2026,STUDIO KAZE SALARY,250000,300000", "05/08/2026,RINDO CYCLE PARTS,-12800,287200", "09/08/2026,FAMILYMART 0412,-1540,285660", "11/08/2026,TOEI SUBWAY CHARGE,-3000,282660"].join("\n"));
  await page.getByRole("button", { name: "Read pasted rows" }).click();
  const card = page.getByTestId("document-card");
  await card.getByLabel("Account").selectOption("sakura-bank");
  // 03/08, 05/08, 09/08, 11/08 fit both DD/MM and MM/DD: MoneyBhai must ask.
  await expect(card.getByRole("button", { name: "Import these transactions" })).toBeDisabled();
  await card.getByLabel("Date format").selectOption("DD/MM/YYYY");
  await card.getByLabel("Positive amounts mean").selectOption("money_in");
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await expect(card.getByText("4 transactions imported into Sakura Bank.")).toBeVisible();

  // A cash purchase that is on no statement.
  await page.getByRole("button", { name: "Add manually" }).click();
  const manual = page.getByTestId("manual-entry");
  await manual.getByLabel("Manual account").selectOption("sakura-bank");
  await manual.getByLabel("Date", { exact: true }).fill("2026-08-15");
  await manual.getByLabel("Description").fill("Cash: chain oil at the club");
  await manual.getByLabel(/^Amount/).fill("800");
  await manual.getByLabel("Direction").selectOption("money_out");
  await manual.getByLabel("Category").selectOption("cycling");
  await manual.getByLabel("Where this comes from").fill("Club receipt");
  await manual.getByRole("button", { name: "Save manual transaction" }).click();
  await expect(manual.getByText("Added: Cash: chain oil at the club.")).toBeVisible();
  await saved(page);

  await confirmSources(page);
  await page.getByTestId("step-questions").click();
  await expect(page.locator('[data-question="mandatory:housing"]')).toHaveCount(0);
  await answerQuestions(page, { "mandatory:manual_items": { text: "Yes, the 800 yen cash chain oil, already added." } });

  for (const [text, c] of [
    ["RINDO CYCLE", { type: "personal_expense", category: "cycling" }],
    ["FAMILYMART", { type: "personal_expense", category: "food" }],
    ["TOEI SUBWAY", { type: "personal_expense", category: "transport" }],
    ["chain oil", { type: "personal_expense", category: "cycling" }],
  ] as const) {
    const q = page.getByTestId("txn-question").filter({ hasText: text });
    await page.getByTestId("step-classify").click();
    if (await q.count()) await classify(page, text, c);
  }
  await page.getByTestId("step-preview").click();
  await expect(page.getByTestId("preview-income")).toHaveText("¥250,000");
  await expect(page.getByTestId("preview-expenses")).toHaveText("¥18,140");
  await expect(page.getByTestId("category-totals")).toContainText("Cycling¥13,600");
  await expect(page.getByTestId("category-totals")).toContainText("Rent¥0");
  // "Yes, … already added": the answer is checked against the records it refers to before approval.
  await confirmApplied(page, ["mandatory:manual_items"]);
  await approve(page, "August 2026");

  // Rulebook: a structured rule built without JSON.
  await page.goto("/rulebook");
  await page.getByLabel("Rule text").fill("RINDO CYCLE");
  await page.getByLabel("Rule type").selectOption("personal_expense");
  await page.getByLabel("Rule category").selectOption("cycling");
  await page.getByRole("checkbox", { name: /apply this rule automatically/ }).check();
  await page.getByRole("button", { name: "Save rule" }).click();
  await expect(page.getByTestId("rule-row").filter({ hasText: "RINDO CYCLE" })).toBeVisible();
  await saved(page);

  // Revision: the approved version stays official until re-approval; cancelling restores it.
  await page.goto("/reconcile");
  await page.getByText("Revise this month").click();
  await page.getByLabel("Why are you revising it?").fill("Checking the subway charge category");
  await page.getByRole("button", { name: "Start a revision" }).click();
  await expect(page.getByTestId("revision-banner")).toBeVisible();
  await saved(page);
  await page.goto("/");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("¥18,140");
  await page.goto("/reconcile");
  await page.getByRole("button", { name: "Cancel the revision" }).click();
  await expect(page.getByTestId("approved-card")).toContainText("version 1");
  await saved(page);

  // A real revision: recategorise one row, re-approve as version 2.
  await page.getByText("Revise this month").click();
  await page.getByLabel("Why are you revising it?").fill("The subway charge was a gift card purchase");
  await page.getByRole("button", { name: "Start a revision" }).click();
  await page.getByTestId("step-preview").click();
  await page.getByTestId("preview-row").filter({ hasText: "TOEI SUBWAY" }).getByRole("button").first().click();
  await page.getByTestId("txn-editor").getByLabel("Category").selectOption("shopping");
  await page.getByTestId("txn-editor").getByRole("button", { name: "Save classification" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByTestId("category-totals")).toContainText("Shopping¥3,000");
  await approve(page, "August 2026");
  await expect(page.getByTestId("approved-card")).toContainText("version 2");

  // Backup, then a second profile, then restore replaces everything with the backup.
  await page.goto("/settings");
  const [backup] = await Promise.all([page.waitForEvent("download"), page.getByTestId("backup-download").click()]);
  const json = JSON.parse(readFileSync(await backup.path(), "utf8"));
  expect(json.kind).toBe("moneybhai-backup");
  expect(JSON.stringify(json)).not.toMatch(/sha256-of-original-bytes|data:application/);

  await createProfile(page, { alias: "Second Person", country: "DE", currency: "EUR", month: "2026-08", accounts: [{ name: "Giro" }], housing: ["Miete"] });
  await page.goto("/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(0);
  await page.locator("#profile-select").selectOption({ label: "Tokyo Cyclist" });
  await saved(page);
  await expect(page.getByTestId("transaction-row")).toHaveCount(5);

  await page.goto("/settings");
  await page.getByTestId("backup-file").setInputFiles(await backup.path());
  await expect(page.getByRole("dialog")).toContainText("replaced by the profiles in the backup");
  await page.getByTestId("confirm-destructive").click();
  await expect(page.getByText("Backup restored.")).toBeVisible();
  await saved(page);
  await expect(page.locator("#profile-select option")).toHaveText(["Tokyo Cyclist"]);
  await page.goto("/");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("¥18,140");
});
