import { readFileSync } from "node:fs";
import { expect, test, type Page, type Request } from "@playwright/test";
import { classificationContextHash, type ClassifyTransactionsInput } from "../src/lib/ai/transaction-classification";
import { createProfile, saved } from "./helpers";

/**
 * Phase 1B.2 in the app: AI transaction classification in Monthly Reconciliation and All Transactions.
 * /api/ai is INTERCEPTED (no real model): these tests check the boundary (only approved synthetic
 * transactions in an unchanged synthetic profile context), what is sent, the labelling (live AI /
 * cached / failed / rule / your decision / needs you) and that nothing becomes official until the
 * user accepts, confirms or answers it.
 */
const US = "fixtures/synthetic/transaction-classification/us-merchant-mix.csv";
const A = "synthetic-household-groceries";
const STATUS = { provider: "gemini", model: "gemini-3.1-flash-lite", configured: true, credentialsConfigured: true, accessCodeRequired: false, accessCodeConfigured: true, diagnosticsAvailable: false, mode: "demo", privateDataAllowed: false };

type Proposal = { type: string | null; categoryId: string | null; status: "proposed" | "needs_confirmation" | "needs_information"; question?: string; options?: { label: string; type: string; categoryId: string | null }[] };
/** What the mocked model "understands" (only these; the rest stay unaccounted → open questions). */
const SCRIPT: Record<string, Proposal> = {
  "KROGER #612": { type: "personal_expense", categoryId: "household", status: "proposed" },
  "TRADER JOE'S #551": { type: "personal_expense", categoryId: "household", status: "proposed" },
  "UBER *TRIP": { type: "personal_expense", categoryId: "transport", status: "proposed" },
  "PAYMENT THANK YOU": { type: "credit_card_repayment", categoryId: null, status: "needs_confirmation", question: "Is this a repayment of your card (not income)?" },
  "KROGER #612 REFUND": { type: "merchant_refund", categoryId: "household", status: "needs_confirmation", question: "Is this a refund of an earlier Kroger purchase?" },
  "WALMART SUPERCENTER #2741": { type: null, categoryId: null, status: "needs_information", question: "Walmart sells groceries and general goods — what was this purchase?", options: [{ label: "Groceries for the home", type: "personal_expense", categoryId: "household" }, { label: "Other shopping", type: "personal_expense", categoryId: "shopping" }] },
};

function reply(input: ClassifyTransactionsInput, over: Record<string, unknown> = {}) {
  const proposals = input.transactions.filter((t) => SCRIPT[t.description]).map((t) => {
    const s = SCRIPT[t.description];
    return { txnId: t.txnId, merchantType: "test", type: s.type, categoryId: s.categoryId, incomeSourceId: null, status: s.status, uncertainty: s.status === "proposed" ? "low" : "medium", rationale: `Mocked reading of “${t.description}”.`, evidence: { kind: "description", ref: null, text: null }, question: s.question ?? null, options: s.options ?? [] };
  });
  const unaccounted = input.transactions.filter((t) => !SCRIPT[t.description]).map((t) => t.txnId);
  return { operation: "classify_transactions", status: "live", liveAi: true, provider: "gemini", model: "gemini-3.1-flash-lite", data: { contextHash: classificationContextHash(input), proposals, unaccounted, rejected: [] }, fallback: null, error: null, provisional: true, notes: [], ...over };
}

async function interceptAi(page: Page, over: Record<string, unknown> = {}) {
  const posts: { operation: string; fixture?: { sha256: string }; input: ClassifyTransactionsInput }[] = [];
  await page.route("**/api/ai", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS) });
    const body = JSON.parse((route.request() as Request).postData() ?? "{}");
    posts.push(body);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply(body.input, over)) });
  });
  return posts;
}

async function openSynthetic(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await page.goto("/settings");
  await page.getByTestId(`synthetic-open-${A}`).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await saved(page);
  await page.getByLabel("Month to reconcile").fill("2026-11");
  await page.getByRole("button", { name: /Start month|Open/ }).click();
}

async function importUs(page: Page, bytes = readFileSync(US), name = "us-merchant-mix.csv") {
  await page.getByTestId("statement-files").setInputFiles({ name, mimeType: "text/csv", buffer: bytes });
  const card = page.getByTestId("document-card").filter({ hasText: name });
  await card.getByLabel("Account", { exact: true }).selectOption({ label: "Synthetic USD card · USD" });
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await expect(card.getByText(/transactions imported into/)).toBeVisible();
  await saved(page);
}

async function sources(page: Page) {
  await page.getByTestId("step-sources").click();
  const rows = page.getByTestId("source-row");
  for (let i = 0; i < (await rows.count()); i++) {
    const full = rows.nth(i).getByRole("button", { name: "Covers the whole month" });
    if (await full.isVisible()) await full.click();
    else await rows.nth(i).getByRole("button", { name: "No activity this month" }).click();
  }
  await page.getByRole("checkbox", { name: /I have added every statement/ }).check();
  await page.getByRole("button", { name: "Confirm my sources" }).click();
  await expect(page.getByTestId("step-sources")).toHaveAttribute("data-done", "true");
  await saved(page);
}

