import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { answerQuestions, approve, classify, confirmSources, saved } from "./helpers";

/**
 * AI workflow gating and grounded insights in the real UI. /api/ai is intercepted
 * (a provider is reported as configured; replies are scripted) — no real model is called.
 */
const STATUS = { provider: "gemini", model: "gemini-3.5-flash-lite", configured: true, live: true, mode: "demo", privateDataAllowed: false, accessCodeRequired: true };
type Post = { operation: string; datasetId: string; demoContext?: { expectedHash: string; entries: unknown[]; filter: unknown } };

async function mockAi(page: Page, onPost: (body: Post) => unknown) {
  const posts: Post[] = [];
  await page.route("**/api/ai", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS) });
    const body = route.request().postDataJSON() as Post;
    posts.push(body);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(onPost(body)) });
  });
  return posts;
}

const grounded = (body: Post, insights: unknown[], hash = body.demoContext?.expectedHash) => ({
  operation: "insights", status: "live", liveAi: true, provider: "gemini", model: "gemini-3.5-flash-lite",
  data: { insights, contextHash: hash }, fallback: null, error: null, provisional: true, notes: [],
});

async function demoToTransactions(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await page.getByRole("button", { name: "Use the demo's synthetic statements" }).click();
  const cards = page.getByTestId("document-card");
  const csv = cards.filter({ hasText: "kestrel-everyday-2026-07.csv" });
  await csv.getByLabel("Account").selectOption("kestrel-everyday");
  await csv.getByRole("checkbox", { name: /only has posting dates/ }).check();
  await csv.getByRole("button", { name: "Import these transactions" }).click();
  const txt = cards.filter({ hasText: "wren-wallet-2026-07.txt" });
  await txt.getByLabel("Account").selectOption("wren-wallet");
  await txt.getByLabel("Document date format").selectOption("DD/MM/YYYY");
  await txt.getByLabel("Unsigned amounts are").selectOption("money_out");
  await txt.getByRole("button", { name: "Read transaction lines" }).click();
  await txt.getByRole("button", { name: "Import these transactions" }).click();
  await expect(txt.getByText(/3 transactions imported/)).toBeVisible();
  await saved(page);
}

async function classifyAndApprove(page: Page, sourcesConfirmed = false) {
  if (!sourcesConfirmed) await confirmSources(page);
  await answerQuestions(page);
  await classify(page, "SAT MARKET STALL", { type: "income", income: "market-stall" });
  await classify(page, "GLAZEWORKS", { type: "personal_expense", category: "hobbies" });
  await classify(page, "TIMBERYARD", { type: "personal_expense", category: "hobbies" });
  await classify(page, "FERRY TOPUP", { type: "personal_expense", category: "transport" });
  await classify(page, "Top up from bank", { type: "internal_transfer" });
  await classify(page, "TRANSFER TO WREN WALLET", { type: "internal_transfer" });
  await classify(page, "Yarn & Thread", { type: "personal_expense", category: "shopping" });
  await classify(page, "CORNER CHEMIST", { type: "personal_expense", category: "miscellaneous" });
  await classify(page, "Sunday Bakehouse", { type: "personal_expense", category: "food" });
  await approve(page, "July 2026");
}

test("AI classification is offered at the right step and explained when the month is approved", async ({ page }) => {
  test.setTimeout(120_000);
  await mockAi(page, (b) => ({ operation: b.operation, status: "live", liveAi: true, provider: "gemini", model: "gemini-3.5-flash-lite", data: { by: "runtime-ai", suggestions: [] }, fallback: null, error: null, provisional: true, notes: [] }));
  await demoToTransactions(page);
  // Before sources are confirmed: no button, the missing prerequisite instead.
  await page.getByTestId("step-classify").click();
  await expect(page.getByRole("button", { name: "Ask AI to suggest classifications" })).toHaveCount(0);
  await expect(page.getByTestId("ai-guidance")).toContainText("available once your sources are confirmed. Finish the Sources step first");
  // Sources confirmed, questions open: offered and usable.
  await confirmSources(page);
  await page.getByTestId("step-classify").click();
  await page.getByRole("button", { name: "Ask AI to suggest classifications" }).click();
  await expect(page.getByText(/^Live AI — Gemini: suggested 0 classification/)).toBeVisible();
  await expect(page.getByText(/not available at this step/)).toHaveCount(0);
  await classifyAndApprove(page, true);
  // Approved: explained, never a generic failure.
  await page.getByTestId("step-classify").click();
  await expect(page.getByRole("button", { name: "Ask AI to suggest classifications" })).toHaveCount(0);
  await expect(page.getByTestId("ai-guidance")).toContainText("not offered for an approved month");
});

