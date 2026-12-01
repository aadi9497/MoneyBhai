/**
 * Package B — POST /api/ai: personal data has exactly one path (the private gateway), and it stays disabled in
 * the current configuration. The old client-side consent body no longer exists.
 */
import { afterEach, describe, expect, it } from "vitest";
import { POST } from "@/app/api/ai/route";
import { GET as AUTHZ } from "@/app/api/ai/authorization/route";
import { GET as CLOUD } from "@/app/api/cloud/config/route";

const post = (body: unknown, headers: Record<string, string> = {}) => POST(new Request("http://localhost/api/ai", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; });

describe("the AI endpoint's personal-data path", () => {
  it("rejects the former client-consent body (no client-side flag can authorise personal data)", async () => {
    const res = await post({ operation: "interpret_rule", profileId: "p1", consent: true, input: { text: "x" } });
    expect(res.status).toBe(400);
  });

  it("refuses private requests while personal-data AI is not activated (no attestation), before anything else", async () => {
    const res = await post({ private: { operation: "classify_transactions", profileId: "11111111-1111-4111-8111-111111111111", input: {} } }, { authorization: "Bearer x" });
    const body = await res.json();
    expect(body).toMatchObject({ status: "error", liveAi: false, gate: expect.stringMatching(/bad_request|provider_not_eligible/) });
  });

  it("with a complete attestation but no accounts configured, still refuses (private_ai_not_configured)", async () => {
    Object.assign(process.env, { MONEYBHAI_AI_PROVIDER: "gemini", MONEYBHAI_AI_MODE: "private", MONEYBHAI_AI_PRIVATE_DATA_ALLOWED: "true", MONEYBHAI_AI_PRICE_INPUT_PER_MTOK: "0.25", MONEYBHAI_AI_PRICE_OUTPUT_PER_MTOK: "1.5", MONEYBHAI_AI_PROVIDER_ATTESTATION: JSON.stringify({ provider: "gemini", projectId: "proj-x", serviceTier: "paid", termsUrl: "https://ai.google.dev/gemini-api/terms", termsVersion: "2026-11-01", trainingUse: "none", retention: "Retained for a limited period for abuse monitoring, as stated.", useCasePermitted: true, reviewedBy: "owner", reviewedAt: new Date().toISOString().slice(0, 10) }) });
    const input = { profile: { baseCurrency: "AUD", categories: [{ id: "food", name: "Food", definition: "", parentId: null }], incomeSources: [], rules: [] }, history: [], account: { kind: "bank", currency: "AUD" }, transactions: [{ txnId: "t_1", date: "2026-11-02", description: "CAFE", amountMinor: -500, currency: "AUD" }] };
    const body = await (await post({ private: { operation: "classify_transactions", profileId: "11111111-1111-4111-8111-111111111111", input } })).json();
    expect(body).toMatchObject({ gate: "private_ai_not_configured", error: { code: "private_ai_disabled" } });
  });

  it("cross-origin private requests are refused", async () => {
    const res = await post({ private: { operation: "classify_transactions", profileId: "11111111-1111-4111-8111-111111111111", input: {} } }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("authorisation status separates provider connectivity from profile authorisation and reports nothing personal", async () => {
    const res = await AUTHZ(new Request("http://localhost/api/ai/authorization?profile=11111111-1111-4111-8111-111111111111"));
    expect(await res.json()).toMatchObject({ personalAiEnabled: false, providerEligible: false, accountsConfigured: false, signedIn: false });
    expect(await (await CLOUD()).json()).toEqual({ configured: false });
  });
});
