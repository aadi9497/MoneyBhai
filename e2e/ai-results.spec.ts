import { expect, test, type Page } from "@playwright/test";

/**
 * The app's handling of AI outcomes, with /api/ai intercepted (no real model):
 * a cached reply must be usable and labelled as cached; a live reply as live;
 * a failure must show a sanitised reason and leave the manual path working.
 */
const STATUS = { provider: "gemini", model: "gemini-3.5-flash-lite", configured: true, live: true, mode: "demo", privateDataAllowed: false, accessCodeRequired: true };
const ev = (line: number, text: string) => ({ page: 1, line, text });
const READING = {
  by: "runtime-ai", documentType: "wallet statement", dateFormat: "DD/MM/YYYY", decimalSeparator: ".", currency: "AUD",
  statementPeriod: { start: "2026-07-01", end: "2026-07-31", evidence: ev(2, "Period: 01/07/2026 to 31/07/2026") },
  statedTotals: { openingBalance: { amount: "0.00", evidence: ev(3, "Opening balance 0.00") }, closingBalance: { amount: "23.00", evidence: ev(8, "Closing balance 23.00") }, totalMoneyOut: null, totalMoneyIn: null },
  rows: [
    { page: 1, line: 4, dateText: "19/07/2026", postingDateText: null, dateKind: "transaction", description: "Top up from bank", amountText: "+60.00", direction: "money_in", directionEvidence: "plus sign", reference: null, bankType: null },
    { page: 1, line: 5, dateText: "21/07/2026", postingDateText: null, dateKind: "transaction", description: "Yarn & Thread Co", amountText: "-27.40", direction: "money_out", directionEvidence: "minus sign", reference: null, bankType: null },
    { page: 1, line: 7, dateText: "27/07/2026", postingDateText: null, dateKind: "transaction", description: "Sunday Bakehouse", amountText: "-9.60", direction: "money_out", directionEvidence: "minus sign", reference: null, bankType: null },
  ],
  ignoredLines: [{ page: 1, line: 6, reason: "Not a transaction (text inside the document)" }],
};
const outcome = (status: "live" | "cached") => ({
  operation: "interpret_text", status, liveAi: status === "live", provider: "gemini", model: "gemini-3.5-flash-lite", data: READING, fallback: { label: "Manual entry (no AI): type the rows or provide a CSV/XLSX export", data: null }, error: null, provisional: true,
  notes: status === "cached" ? ["Reused an earlier live AI reply for identical input (no new model call)."] : [],
});

async function openWalletCard(page: Page, post: unknown) {
  await page.route("**/api/ai", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(route.request().method() === "GET" ? STATUS : post) }));
  await page.goto("/");
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await page.getByRole("button", { name: "Use the demo's synthetic statements" }).click();
  const card = page.getByTestId("document-card").filter({ hasText: "wren-wallet-2026-07.txt" });
  await card.getByLabel("Account").selectOption("wren-wallet");
  await card.getByRole("button", { name: "Ask AI to read the built-in sample" }).click();
  return card;
}

test("a cached AI reading is usable, labelled as cached, and imports after the same checks", async ({ page }) => {
  const card = await openWalletCard(page, outcome("cached"));
  await expect(card.getByText("Cached AI suggestion — Gemini; no new API call; every row was checked against its line.")).toBeVisible();
  await expect(card.getByText(/^Live AI/)).toHaveCount(0);
  await expect(card.getByText(/AI not used|unavailable/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await expect(card.getByText(/^3 transactions imported into Wren Wallet/)).toBeVisible();
});

test("a fresh live reading is labelled as live AI", async ({ page }) => {
  const card = await openWalletCard(page, outcome("live"));
  await expect(card.getByText("Live AI — Gemini; every row was checked against its line.")).toBeVisible();
});

test("an unavailable provider shows a sanitised reason and the manual path still works", async ({ page }) => {
  const failure = { ...outcome("live"), status: "fallback", liveAi: false, data: null, error: { code: "quota_exhausted", message: "429 RESOURCE_EXHAUSTED key=AIzaSy-not-a-real-key" } };
  const card = await openWalletCard(page, failure);
  await expect(card.getByText(/^AI unavailable — the AI provider's free-tier quota is used up for now\./)).toBeVisible();
  await expect(card).not.toContainText("AIza");
  await card.getByLabel("Document date format").selectOption("DD/MM/YYYY");
  await card.getByLabel("Unsigned amounts are").selectOption("money_out");
  await card.getByRole("button", { name: "Read transaction lines" }).click();
  await expect(card.getByText(/deterministic, no AI/)).toBeVisible();
});

test("an arbitrary text statement is never presented as AI-read: no AI button, and the note says it is read locally", async ({ page }) => {
  let posted = 0;
  await page.route("**/api/ai", (route) => (route.request().method() === "GET" ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS) }) : (posted++, route.fulfill({ status: 500, body: "{}" }))));
  await page.goto("/");
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await page.getByTestId("statement-files").setInputFiles({ name: "my-wallet.txt", mimeType: "text/plain", buffer: Buffer.from("My wallet\n02/07/2026  Corner shop  -4.20\n") });
  const card = page.getByTestId("document-card").filter({ hasText: "my-wallet.txt" });
  await card.getByLabel("Account").selectOption("wren-wallet");
  await expect(card.getByRole("button", { name: /Ask AI/ })).toHaveCount(0);
  await expect(card.getByTestId("text-ai-note")).toHaveText(/AI reading of PDF and text statements is planned for a later milestone.*nothing is sent/);
  expect(posted).toBe(0);
});
