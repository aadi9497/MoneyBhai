import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Previously unseen statement layouts, uploaded together through the real UI,
 * with no saved mappings: each file is analysed and confirmed independently.
 */
const DIR = join(process.cwd(), "fixtures", "real-world-layouts");
const expected = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8"));
const usd = (minor: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(minor / 100);

test("multi-file import of unfamiliar layouts with explicit confirmations", async ({ page }) => {
  await page.goto("/import");
  await page.getByTestId("file-input").setInputFiles(["bank-details-posting.csv", "unfamiliar-reordered.csv", "us-ambiguous-dates.csv"].map((f) => join(DIR, f)));
  const items = page.getByTestId("queue-item");
  await expect(items).toHaveCount(3);
  const bank = items.filter({ hasText: "bank-details-posting.csv" });
  const unfamiliar = items.filter({ hasText: "unfamiliar-reordered.csv" });
  const ambiguous = items.filter({ hasText: "us-ambiguous-dates.csv" });

  // DEBIT/CREDIT column is a direction, never the date or description.
  await expect(bank.getByLabel("Column Details means")).toHaveValue("direction");
  await expect(bank.getByLabel("Column Posting Date means")).toHaveValue("posting_date");
  await expect(bank.getByLabel("Column Description means")).toHaveValue("description");
  await expect(bank.getByLabel("Column Type means")).toHaveValue("bank_type");
  await bank.getByLabel("Account").selectOption("demo-checking");
  await unfamiliar.getByLabel("Account").selectOption("demo-savings");
  await ambiguous.getByLabel("Account").selectOption("demo-card");

  const e = expected["bank-details-posting.csv"];
  await expect(bank.getByTestId("preview-summary")).toContainText(`money in ${usd(e.moneyInMinor)} · money out ${usd(e.moneyOutMinor)}`);
  await expect(bank.getByRole("button", { name: /^Import \d+ transactions$/ })).toBeDisabled();
  await bank.getByRole("checkbox").check();
  await expect(bank.getByRole("button", { name: "Import 7 transactions" })).toBeEnabled();

  // Unsigned amount + IN/OUT column under unfamiliar, reordered headers: nothing to confirm.
  await expect(unfamiliar.getByLabel("Column When means")).toHaveValue("date");
  await expect(unfamiliar.getByLabel("Column Money flow means")).toHaveValue("direction");
  await expect(unfamiliar.getByTestId("preview-summary")).toContainText(`money out ${usd(expected["unfamiliar-reordered.csv"].moneyOutMinor)}`);
  await expect(unfamiliar.getByRole("button", { name: "Import 4 transactions" })).toBeEnabled();

  // Ambiguous dates: a recommendation is shown, but import waits for an explicit choice.
  await expect(ambiguous.getByRole("button", { name: /^Import \d+ transactions$/ })).toBeDisabled();
  await ambiguous.getByRole("radio", { name: /^MM\/DD\/YYYY/ }).check();
  await expect(ambiguous.getByRole("button", { name: "Import 5 transactions" })).toBeEnabled();

  await page.getByRole("button", { name: "Import all ready files (3)" }).click();
  await expect(page.getByText("Imported 7 transactions from bank-details-posting.csv.")).toBeVisible();
  await expect(page.getByText("Imported 4 transactions from unfamiliar-reordered.csv.")).toBeVisible();
  await expect(page.getByText("Imported 5 transactions from us-ambiguous-dates.csv.")).toBeVisible();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");

  // Re-adding the same file reuses the confirmed mapping and imports nothing new.
  await page.getByTestId("file-input").setInputFiles(join(DIR, "bank-details-posting.csv"));
  const again = page.getByTestId("queue-item").filter({ hasText: "bank-details-posting.csv" });
  await again.getByLabel("Account").selectOption("demo-checking");
  await expect(again).toContainText("Using the mapping you confirmed for this account");
  await again.getByRole("button", { name: "Import 7 transactions" }).click();
  await expect(page.getByText("bank-details-posting.csv was already imported — nothing changed.")).toBeVisible();
});
