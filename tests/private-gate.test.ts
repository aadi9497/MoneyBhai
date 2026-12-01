/**
 * Package B — consent model, provider eligibility, Supabase token verification, budget maths and the
 * server gate for personal-data AI (not wired into /api/ai; personal-data AI stays disabled).
 */
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { providerEligibility } from "@/lib/ai/eligibility";
import { authorizePrivateAiRequest, finishPrivateAiRequest, type PrivateGateDeps } from "@/lib/ai/server/private-gate";
import { verifyAccessToken } from "@/lib/auth/jwt";
import { actualMicroUsd, memoryLedger, tokensToMicroUsd, worstCaseMicroUsd } from "@/lib/budget";
import { checkConsent, consentDisclosure, CONSENT_POLICY_VERSION, type ConsentRecord } from "@/lib/consent";

const PROJECT = "https://example-project.supabase.co";
const ENV = { MONEYBHAI_AI_PROVIDER: "gemini", MONEYBHAI_AI_MODE: "private", MONEYBHAI_AI_PRIVATE_DATA_ALLOWED: "true", MONEYBHAI_AI_PROVIDER_DATA_TERMS: "paid-no-training" };
const PRICES = { inputPerMTok: 0.25, outputPerMTok: 1.5 };
const NOW = new Date("2026-12-01T10:00:00Z");
let keys: ReturnType<typeof createLocalJWKSet>;
let sign: (claims: Record<string, unknown>, opts?: { issuer?: string; audience?: string; exp?: number }) => Promise<string>;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" } as JWK;
  keys = createLocalJWKSet({ keys: [jwk] });
  sign = (claims, o = {}) => new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid: "k1" }).setIssuer(o.issuer ?? `${PROJECT}/auth/v1`).setAudience(o.audience ?? "authenticated").setIssuedAt(Math.floor(NOW.getTime() / 1000) - 60).setExpirationTime(o.exp ?? Math.floor(NOW.getTime() / 1000) + 3600).sign(privateKey);
});

const consent = (over: Partial<ConsentRecord> = {}): ConsentRecord => ({ id: "c1", profileId: "p1", grantedBy: "u1", provider: "gemini", operations: ["classify_transactions"], dataCategories: ["sanitised_descriptions", "amounts_dates_currencies", "category_definitions", "written_rules", "approved_history"], policyVersion: CONSENT_POLICY_VERSION, grantedAt: NOW.toISOString(), revokedAt: null, ...over });

describe("provider eligibility", () => {
  it("personal data needs private mode, the owner's allowance and attested no-training terms; the free tier is never eligible", () => {
    expect(providerEligibility(ENV)).toMatchObject({ eligible: true, provider: "gemini" });
    expect(providerEligibility({ ...ENV, MONEYBHAI_AI_MODE: "demo" }).eligible).toBe(false);
    expect(providerEligibility({ ...ENV, MONEYBHAI_AI_PRIVATE_DATA_ALLOWED: "false" }).eligible).toBe(false);
    expect(providerEligibility({ ...ENV, MONEYBHAI_AI_PROVIDER_DATA_TERMS: "free" })).toMatchObject({ eligible: false, reason: expect.stringMatching(/free tier is not eligible/) });
    expect(providerEligibility({ ...ENV, MONEYBHAI_AI_PROVIDER: "manual" }).eligible).toBe(false);
  });
  it("the current production configuration (demo mode, private data not allowed) is not eligible", () => {
    expect(providerEligibility({ MONEYBHAI_AI_PROVIDER: "gemini", MONEYBHAI_AI_MODE: "demo", MONEYBHAI_AI_PRIVATE_DATA_ALLOWED: "false" }).eligible).toBe(false);
  });
});

describe("consent", () => {
  it("covers exactly the operation, provider, data and policy version; revocation applies immediately", () => {
    const q = { profileId: "p1", provider: "gemini", operation: "classify_transactions" };
    expect(checkConsent([consent()], q)).toEqual({ allowed: true, consentId: "c1" });
    expect(checkConsent([], q)).toMatchObject({ reason: "no_consent" });
    expect(checkConsent([consent({ revokedAt: NOW.toISOString() })], q)).toMatchObject({ reason: "revoked" });
    expect(checkConsent([consent({ provider: "other" })], q)).toMatchObject({ reason: "other_provider" });
    expect(checkConsent([consent({ policyVersion: 0 })], q)).toMatchObject({ reason: "outdated_policy" });
    expect(checkConsent([consent()], { ...q, operation: "identify_statement_schema" })).toMatchObject({ reason: "operation_not_covered" });
    expect(checkConsent([consent({ dataCategories: ["sanitised_descriptions"] })], q)).toMatchObject({ reason: "data_not_covered" });
    expect(checkConsent([consent({ profileId: "p2" })], q)).toMatchObject({ reason: "no_consent" });
  });
  it("the disclosure lists what is sent and what is never sent", () => {
    const d = consentDisclosure("gemini", ["classify_transactions"]);
    expect(d.dataCategories.map((c) => c.id)).toContain("sanitised_descriptions");
    expect(d.neverSent.join(" ")).toMatch(/Original statement files/);
  });
});

