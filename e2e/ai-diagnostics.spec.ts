import { expect, test, type Page } from "@playwright/test";

/**
 * Settings → AI assistance → AI connection. The first test uses the real
 * server (no AI configured in the test build). The others intercept
 * /api/ai and /api/ai/diagnostics, so no real model is called: they check
 * how each outcome is labelled, never that live AI works.
 */
const CONFIGURED = { provider: "gemini", model: "gemini-3.1-flash-lite", configured: true, credentialsConfigured: true, accessCodeRequired: true, accessCodeConfigured: true, diagnosticsAvailable: true, mode: "demo", privateDataAllowed: false };
const checks = { nonceEchoed: true, everyItemAnsweredOnce: true, categoriesValid: true, correct: 8, total: 8, required: 7, deterministicBaseline: 0 };
const VERIFIED = { kind: "live_verified", liveAi: true, provider: "gemini", model: "gemini-3.1-flash-lite", servedModel: "gemini-3.1-flash-lite", testedAt: "2026-11-30T10:00:00.000Z", latencyMs: 640, usage: { inputTokens: 312, outputTokens: 96, thinkingTokens: null }, checks, failure: null };
const INVALID_KEY = { kind: "failed", liveAi: false, provider: "gemini", model: "gemini-3.1-flash-lite", servedModel: null, testedAt: "2026-11-30T10:05:00.000Z", latencyMs: 210, usage: null, checks: null, failure: { code: "invalid_credentials", message: "The AI provider rejected the API key as invalid or expired.", action: "Create a new key in Google AI Studio and replace GEMINI_API_KEY, then redeploy." } };

async function openSettings(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await page.goto("/settings");
  return page.getByTestId("ai-diagnostics");
}

test("local mode: the connection status says plainly that live AI is not configured or verified", async ({ page }) => {
  const panel = await openSettings(page);
  await expect(panel.getByTestId("ai-diag-provider")).toHaveText("None — local mode");
  await expect(panel.getByTestId("ai-diag-credentials")).toHaveText("Not configured");
  await expect(panel.getByTestId("ai-diag-connectivity")).toHaveText("Not verified — no connection test has been run in this browser");
  await expect(panel.getByTestId("ai-connection-state")).toHaveText("Live AI not verified");
  await expect(panel.getByTestId("ai-test-connection")).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("a verified test shows the genuine-model label, served model, latency, tokens and checks; the access code is sent only as a header", async ({ page }) => {
  let sent: { body: string | null; code: string | undefined } | null = null;
  await page.route("**/api/ai", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(CONFIGURED) }));
  await page.route("**/api/ai/diagnostics", (route) => {
    sent = { body: route.request().postData(), code: route.request().headers()["x-moneybhai-ai-code"] };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: VERIFIED }) });
  });
  const panel = await openSettings(page);
  await expect(panel.getByTestId("ai-test-connection")).toBeDisabled();
  await page.getByLabel("AI access code").fill("owner-code");
  await panel.getByTestId("ai-test-connection").click();
  await expect(panel.getByTestId("ai-connection-state")).toHaveText("Live AI verified");
  await expect(panel.getByTestId("ai-diag-result")).toHaveText("Live AI verified — gemini gemini-3.1-flash-lite");
  await expect(panel.getByTestId("ai-diag-source")).toHaveText("Genuine model reply (live AI), checked by MoneyBhai");
  await expect(panel.getByTestId("ai-diag-latency")).toHaveText("640 ms");
  await expect(panel.getByTestId("ai-diag-tokens")).toHaveText("312 in · 96 out");
  await expect(panel.getByTestId("ai-diag-checks")).toContainText("8/8 synthetic merchants classified correctly");
  await expect(panel.getByTestId("ai-diag-checks")).toContainText("keyword rules recognise 0/8");
  expect(sent).toEqual({ body: "{}", code: "owner-code" });

  // The result is remembered in this browser (diagnostic metadata only).
  await page.reload();
  await expect(page.getByTestId("ai-diagnostics").getByTestId("ai-diag-last-success")).toContainText("gemini-3.1-flash-lite");
});

test("a failed test is labelled as failed with a safe, actionable reason — never as AI and never with a fallback", async ({ page }) => {
  await page.route("**/api/ai", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(CONFIGURED) }));
  await page.route("**/api/ai/diagnostics", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: INVALID_KEY }) }));
  const panel = await openSettings(page);
  await page.getByLabel("AI access code").fill("owner-code");
  await panel.getByTestId("ai-test-connection").click();
  await expect(panel.getByTestId("ai-connection-state")).toHaveText("Last test failed");
  await expect(panel.getByTestId("ai-diag-result")).toHaveText("Not verified — The AI provider rejected the API key as invalid or expired.");
  await expect(panel.getByTestId("ai-diag-source")).toHaveText("No AI result — nothing was substituted (no mock, cache or local rules)");
  await expect(panel.getByTestId("ai-diag-action")).toContainText("Google AI Studio");
  await expect(panel.getByTestId("ai-diag-last-success")).toHaveText("Never");
});

test("an unauthorised test is refused by the server and shown as not run", async ({ page }) => {
  await page.route("**/api/ai", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(CONFIGURED) }));
  await page.route("**/api/ai/diagnostics", (route) => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: { code: "access_code_required", message: "The connection test needs the owner's access code. No model was called." } }) }));
  const panel = await openSettings(page);
  await page.getByLabel("AI access code").fill("wrong");
  await panel.getByTestId("ai-test-connection").click();
  await expect(panel.getByTestId("ai-diag-note")).toHaveText("Test not run: The connection test needs the owner's access code. No model was called.");
  await expect(panel.getByTestId("ai-connection-state")).toHaveText("Live AI not verified");
});
