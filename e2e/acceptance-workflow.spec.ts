import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import ExcelJS from "exceljs";
import { ACCEPTANCE, answerQuestions, approve, confirmApplied, confirmSources, createProfile, importFile, noHorizontalScroll, saved } from "./helpers";

/**
 * The mandatory acceptance test driven through the real UI with synthetic
 * statements: fresh empty profile → CSV import with manual confirmations →
 * source validation → mandatory questions → classification and exact personal
 * share → editable preview → explicit approval → Overview, All Transactions,
 * Excel and PDF all show the same approved figures → reload.
 *
 * Expected (fixtures/synthetic/acceptance/expected-results.json, without Money Owed):
 * income 3,000.00; expenses 1,120.00 (rent 1,000 + dinner share 60 + groceries 80 − refund 20);
 * net 1,880.00; savings rate 62.67%; investments 400.00; Priya's 60.00 under Other Entries – Received.
 */
test("acceptance month reconciles to the expected figures through the UI", async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome to MoneyBhai" })).toBeVisible();

  await createProfile(page, {
    alias: "Acceptance Saver", country: "US", currency: "USD", timezone: "America/New_York", month: "2026-06",
    accounts: [{ name: "Acceptance Checking" }, { name: "Acceptance Card", type: "credit_card" }],
    income: [{ name: "Northwind salary", keywords: "NORTHWIND DATA" }],
    housing: ["Rent"],
  });
  await expect(page.getByTestId("ai-mode")).toHaveText("Local mode — no external AI provider configured");

  // Two statements at once; the card CSV's sign cannot be proven, so it must be asked.
  await importFile(page, `${ACCEPTANCE}/acceptance-checking-2026-06.csv`, "acceptance-checking");
  const card = page.getByTestId("document-card").filter({ hasText: "acceptance-card-2026-06.csv" });
  await page.getByTestId("statement-files").setInputFiles(`${ACCEPTANCE}/acceptance-card-2026-06.csv`);
  await card.getByLabel("Account").selectOption("acceptance-card");
  await expect(card.getByRole("button", { name: "Import these transactions" })).toBeDisabled();
  await expect(card.getByText("in or out?").first()).toBeVisible();
  await card.getByLabel("Positive amounts mean").selectOption("money_out");
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await expect(card.getByText("4 transactions imported into Acceptance Card.")).toBeVisible();
  await saved(page);

  // Re-importing the same statement adds nothing.
  await page.getByTestId("statement-files").setInputFiles(`${ACCEPTANCE}/acceptance-checking-2026-06.csv`);
  await expect(page.getByTestId("document-card").filter({ hasText: "acceptance-checking-2026-06.csv" })).toHaveCount(2);
  const again = page.getByTestId("document-card").filter({ hasText: "acceptance-checking-2026-06.csv" }).last();
  await again.getByLabel("Account").selectOption("acceptance-checking");
  await again.getByRole("button", { name: "Import these transactions" }).click();
  await expect(again.getByText(/^0 transactions imported|already imported/)).toBeVisible();
  await saved(page);

  await confirmSources(page);
  await answerQuestions(page, {
    "mandatory:housing": { text: "Rent 1000.00 is all mine.", housing: { Rent: "1000.00" }, payments: { Rent: "MAPLE COURT APTS RENT ACH" } },
    "mandatory:shared": { text: "Yes — Tandoori Nights; my exact share is 60.00." },
    "mandatory:reimbursements": { text: "Priya sent me 60.00 for her part of dinner." },
  });

  // The housing amount is applied to its payment (no separate per-bill step); Priya's transfer is classified.
  await page.getByTestId("step-classify").click();
  const q = (text: string) => page.getByTestId("txn-question").filter({ hasText: text });
  await q("SWIFTPAY FROM PRIYA SHAH").getByRole("button", { name: "Decide" }).click();
  let editor = page.getByTestId("txn-editor");
  await editor.getByLabel("Type").selectOption("money_received");
  await editor.getByRole("button", { name: "Save classification" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(q("MAPLE COURT APTS RENT ACH")).toHaveCount(0);
  await saved(page);

  // Editable preview: the dinner's exact personal share is set from the preview row.
  await page.getByTestId("step-preview").click();
  await expect(page.getByTestId("category-totals")).toContainText("Transport");
  await page.getByTestId("preview-row").filter({ hasText: "TANDOORI NIGHTS" }).getByRole("button").first().click();
  editor = page.getByTestId("txn-editor");
  await editor.getByLabel("Your amount").fill("60.00");
  await editor.getByRole("button", { name: /Save/ }).nth(1).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await saved(page);

  await expect(page.getByTestId("preview-income")).toHaveText("$3,000.00");
  await expect(page.getByTestId("preview-expenses")).toHaveText("$1,120.00");
  await expect(page.getByTestId("preview-net")).toHaveText("$1,880.00");
  await expect(page.getByTestId("preview-rate")).toHaveText("62.67%");
  await expect(page.getByTestId("preview-row").filter({ hasText: "TANDOORI NIGHTS" })).toContainText("original $180.00");
  await expect(page.getByTestId("validation").getByLabel("fail")).toHaveCount(0);
  // Answered is not applied: the shared-expense and reimbursement answers are confirmed against the records.
  await expect(page.getByTestId("blocker").filter({ hasText: "Answered, not yet applied" })).toHaveCount(2);
  await confirmApplied(page, ["mandatory:shared", "mandatory:reimbursements"]);
  await approve(page, "June 2026");

  // Overview reconciles to the approved ledger.
  await page.goto("/");
  await expect(page.getByTestId("kpi-income")).toHaveText("$3,000.00");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("$1,120.00");
  await expect(page.getByTestId("kpi-net")).toHaveText("$1,880.00");
  await expect(page.getByTestId("kpi-rate")).toHaveText("62.67%");
  await expect(page.getByTestId("kpi-investments")).toHaveText("$400.00");
  await expect(page.getByTestId("kpi-received")).toHaveText("$60.00");
  await expect(page.getByTestId("overview-categories")).toContainText("Shopping");
  await expect(page.locator("main")).not.toContainText(/Money Owed|Outstanding|Bills/);
  await noHorizontalScroll(page);

  // Excel download: the consolidated workbook with the same totals.
  const [xlsx] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-excel").click()]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(await xlsx.path()) as unknown as ArrayBuffer);
  const names = wb.worksheets.map((s) => s.name);
  expect(names).toEqual(expect.arrayContaining(["Overview", "Master Data", "Income", "Other Entries", "Rulebook"]));
  expect(names.some((n) => /Owed|Bills/i.test(n))).toBe(false);
  const flat = wb.worksheets.flatMap((s) => s.getSheetValues().flat().map((v) => (typeof v === "object" && v && "result" in v ? (v as { result: unknown }).result : v)));
  expect(flat).toEqual(expect.arrayContaining([1120, 3000]));

  // PDF download.
  const [pdf] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-pdf").click()]);
  const pdfText = readFileSync(await pdf.path()).toString("latin1");
  expect(pdfText.startsWith("%PDF")).toBe(true);
  expect(pdfText).toContain("1,120.00");
  expect(pdfText).not.toMatch(/Money Owed|Outstanding/);

  // All Transactions shows the approved, locked records with evidence.
  await page.goto("/transactions");
  await expect(page.getByTestId("transaction-row")).toHaveCount(9);
  await noHorizontalScroll(page);
  await page.getByTestId("transaction-row").filter({ hasText: "TANDOORI NIGHTS" }).first().click();
  await expect(page.getByText(/This month is approved and its records are official/)).toBeVisible();
  await expect(page.getByTestId("evidence")).toContainText("acceptance-card-2026-06.csv");
  await page.keyboard.press("Escape");

  await page.goto("/reconcile");
  await expect(page.getByTestId("approved-card")).toBeVisible();

  // State survives a reload (IndexedDB).
  await page.reload();
  await page.goto("/");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("$1,120.00");

  // The downloaded workbook restores the approved month exactly into another profile.
  await createProfile(page, {
    alias: "Restored Saver", country: "US", currency: "USD", month: "2026-07",
    accounts: [{ name: "Acceptance Checking" }, { name: "Acceptance Card", type: "credit_card" }], housing: ["Rent"],
  });
  await page.goto("/settings");
  await page.getByTestId("workbook-file").setInputFiles(await xlsx.path());
  await page.getByRole("checkbox", { name: /Restore the approved months/ }).check();
  await page.getByRole("button", { name: "Restore months" }).click();
  await expect(page.getByText("Restored 2026-06.")).toBeVisible();
  await saved(page);
  await page.goto("/");
  await expect(page.getByTestId("kpi-income")).toHaveText("$3,000.00");
  await expect(page.getByTestId("kpi-expenses")).toHaveText("$1,120.00");
  await expect(page.getByTestId("kpi-rate")).toHaveText("62.67%");
  expect(errors).toEqual([]);
});