describe("Supabase access tokens", () => {
  it("accepts a valid token and refuses expired, foreign, anonymous or tampered ones", async () => {
    const o = { projectUrl: PROJECT, keys, now: NOW };
    expect(await verifyAccessToken(await sign({ sub: "u1", role: "authenticated", email: "owner@example.test", aal: "aal1" }), o)).toMatchObject({ ok: true, user: { userId: "u1" } });
    expect(await verifyAccessToken(null, o)).toMatchObject({ reason: "missing_token" });
    expect(await verifyAccessToken(await sign({ sub: "u1", role: "authenticated" }, { exp: Math.floor(NOW.getTime() / 1000) - 60 }), o)).toMatchObject({ reason: "expired" });
    expect(await verifyAccessToken(await sign({ sub: "u1", role: "authenticated" }, { issuer: "https://other.supabase.co/auth/v1" }), o)).toMatchObject({ reason: "wrong_audience_or_issuer" });
    expect(await verifyAccessToken(await sign({ sub: "u1", role: "anon" }), o)).toMatchObject({ reason: "not_a_user" });
    const t = await sign({ sub: "u1", role: "authenticated" });
    expect(await verifyAccessToken(`${t.slice(0, -4)}AAAA`, o)).toMatchObject({ ok: false });
  });
});

describe("budget maths (integer micro-USD, rounded up)", () => {
  it("worst case and actual cost", () => {
    expect(tokensToMicroUsd(1, 0.25)).toBe(1);
    expect(worstCaseMicroUsd({ promptChars: 9000, maxOutputTokens: 6144 }, PRICES)).toBe(750 + 9216);
    expect(actualMicroUsd({ inputTokens: 2000, outputTokens: 1500, thinkingTokens: 100 }, PRICES)).toBe(500 + 2400);
  });
});

describe("server gate for personal-data AI (fails closed, in order)", () => {
  const deps = (over: Partial<PrivateGateDeps> = {}): PrivateGateDeps & { ledger: ReturnType<typeof memoryLedger> } => {
    let n = 0;
    const ledger = memoryLedger({ members: { p1: ["u1", "u2"] } });
    return { env: ENV, verifyToken: (t: string | null) => verifyAccessToken(t, { projectUrl: PROJECT, keys, now: NOW }), membership: async (p: string, u: string) => (p === "p1" ? (u === "u1" ? "owner" : u === "u3" ? "viewer" : u === "u2" ? "member" : null) : null), consents: async () => [consent()], ledger, prices: PRICES, newRequestId: () => `r${++n}`, now: () => NOW, ...over } as never;
  };
  const clean = { transactions: [{ txnId: "t_a2d31c3b02cfe7bb", description: "ZELLE TO [person-1]" }], profile: { rules: ["Payments to [person-1] are rent"] } };
  const request = async (over: Record<string, unknown> = {}) => ({ token: await sign({ sub: "u1", role: "authenticated" }), profileId: "p1", operation: "classify_transactions", payload: clean, promptChars: 9000, maxOutputTokens: 6144, ...over });

  it("allows a sanitised request from a consenting member and reserves the worst case; settlement records the actual cost", async () => {
    const d = deps();
    const r = await authorizePrivateAiRequest(d, await request());
    expect(r).toMatchObject({ allowed: true, requestId: "r1", userId: "u1", reservedMicroUsd: 9966 });
    expect(d.ledger.used("p1", 2026)).toBe(9966);
    await finishPrivateAiRequest(d, "r1", { inputTokens: 2000, outputTokens: 1500 });
    expect(d.ledger.used("p1", 2026)).toBe(500 + 2250);
  });

  it("releases the reservation when nothing billable happened", async () => {
    const d = deps();
    await authorizePrivateAiRequest(d, await request());
    await finishPrivateAiRequest(d, "r1", null);
    expect(d.ledger.used("p1", 2026)).toBe(0);
  });

  it("refuses, in order: ineligible provider, no/invalid token, non-member, viewer, no consent, unsanitised payload, exhausted budget — and reserves nothing", async () => {
    const cases: [Partial<PrivateGateDeps>, Record<string, unknown>, string][] = [
      [{ env: { ...ENV, MONEYBHAI_AI_MODE: "demo" } }, {}, "provider_not_eligible"],
      [{}, { token: null }, "unauthenticated"],
      [{}, { token: await sign({ sub: "u9", role: "authenticated" }) }, "not_a_member"],
      [{}, { token: await sign({ sub: "u3", role: "authenticated" }) }, "viewer_only"],
      [{ consents: async () => [consent({ revokedAt: NOW.toISOString() })] }, {}, "no_consent"],
      [{}, { payload: { transactions: [{ txnId: "t_1", description: "ZELLE TO PRIYA SHARMA" }] } }, "unsanitised_payload"],
      [{}, { payload: { profile: { rules: ["Card 4111 1111 1111 1111 is mine"] } } }, "unsanitised_payload"],
      [{ ledger: memoryLedger({ members: { p1: ["u1"] }, limitMicroUsd: 5000 }) }, {}, "budget_exhausted"],
    ];
    for (const [over, req, code] of cases) {
      const d = deps(over);
      const r = await authorizePrivateAiRequest(d, await request(req));
      expect(r, code).toMatchObject({ allowed: false, code });
      if (!("used" in d.ledger)) continue;
      expect(d.ledger.used("p1", 2026), code).toBe(0);
    }
  });

  it("parallel requests cannot overspend: reservations count until settled", async () => {
    const d = deps({ ledger: memoryLedger({ members: { p1: ["u1"] }, limitMicroUsd: 25_000 }) });
    const results = await Promise.all([1, 2, 3].map(async () => authorizePrivateAiRequest(d, await request())));
    expect(results.filter((r) => r.allowed)).toHaveLength(2);
    expect(results.filter((r) => !r.allowed && r.code === "budget_exhausted")).toHaveLength(1);
  });
});
