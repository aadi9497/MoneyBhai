import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { approve, saved } from "./helpers";

/**
 * Historical drafts saved by an EARLIER version of the migration feature (frozen fixture produced at commit
 * d38fc3d, see scripts/generate-legacy-draft-fixture.ts), loaded into the browser's storage exactly as that
 * version stored them, then upgraded by the current version. Synthetic data only.
 */
const LEGACY = JSON.parse(readFileSync("fixtures/synthetic/migration/legacy-historical-drafts.app.json", "utf8"));

test("existing historical drafts: Decide → category → Save resolves, persists, and the months can be approved", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.evaluate(async (app) => {
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("moneybhai", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("state");
      open.onsuccess = () => {
        const tx = open.result.transaction("state", "readwrite");
        tx.objectStore("state").put(app, "app-v2");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
  }, LEGACY);
  await page.goto("/reconcile");
  await expect(page.getByRole("button", { name: /September 2025/ })).toContainText("Approved");
  await page.getByRole("button", { name: /September 2025/ }).click();
  await page.getByTestId("step-preview").click();
  const septemberBefore = await page.getByTestId("approved-card").locator("dl").innerText();

  // October 2025 (draft): the exact reported steps.
  await page.getByRole("button", { name: /October 2025/ }).click();
  await page.getByTestId("step-classify").click();
  const items = page.getByTestId("txn-question");
  const q = (t: string) => items.filter({ hasText: t });
  await expect(items).toHaveCount(3);
  await q("Corner store").getByRole("button", { name: "Decide" }).click();
  await page.getByTestId("txn-editor").getByLabel("Category").selectOption("household");
  await page.getByTestId("txn-editor").getByRole("button", { name: "Save classification" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await saved(page);
  await expect(q("Corner store")).toHaveCount(0);
  await expect(items).toHaveCount(2);

  // The item the classification could not answer before: Decide now shows it and answers it directly.
  await q("Same payment").getByRole("button", { name: "Decide" }).click();
  const open = page.getByTestId("txn-open-item").filter({ hasText: "same account, amount" });
  await expect(open).toBeVisible();
  await open.getByRole("button", { name: "Separate payments — keep both" }).click();
  await expect(page.getByTestId("txn-open-items")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await q("Rent - Oak St").getByRole("button", { name: "Decide" }).click();
  await page.getByTestId("txn-editor").getByLabel("Personal housing amount").fill("1500.00");
  await page.getByTestId("txn-editor").getByRole("button", { name: "Save amount" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await saved(page);
  await expect(items).toHaveCount(0);

  // Category totals updated immediately.
  await page.getByTestId("step-preview").click();
  await expect(page.getByTestId("category-totals").locator("li").filter({ hasText: /^Household/ })).toContainText("$23.15");

  // November 2025: a possible duplicate — Decide, choose a category and save: the editor stays open on what is left.
  await page.getByRole("button", { name: /November 2025/ }).click();
  await page.getByTestId("step-classify").click();
  await q("Cafe Milano").getByRole("button", { name: "Decide" }).click();
  await page.getByTestId("txn-editor").getByLabel("Category").selectOption("food");
  await page.getByTestId("txn-editor").getByRole("button", { name: "Save classification" }).click();
  await expect(page.getByTestId("txn-open-item").filter({ hasText: "matches another transaction" })).toBeVisible();
  await page.getByRole("button", { name: "Separate payments — keep both" }).click();
  await expect(page.getByTestId("txn-open-items")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await q("Rent - Oak St").getByRole("button", { name: "Decide" }).click();
  await page.getByTestId("txn-editor").getByLabel("Personal housing amount").fill("1500.00");
  await page.getByTestId("txn-editor").getByRole("button", { name: "Save amount" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await saved(page);
  await expect(items).toHaveCount(0);

  // Persists after a refresh and switching months.
  await page.reload();
  await page.getByRole("button", { name: /October 2025/ }).click();
  await page.getByTestId("step-classify").click();
  await expect(items).toHaveCount(0);
  await page.getByTestId("step-preview").click();
  await expect(page.getByTestId("category-totals").locator("li").filter({ hasText: /^Household/ })).toContainText("$23.15");
  await expect(page.getByTestId("blocker")).toHaveCount(0);
  await approve(page, "October 2025");
  await page.getByRole("button", { name: /November 2025/ }).click();
  await approve(page, "November 2025");

  // The approved month from the earlier version is unchanged.
  await page.getByRole("button", { name: /September 2025/ }).click();
  await page.getByTestId("step-preview").click();
  expect(await page.getByTestId("approved-card").locator("dl").innerText()).toBe(septemberBefore);
  expect(errors).toEqual([]);
});
