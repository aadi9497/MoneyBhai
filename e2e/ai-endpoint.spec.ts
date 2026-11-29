import { expect, test } from "@playwright/test";

/**
 * The optional runtime AI endpoint with NO provider configured (the default
 * build): status says local mode, operations are refused without a provider
 * call, private data is never accepted, and malformed requests fail cleanly.
 */
test("the AI endpoint reports local mode and never accepts private data", async ({ request }) => {
  const status = await request.get("/api/ai");
  expect(status.ok()).toBe(true);
  const s = await status.json();
  expect(s).toMatchObject({ provider: "none", configured: false, privateDataAllowed: false, accessCodeRequired: true });
  expect(JSON.stringify(s)).not.toMatch(/key|secret|token/i);

  const demo = await request.post("/api/ai", { data: { operation: "classify", origin: { kind: "approved_synthetic", datasetId: "synthetic-maker-2026-07" }, input: {} } });
  const d = await demo.json();
  expect(d.liveAi ?? false).toBe(false);

  const priv = await request.post("/api/ai", { data: { operation: "classify", origin: { kind: "private", consent: true }, input: { rows: ["REAL BANK ROW"] } } });
  const p = await priv.json();
  expect(p.liveAi ?? false).toBe(false);
  expect(JSON.stringify(p)).not.toContain("REAL BANK ROW");

  const bad = await request.post("/api/ai", { data: "not json", headers: { "content-type": "application/json" } });
  expect(bad.status()).toBeGreaterThanOrEqual(400);
  expect(bad.status()).toBeLessThan(500);
});

test("the app works fully when the AI status request fails", async ({ page }) => {
  await page.route("**/api/ai", (route) => route.fulfill({ status: 503, body: "unavailable" }));
  await page.goto("/");
  await expect(page.getByTestId("ai-mode")).toHaveText("Local mode — no external AI provider configured");
  await page.getByRole("button", { name: "Explore Demo" }).click();
  await expect(page).toHaveURL(/\/reconcile$/);
  await expect(page.getByRole("button", { name: /Ask AI/ })).toHaveCount(0);
});
