import { readFileSync } from "node:fs";
import { expect, test, type Page, type Request } from "@playwright/test";
import { createProfile, saved } from "./helpers";

/**
 * Phase 1B.1 in the app: AI statement-structure analysis on the Upload step.
 * /api/ai is INTERCEPTED here (no real model): these tests check the boundary
 * (only approved synthetic uploads in the synthetic demo; personal profiles and
 * other files never send anything), what is sent (the uploaded file's own
 * structure, never a server dataset id), the labelling (live / failed / AI-proposed
 * / user-confirmed) and that nothing is used before the user confirms it.
 */
const DIR = "fixtures/synthetic/statement-schemas";
const ES = `${DIR}/es-tarjeta-cargo-abono.csv`;
const STATUS = { provider: "gemini", model: "gemini-3.1-flash-lite", configured: true, credentialsConfigured: true, accessCodeRequired: true, accessCodeConfigured: true, diagnosticsAvailable: true, mode: "demo", privateDataAllowed: false };
const ES_PROPOSAL = {
  headerRowIndex: 0, documentKind: "credit_card", language: "Spanish",
  columns: [
    { index: 0, header: "Fecha operación", role: "transaction_date", evidence: "operation date" },
    { index: 1, header: "Fecha valor", role: "posting_date", evidence: "value date" },
    { index: 2, header: "Concepto", role: "description", evidence: "merchant text" },
    { index: 3, header: "Importe (EUR)", role: "amount", evidence: "unsigned amounts, EUR in header" },
    { index: 4, header: "Tipo", role: "direction", evidence: "CARGO / ABONO" },
  ],
  amount: { mode: "amount_with_indicator", positiveMeans: "not_applicable", indicatorValues: { moneyOut: ["CARGO"], moneyIn: ["ABONO"] }, evidence: "Tipo column" },
  date: { format: "uncertain", evidence: "every day is 12 or less" },
  number: { decimalSeparator: ",", thousandsSeparator: ".", evidence: "1.000,00" },
  currency: { source: "header", code: "EUR", evidence: "Importe (EUR)" },
  rows: [{ rowIndex: 0, kind: "header", evidence: "labels" }],
  ambiguities: [{ topic: "date_format", question: "Day/month or month/day?", columnIndex: 0 }],
  confidence: "medium",
};
const outcome = (over: Record<string, unknown>) => ({ operation: "identify_statement_schema", status: "live", liveAi: true, provider: "gemini", model: "gemini-3.1-flash-lite", data: ES_PROPOSAL, fallback: { label: "MoneyBhai's local column detection (no AI)", data: null }, error: null, provisional: true, notes: [], ...over });

/** Intercepts /api/ai; returns the POST bodies the app sent. */
async function interceptAi(page: Page, reply: unknown) {
  const posts: Record<string, unknown>[] = [];
  await page.route("**/api/ai", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS) });
    posts.push(JSON.parse((route.request() as Request).postData() ?? "{}"));
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
  });
  return posts;
}

async function demoWithEuroCard(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await page.goto("/settings");
  await page.getByLabel("Account alias").last().fill("Synthetic EUR card");
  await page.getByLabel("Currency").fill("EUR");
  await page.getByRole("button", { name: "Add account" }).click();
  await saved(page);
  await page.goto("/reconcile");
  await page.getByLabel("Month to reconcile").fill("2026-11");
  await page.getByRole("button", { name: /Start month|Open/ }).click();
}

async function upload(page: Page, name: string, bytes: Buffer, accountLabel: string) {
  await page.getByTestId("statement-files").setInputFiles({ name, mimeType: "text/csv", buffer: bytes });
  const card = page.getByTestId("document-card").filter({ hasText: name });
  await card.getByLabel("Account", { exact: true }).selectOption({ label: accountLabel });
  return card;
}

