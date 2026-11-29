import { expect, type Page } from "@playwright/test";

export const ACCEPTANCE = "fixtures/synthetic/acceptance";

/** Wait until the latest change is persisted locally (IndexedDB). */
export async function saved(page: Page) {
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
}

export interface ProfileInput {
  alias: string;
  country: string;
  currency: string;
  timezone?: string;
  month: string;
  accounts: { name: string; type?: string }[];
  income?: { name: string; keywords: string }[];
  housing: string[] | null;
  categories?: { name: string; definition: string }[];
}

/** Fills the "Start My Finances" onboarding form exactly as a user would. */
export async function createProfile(page: Page, p: ProfileInput) {
  await page.goto("/start");
  await page.getByLabel("Profile name or alias").fill(p.alias);
  await page.getByLabel("Country (two-letter code)").fill(p.country);
  await page.getByLabel("Reporting currency").selectOption(p.currency);
  if (p.timezone) await page.getByLabel("Time zone").selectOption(p.timezone);
  await page.getByLabel("First month to reconcile").fill(p.month);
  const rows = page.getByTestId("account-row");
  for (const [i, a] of p.accounts.entries()) {
    if (i > 0) await page.getByRole("button", { name: "Add account" }).click();
    await rows.nth(i).getByLabel("Name").fill(a.name);
    if (a.type) await rows.nth(i).getByLabel("Type").selectOption(a.type);
  }
  for (const [i, inc] of (p.income ?? []).entries()) {
    await page.getByRole("button", { name: "Add income source" }).click();
    await page.getByLabel("Income source").nth(i).fill(inc.name);
    await page.getByLabel("Words on your statement").nth(i).fill(inc.keywords);
  }
  if (p.housing) {
    await page.getByLabel("Yes", { exact: true }).check();
    await page.getByLabel("Which housing costs?").fill(p.housing.join("\n"));
  } else {
    await page.getByLabel("No", { exact: true }).check();
  }
  for (const [i, c] of (p.categories ?? []).entries()) {
    await page.getByRole("button", { name: "Add category" }).click();
    await page.getByLabel("Category name").nth(i).fill(c.name);
    await page.getByLabel("What belongs here").nth(i).fill(c.definition);
  }
  await page.getByRole("button", { name: "Create my profile" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await saved(page);
}

/** Opens a statement file and imports it into the chosen account. */
export async function importFile(page: Page, file: string, accountId: string, confirm: { sign?: "money_in" | "money_out"; dateFormat?: string } = {}) {
  await page.getByTestId("statement-files").setInputFiles(file);
  const name = file.split("/").pop()!;
  const card = page.getByTestId("document-card").filter({ hasText: name });
  await card.getByLabel("Account").selectOption(accountId);
  if (confirm.sign) await card.getByLabel("Positive amounts mean").selectOption(confirm.sign);
  if (confirm.dateFormat) await card.getByLabel("Date format").selectOption(confirm.dateFormat);
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await expect(card.getByText(/transactions imported into/)).toBeVisible();
  await saved(page);
}

/** Confirms full-month coverage for every account and the completeness gate. */
export async function confirmSources(page: Page) {
  await page.getByTestId("step-sources").click();
  const rows = page.getByTestId("source-row");
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const full = rows.nth(i).getByRole("button", { name: "Covers the whole month" });
    if (await full.isVisible()) await full.click();
  }
  await page.getByRole("checkbox", { name: /I have added every statement/ }).check();
  await page.getByRole("button", { name: "Confirm my sources" }).click();
  await expect(page.getByTestId("step-sources")).toHaveAttribute("data-done", "true");
  await saved(page);
}

/**
 * Answers every open month-end question with "No", except those given explicitly. A housing answer gives each
 * expense's final personal amount (and, optionally, the payment it applies to by part of its label).
 */
export async function answerQuestions(page: Page, answers: Record<string, { text: string; housing?: Record<string, string>; payments?: Record<string, string> }> = {}) {
  await page.getByTestId("step-questions").click();
  for (const [id, a] of Object.entries(answers)) {
    const card = page.locator(`[data-testid="question-card"][data-question="${id}"]`);
    await card.getByRole("textbox").first().fill(a.text);
    if (a.housing) {
      for (const [name, amount] of Object.entries(a.housing)) await card.getByLabel(`${name} amount`, { exact: true }).fill(amount);
      for (const [name, label] of Object.entries(a.payments ?? {})) {
        const select = card.getByLabel(`${name} payment`, { exact: true });
        const value = await select.locator("option").filter({ hasText: label }).first().getAttribute("value");
        await select.selectOption(value!);
      }
      await card.getByRole("button", { name: "Save and apply housing amounts" }).click();
    } else await card.getByRole("button", { name: "Save answer" }).click();
    await expect(card.getByText("Answered", { exact: true })).toBeVisible();
  }
  const noButtons = page.getByTestId("question-card").getByRole("button", { name: "No", exact: true });
  while ((await noButtons.count()) > 0) {
    await noButtons.first().click();
    await saved(page);
  }
  await expect(page.getByTestId("step-questions")).toHaveAttribute("data-done", "true");
}

/** Confirms, on the Questions step, that each named answer is applied in the records (answered is not applied). */
export async function confirmApplied(page: Page, ids: string[]) {
  await page.getByTestId("step-questions").click();
  for (const id of ids) {
    const card = page.locator(`[data-testid="question-card"][data-question="${id}"]`);
    await expect(card.getByTestId("treatment-status")).toHaveText("Not yet applied");
    await card.getByRole("button", { name: "Yes, it is applied" }).click();
    await expect(card.getByTestId("treatment-status")).toHaveText("Applied");
  }
  await saved(page);
}

/** Approves the preview with an explicit statement. */
export async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${page.url()} scrolls sideways`).toBeLessThanOrEqual(0);
}

export async function approve(page: Page, monthLabel: string) {
  await page.getByTestId("step-preview").click();
  await noHorizontalScroll(page);
  const box = page.getByTestId("approval");
  await box.getByRole("checkbox").check();
  await box.getByLabel("Approval statement").fill(`Yes, I explicitly approve the complete ${monthLabel} preview as final.`);
  await box.getByRole("button", { name: `Approve ${monthLabel}` }).click();
  await expect(page.getByTestId("approved-card")).toBeVisible();
  await saved(page);
}

/** Opens the "Decide" editor for a transaction question and saves a classification. */
export async function classify(page: Page, description: string, c: { type: string; category?: string; income?: string; scope?: "this" | "month" | "permanent" }) {
  await page.getByTestId("step-classify").click();
  await page.getByTestId("txn-question").filter({ hasText: description }).first().getByRole("button", { name: "Decide" }).click();
  const editor = page.getByTestId("txn-editor");
  await editor.getByLabel("Type").selectOption(c.type);
  if (c.category) await editor.getByLabel("Category").selectOption(c.category);
  if (c.income) await editor.getByLabel("Income source").selectOption(c.income);
  if (c.scope) await editor.getByLabel("Apply to").selectOption(c.scope);
  if (c.scope === "permanent") await editor.getByRole("checkbox", { name: /create a permanent rule/ }).check();
  await editor.getByRole("button", { name: "Save classification" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await saved(page);
}