test("AI insights use the approved dashboard figures, hide when the view changes and stay out of the PDF then", async ({ page }) => {
  test.setTimeout(120_000);
  const posts = await mockAi(page, (b) =>
    grounded(b, [
      // Realistic Gemini formatting: Title Case type, an id in braces, a label as an id, Markdown emphasis.
      { type: "Top Category", title: "**Hobbies** lead your spending", metricIds: ["{{category:hobbies}}", "total personal expenditure"], observation: "Hobbies take the largest part of what you spend.", action: "Set a monthly limit for hobby supplies." },
      { type: "spending_concern", title: "Invented figure", metricIds: ["expenditure"], observation: "You spent 999.99 on coffee.", action: "" },
    ]),
  );
  await demoToTransactions(page);
  await classifyAndApprove(page);
  await page.goto("/");
  const expenses = (await page.getByTestId("kpi-expenses").textContent())!;
  await page.getByRole("button", { name: "Ask AI for more insights" }).click();
  const items = page.getByTestId("ai-insight");
  await expect(items).toHaveCount(1); // the invented figure is rejected
  const hobbies = (await page.getByTestId("category-matrix").getByRole("row", { name: /Hobbies/ }).getByRole("cell").last().textContent())!;
  await expect(items.first()).toContainText("Hobbies lead your spending: Hobbies take the largest part of what you spend.");
  await expect(items.first().getByTestId("ai-insight-figures")).toHaveText(`Figures (verified by MoneyBhai): Hobbies expenditure: ${hobbies} · Total personal expenditure: ${expenses}`);
  await expect(items.first()).toContainText("Suggested action: Set a monthly limit for hobby supplies.");
  await expect(page.getByTestId("ai-insights-note")).toContainText("Grounded in this view's approved figures");
  await expect(page.getByTestId("ai-insights-note")).toContainText("1 of 2 AI insight(s) were not shown: 1 wrote a number itself");
  // The request carried only dataset references, and the context hash.
  expect(posts.at(-1)!.demoContext!.expectedHash).toMatch(/^[0-9a-f]{16}$/);
  expect(JSON.stringify(posts.at(-1))).not.toMatch(/\d+\.\d{2}|GLAZEWORKS|Yarn/);

  // PDF while current: includes the AI insight with its source label.
  const [pdf1] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-pdf").click()]);
  const text1 = readFileSync(await pdf1.path()).toString("latin1");
  expect(text1).toContain("Hobbies take the largest part of what you spend.");
  expect(text1).toContain("(Live AI - Gemini)");

  // A different filter is a different context: the insight is hidden and not exported.
  await page.getByLabel("Category filter").selectOption("hobbies");
  await expect(page.getByTestId("ai-insight")).toHaveCount(0);
  await expect(page.getByTestId("ai-insights-note")).toHaveCount(0);
  const [pdf2] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-pdf").click()]);
  expect(readFileSync(await pdf2.path()).toString("latin1")).not.toContain("Hobbies take the largest part");
});

test("a reply for another financial context is refused", async ({ page }) => {
  test.setTimeout(120_000);
  await mockAi(page, (b) => grounded(b, [{ type: "general_observation", title: "Totals", metricIds: ["expenditure"], observation: "Spending was steady.", action: "" }], "0123456789abcdef"));
  await demoToTransactions(page);
  await classifyAndApprove(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Ask AI for more insights" }).click();
  await expect(page.getByTestId("ai-insights-note")).toContainText("AI unavailable — the AI's figures did not match your approved figures");
  await expect(page.getByTestId("ai-insight")).toHaveCount(0);
});

test("when every AI insight fails the checks, the calculated insights remain and the reason is explained", async ({ page }) => {
  test.setTimeout(120_000);
  await mockAi(page, (b) => grounded(b, [{ type: "spending_concern", title: "Spending", metricIds: ["expenditure"], observation: "You spent 338.60 this month.", action: "" }, { type: "top_category", title: "Food first", metricIds: ["category:food"], observation: "Food is your largest category.", action: "" }]));
  await demoToTransactions(page);
  await classifyAndApprove(page);
  await page.goto("/");
  await expect(page.getByText("Calculated", { exact: true }).first()).toBeVisible();
  const calculated = await page.getByText("Calculated", { exact: true }).count();
  expect(calculated).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Ask AI for more insights" }).click();
  await expect(page.getByTestId("ai-insights-note")).toHaveText("Live AI — Gemini responded, but none of its 2 insight(s) passed MoneyBhai's checks (1 wrote a number itself; 1 called a category the largest when it is not). No AI insight is shown; the calculated insights above use your approved figures.");
  await expect(page.getByTestId("ai-insight")).toHaveCount(0);
  expect(await page.getByText("Calculated", { exact: true }).count()).toBe(calculated);
});
