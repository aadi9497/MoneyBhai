import { expect, test } from "@playwright/test";

const ROUTES = ["/", "/transactions", "/import", "/review", "/review/approve", "/money-owed", "/settings", "/insights", "/master-data", "/reports", "/bills", "/ask", "/more"];

test("every screen loads without console errors or horizontal scrolling", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  for (const route of ROUTES) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(200);
    await expect(page.locator("main h1")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${route} overflows`).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
});

test("unknown routes return a real 404", async ({ page }) => {
  const response = await page.goto("/definitely-not-a-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("demo warning is always visible and later-phase screens are honest placeholders", async ({ page }) => {
  await page.goto("/bills");
  await expect(page.getByRole("note", { name: "Demonstration mode" })).toContainText("synthetic data only");
  await expect(page.getByText("Not available yet")).toBeVisible();
  await expect(page.locator("main").getByRole("button")).toHaveCount(0);
});

test("navigation works on this viewport", async ({ page, isMobile }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: isMobile ? "Mobile navigation" : "Main navigation" });
  await expect(nav).toBeVisible();
  if (isMobile) {
    await expect(nav.getByRole("link")).toHaveText(["Overview", "Transactions", "Import", "Review", "More"]);
  } else {
    await expect(nav.getByRole("link")).toHaveText([
      "Overview",
      "Transactions",
      "Import Statements",
      "Review Centre",
      "Dashboards",
      "Master Data",
      "Money Owed",
      /Bills/,
      "Reports",
      "Settings",
    ]);
  }
  await nav.getByRole("link", { name: /^Review/ }).click();
  await expect(page).toHaveURL(/\/review$/);
  await expect(page.getByRole("heading", { name: "Review Centre", level: 1 })).toBeVisible();
});

test("demo statements load and the demo can be reset", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Load sample statements" }).click();
  await expect(page.getByRole("heading", { name: "October 2026" })).toBeVisible();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await page.goto("/transactions");
  await expect(page.getByTestId("txn-row").first()).toBeVisible();
  await page.goto("/settings");
  await page.getByRole("button", { name: "Reset demo" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reset demo" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Load sample statements" })).toBeVisible();
});