test("an approved synthetic upload: live AI proposal → verified → confirmed by the user → imported and reconciled", async ({ page }) => {
  const posts = await interceptAi(page, outcome({}));
  await demoWithEuroCard(page);
  const card = await upload(page, "es-tarjeta-cargo-abono.csv", readFileSync(ES), "Synthetic EUR card · EUR");

  await card.getByTestId("schema-analyse").click();
  const proposal = card.getByTestId("schema-proposal");
  await expect(proposal.getByTestId("schema-source")).toHaveText("Live AI schema analysis");
  await expect(proposal).toContainText("AI-proposed — not yet confirmed");
  await expect(proposal.getByTestId("schema-checks")).toContainText("Indicator values covered: CARGO, ABONO");

  // What was sent: the uploaded file's own (sanitised) structure and fingerprint — never a server dataset id.
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ operation: "identify_statement_schema", fixture: { sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } });
  expect(posts[0]).not.toHaveProperty("datasetId");
  expect(JSON.stringify(posts[0].input)).toContain("Fecha operación");
  expect(JSON.stringify(posts[0].input)).toContain("DEVOLUCIÓN LIBRERÍA EL FARO");

  // Nothing is used until every open question is answered.
  const use = proposal.getByTestId("schema-use");
  await expect(use).toBeDisabled();
  await proposal.getByTestId("confirm-date_format").getByLabel("DD/MM/YYYY").check();
  await expect(use).toBeDisabled();
  await proposal.getByTestId("confirm-indicator_values").getByLabel("Yes — that is what they mean").check();
  await expect(use).toBeDisabled();
  await proposal.getByTestId("confirm-date_role").getByLabel("“Fecha operación” (the other is the posting/value date)").check();
  await use.click();

  await expect(card.getByTestId("schema-applied")).toContainText("User-confirmed mapping");
  const rec = card.getByTestId("schema-reconciliation");
  await expect(rec).toContainText("6 row(s) after the header = 6 transaction(s) + 0 non-transaction row(s) + 0 blank + 0 unreadable — every row accounted for");
  await expect(rec).toContainText("every amount equals its source cell: yes");
  await expect(card.getByTestId("tabular-preview")).toContainText("DEVOLUCIÓN LIBRERÍA EL FARO");
  await card.getByRole("button", { name: "Import these transactions" }).click();
  await expect(card.getByText(/^6 transactions imported into Synthetic EUR card/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("a file that is not an approved synthetic fixture stays on the device: no AI button, no request", async ({ page }) => {
  const posts = await interceptAi(page, outcome({}));
  await demoWithEuroCard(page);
  const altered = Buffer.from(readFileSync(ES, "utf8").replace("FARMACIA SAN ROQUE", "MY OWN PHARMACY"));
  const card = await upload(page, "my-statement.csv", altered, "Synthetic EUR card · EUR");
  await expect(card.getByTestId("schema-unavailable")).toContainText("limited to MoneyBhai's approved synthetic test statements");
  await expect(card.getByTestId("schema-analyse")).toHaveCount(0);
  await expect(card).toContainText("MoneyBhai's local analysis (no AI)");
  expect(posts).toHaveLength(0);
});

test("personal profiles never offer AI statement analysis in this phase, even for an approved synthetic file", async ({ page }) => {
  const posts = await interceptAi(page, outcome({}));
  await createProfile(page, { alias: "Test person", country: "ES", currency: "EUR", month: "2026-11", accounts: [{ name: "Everyday card" }], housing: null });
  const card = page.getByTestId("document-card");
  await page.getByTestId("statement-files").setInputFiles(ES);
  await card.getByLabel("Account", { exact: true }).selectOption({ index: 1 });
  await expect(card.getByTestId("schema-unavailable")).toContainText("not available for personal profiles");
  await expect(card.getByTestId("schema-analyse")).toHaveCount(0);
  expect(posts).toHaveLength(0);
});

test("a failed AI call is labelled as failed and changes nothing; the local analysis remains", async ({ page }) => {
  await interceptAi(page, outcome({ status: "fallback", liveAi: false, data: null, error: { code: "invalid_credentials", message: "400 API_KEY_INVALID key=AIzaSy-not-real" } }));
  await demoWithEuroCard(page);
  const card = await upload(page, "es-tarjeta-cargo-abono.csv", readFileSync(ES), "Synthetic EUR card · EUR");
  await card.getByTestId("schema-analyse").click();
  await expect(card.getByTestId("schema-ai-failed")).toContainText("AI unavailable — the AI provider rejected the server's API key as invalid");
  await expect(card.getByTestId("schema-ai-failed")).toContainText("Nothing was changed");
  await expect(card).not.toContainText("AIza");
  await expect(card.getByTestId("schema-proposal")).toHaveCount(0);
  await expect(card).toContainText("MoneyBhai's local analysis (no AI)");
});

test("a proposal the file contradicts is blocked: the statement says EUR but the account is AUD", async ({ page }) => {
  await interceptAi(page, outcome({}));
  await page.goto("/");
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  const card = await upload(page, "es-tarjeta-cargo-abono.csv", readFileSync(ES), "Kestrel Everyday (fictional) · AUD · …4410");
  await card.getByTestId("schema-analyse").click();
  await expect(card.getByTestId("schema-blockers")).toContainText("the statement says EUR, but the chosen account is in AUD");
  await expect(card.getByTestId("schema-use")).toHaveCount(0);
});
