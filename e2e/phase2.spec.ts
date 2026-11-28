import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { expect, test, type Page } from "@playwright/test";

/**
 * Phase 2 through the real UI: historical workbook import → confirm → approve →
 * dashboards, Master Data, Excel and PDF all show the same approved totals.
 * Expected figures are the synthetic Jan–Jul 2026 workbook's approved totals.
 */
test.describe.configure({ mode: "serial" });

const INCOME = "$34,570.00";
const EXPENSES = "$14,164.75";
const SAVINGS = "$20,405.25";

async function go(page: Page, path: string) {
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await page.goto(path);
}

async function loadApprovedHistory(page: Page) {
  await page.goto("/import?mode=history");
  await page.getByRole("button", { name: "Load demo history (Jan–Jul 2026)" }).click();
  await expect(page.getByTestId("workbook-preview")).toContainText("7 totals rows ignored");
  await expect(page.getByTestId("workbook-preview")).toContainText("7 of 7 stated totals match the rows");
  await page.getByRole("button", { name: /^Import \d+ historical transactions$/ }).click();
  await expect(page.getByRole("status")).toContainText("Imported");
  const panel = page.getByTestId("historical-months");
  await panel.getByRole("button", { name: "Confirm workbook covers 7 months" }).click();
  await panel.getByRole("button", { name: "Approve 7 ready months" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve months" }).click();
  await expect(panel).toBeHidden();
}

test("historical workbook → approved months → dashboards, Master Data, Excel and PDF reconcile", async ({ page }) => {
  await loadApprovedHistory(page);

  await go(page, "/insights");
  await expect(page.getByTestId("dashboard-basis")).toHaveText("Approved · 7 months");
  await expect(page.getByTestId("dash-income")).toHaveText(INCOME);
  await expect(page.getByTestId("dash-expenses")).toHaveText(EXPENSES);
  await expect(page.getByTestId("dash-savings")).toHaveText(SAVINGS);
  await expect(page.getByTestId("category-matrix")).toContainText(EXPENSES);
  // Drill-through from a category to its transactions.
  await page.getByTestId("category-breakdown").getByRole("button", { name: /Rent/ }).click();
  await expect(page.getByTestId("drill-summary")).toContainText("$9,109.80");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  // Monthly view with month-on-month comparison.
  await page.getByRole("tab", { name: "Monthly" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dashboards · July 2026");
  await expect(page.getByTestId("mom-table")).toContainText("Jun 2026");

  await page.goto("/master-data");
  const totals = page.getByTestId("ledger-totals");
  await expect(totals).toContainText(EXPENSES);
  await expect(totals).toContainText(INCOME);
  await page.getByLabel("Search ledger").fill("bean there");
  await expect(page.getByTestId("ledger-row").first()).toContainText("BEAN THERE CAFE");
  await page.getByLabel("Search ledger").fill("");

  await page.goto("/reports");
  await expect(page.getByTestId("validation-status")).toHaveText(/^(\d+) \/ \1 checks passed$/);
  const [xlsx] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download Excel (.xlsx)" }).click()]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync((await xlsx.path())!) as unknown as ArrayBuffer);
  const md = wb.getWorksheet("Master Data")!;
  const header = (md.getRow(1).values as unknown[]).map(String);
  const expenseCol = header.indexOf("Expense");
  const totalCell = md.getRow(md.rowCount).getCell(expenseCol).value as { result: number };
  expect(totalCell.result).toBe(14164.75);
  expect(wb.worksheets.map((w) => w.name)).toContain("Expenses 2026-07");
  const [pdf] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download PDF report" }).click()]);
  const text = readFileSync((await pdf.path())!).toString("latin1");
  expect(text.startsWith("%PDF-")).toBe(true);
  for (const v of [INCOME, EXPENSES, SAVINGS]) expect(text).toContain(`(${v})`);
});

test("drafts are labelled and excluded from Master Data; an Excel statement skips its Total row", async ({ page }) => {
  await page.goto("/import");
  await page.getByRole("button", { name: "Rewards Credit Card · Oct 2026 (Excel)" }).click();
  await expect(page.getByText("1 totals/balance rows ignored")).toBeVisible();
  await page.getByRole("button", { name: /^Import \d+ transactions$/ }).click();
  await expect(page.getByRole("status")).toContainText("Imported 25 transactions");

  await go(page, "/insights");
  await expect(page.getByTestId("dashboard-basis")).toHaveText("Draft — not yet approved");
  await page.goto("/master-data");
  await expect(page.getByText("No approved months yet.")).toBeVisible();
});