test("synthetic profile: explicit AI classification → proposals, confirmations and questions → accepted by the user, never as rules", async ({ page }) => {
  const posts = await interceptAi(page);
  await openSynthetic(page);
  await importUs(page);
  await sources(page);
  await page.getByTestId("step-classify").click();

  const panel = page.getByTestId("ai-classification");
  await expect(panel).toContainText("Synthetic profile A");
  await expect(panel).toContainText("Sends 15 open transaction(s)");
  await expect(panel).toContainText("1 transaction(s) already decided");
  await panel.getByTestId("ai-classify-run").click();
  await expect(panel.getByTestId("ai-classification-result")).toContainText("Live AI");
  await expect(panel.getByTestId("ai-classification-result")).toContainText("3 proposal(s) to accept or change · 2 need your confirmation · 1 need information only you have · 9 not classified validly");

  // What was sent: one bounded request, from the approved fixture, without the locally decided transaction.
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ operation: "classify_transactions", fixture: { sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } });
  expect(posts[0].input.transactions).toHaveLength(15);
  expect(posts[0].input.transactions.map((t) => t.description)).not.toContain("CASHBACK REWARD");
  expect(posts[0].input.profileContextId).toBe(A);

  // Review: proposals, confirmations and a question.
  await expect(page.locator('[data-testid="txn-question"][data-kind="ai_proposal"]')).toHaveCount(3);
  await expect(page.locator('[data-testid="txn-question"][data-kind="ai_confirm"]')).toHaveCount(2);
  await expect(page.getByTestId("txn-question").filter({ hasText: "WALMART" })).toContainText("Walmart sells groceries and general goods");

  // Bulk acceptance: only the three that need no confirmation.
  await page.getByTestId("ai-accept-all").click();
  await saved(page);
  await expect(page.locator('[data-testid="txn-question"][data-kind="ai_proposal"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="txn-question"][data-kind="ai_confirm"]')).toHaveCount(2);

  // A material assumption is confirmed explicitly; a question is answered with an option.
  await page.locator('[data-testid="txn-question"][data-kind="ai_confirm"]').filter({ hasText: "PAYMENT THANK YOU" }).getByTestId("ai-accept").click();
  await saved(page);
  await page.getByTestId("txn-question").filter({ hasText: "WALMART" }).getByRole("button", { name: /^Groceries for the home — Personal expense/ }).click();
  await saved(page);
  await expect(page.locator('[data-testid="txn-question"][data-kind="ai_confirm"]')).toHaveCount(1);

  // All Transactions: user-confirmed vs still-proposed AI vs rule-based.
  await page.goto("/transactions");
  const row = (d: string) => page.getByTestId("transaction-row").filter({ hasText: d });
  await expect(row("TRADER JOE'S #551").locator("[data-layer]")).toHaveText("Your decision");
  await expect(row("PAYMENT THANK YOU").locator("[data-layer]")).toHaveText("Your decision");
  await expect(row("KROGER #612 REFUND").locator("[data-layer]")).toHaveText("AI proposal · live AI");
  await expect(row("CASHBACK REWARD").locator("[data-layer]")).toHaveText("Rule");
  await expect(row("COSTCO WHSE #0412").locator("[data-layer]")).toHaveText("Needs you");

  // No permanent rule was created.
  await page.goto("/rulebook");
  await expect(page.getByText("TRADER JOE")).toHaveCount(0);
});

test("a failed AI call is labelled as failed and changes nothing", async ({ page }) => {
  await interceptAi(page, { status: "error", liveAi: false, data: null, error: { code: "quota_exhausted", message: "quota" } });
  await openSynthetic(page);
  await importUs(page);
  await sources(page);
  await page.getByTestId("step-classify").click();
  await page.getByTestId("ai-classify-run").click();
  await expect(page.getByTestId("ai-classification-result")).toContainText("AI failed");
  await expect(page.getByTestId("ai-proposal")).toHaveCount(0);
});

test("an altered statement in a synthetic profile stays on the device: nothing is offered for AI", async ({ page }) => {
  const posts = await interceptAi(page);
  await openSynthetic(page);
  await importUs(page, Buffer.from(readFileSync(US, "utf8").replace("KROGER #612,", "MY LOCAL SHOP,")), "my-us-statement.csv");
  await sources(page);
  await page.getByTestId("step-classify").click();
  await expect(page.getByTestId("ai-classification-unavailable")).toContainText("Nothing to classify");
  await expect(page.getByTestId("ai-classify-run")).toHaveCount(0);
  expect(posts).toHaveLength(0);
});

test("an edited synthetic profile no longer qualifies, and personal profiles never offer AI classification", async ({ page }) => {
  const posts = await interceptAi(page);
  await openSynthetic(page);
  await page.goto("/settings");
  await expect(page.getByTestId("synthetic-context-status")).toContainText("matches the approved synthetic context");
  await page.goto("/rulebook");
  await page.getByLabel("New category name").fill("Pets");
  await page.getByLabel("New category definition").fill("Pet food and vet bills");
  await page.getByRole("button", { name: "Add category" }).click();
  await saved(page);
  await page.goto("/settings");
  await expect(page.getByTestId("synthetic-context-status")).toContainText("not an unchanged approved synthetic context");

  await createProfile(page, { alias: "Test person", country: "US", currency: "USD", month: "2026-11", accounts: [{ name: "Everyday card" }], housing: null });
  await page.getByTestId("statement-files").setInputFiles(US);
  const card = page.getByTestId("document-card");
  await card.getByLabel("Account", { exact: true }).selectOption({ index: 1 });
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await page.getByTestId("step-classify").click();
  await expect(page.getByTestId("ai-classification")).toHaveCount(0);
  expect(posts).toHaveLength(0);
});
