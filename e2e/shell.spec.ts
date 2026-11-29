import { expect, test } from "@playwright/test";
import { createProfile } from "./helpers";

const ROUTES = ["/", "/reconcile", "/transactions", "/rulebook", "/settings", "/start"];
const TABS = ["Overview", "Monthly Reconciliation", "All Transactions", "Rulebook", "Settings"];

test("a fresh device shows the two first-run choices and no data", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome to MoneyBhai" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Start My Finances" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Explore Demo" })).toBeVisible();
  await expect(page.getByTestId("ai-mode")).toHaveText("Local mode — no external AI provider configured");
});

test("every screen loads without errors or horizontal scrolling, with exactly five tabs", async ({ page, isMobile }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await createProfile(page, { alias: "Shell Check", country: "IN", currency: "INR", month: "2026-09", accounts: [{ name: "Savings One", type: "savings" }], housing: null });
  for (const route of ROUTES) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(200);
    await expect(page.locator("main h1")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${route} overflows`).toBeLessThanOrEqual(0);
    await expect(page.locator("body")).not.toContainText(/Money Owed|Outstanding money|Bills & Obligations|Receivable|Payable/);
  }
  const nav = page.getByRole("navigation", { name: isMobile ? "Mobile navigation" : "Main navigation" });
  await expect(nav.getByRole("link")).toHaveCount(5);
  if (!isMobile) await expect(nav.getByRole("link")).toHaveText(TABS);
  await nav.getByRole("link").nth(3).click();
  await expect(page).toHaveURL(/\/rulebook$/);
  await expect(page.getByRole("heading", { name: "Rulebook", level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});

test("removed screens and unknown routes return a real 404", async ({ page }) => {
  for (const route of ["/money-owed", "/bills", "/review", "/import", "/definitely-not-a-page"]) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(404);
  }
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});
