/**
 * Package B — the private AI gateway, end to end with a fake Gemini endpoint and an in-memory backend:
 * provider eligibility (attestation), consent, Supabase token verification, the worst-case budget
 * reservation and conservative settlement, the single-use grant, and that nothing bypasses it.
 * Personal-data AI stays disabled in the real configuration (no attestation, no Supabase).
 */
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { AiRuntime, aiConfigFromEnv, GeminiProvider } from "@/lib/ai";
import { providerEligibility } from "@/lib/ai/eligibility";
import { PRIVATE_OPERATIONS } from "@/lib/ai/private-operations";
import { issueGrant, verifyGrant } from "@/lib/ai/server/grant";
import { authorizePrivateAiRequest, runPrivateAiRequest, settlementFor, type PrivateBackend, type PrivateGateDeps } from "@/lib/ai/server/private-gate";
import type { FetchLike } from "@/lib/ai/providers";
import { verifyAccessToken } from "@/lib/auth/jwt";
import { actualMicroUsd, memoryLedger, tokensToMicroUsd, worstCaseMicroUsd } from "@/lib/budget";
import { checkConsent, consentDisclosure, CONSENT_POLICY_VERSION, type ConsentRecord } from "@/lib/consent";

const PROJECT = "https://example-project.supabase.co";
const P1 = "11111111-1111-4111-8111-111111111111";
const ATTESTATION = { provider: "gemini", projectId: "moneybhai-synthetic-test", serviceTier: "paid", termsUrl: "https://ai.google.dev/gemini-api/terms", termsVersion: "2026-11-01", trainingUse: "none", retention: "Prompts and responses retained for a limited period for abuse monitoring, as stated in the terms.", useCasePermitted: true, reviewedBy: "owner", reviewedAt: "2026-11-30" };
const ENV = { MONEYBHAI_AI_PROVIDER: "gemini", GEMINI_API_KEY: "test-key", MONEYBHAI_AI_MODE: "private", MONEYBHAI_AI_PRIVATE_DATA_ALLOWED: "true", MONEYBHAI_AI_PROVIDER_ATTESTATION: JSON.stringify(ATTESTATION), MONEYBHAI_AI_PRICE_INPUT_PER_MTOK: "0.25", MONEYBHAI_AI_PRICE_OUTPUT_PER_MTOK: "1.5" };
const PRICES = { inputPerMTok: 0.25, outputPerMTok: 1.5 };
const NOW = new Date("2026-12-01T10:00:00Z");
let keys: ReturnType<typeof createLocalJWKSet>;
let sign: (claims: Record<string, unknown>, opts?: { issuer?: string; exp?: number }) => Promise<string>;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" } as JWK] });
  sign = (claims, o = {}) => new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid: "k1" }).setIssuer(o.issuer ?? `${PROJECT}/auth/v1`).setAudience("authenticated").setIssuedAt(Math.floor(NOW.getTime() / 1000) - 60).setExpirationTime(o.exp ?? Math.floor(NOW.getTime() / 1000) + 3600).sign(privateKey);
});

const consent = (over: Partial<ConsentRecord> = {}): ConsentRecord => ({ id: "c1", profileId: P1, grantedBy: "u1", provider: "gemini", operations: ["classify_transactions", "identify_statement_schema"], dataCategories: ["sanitised_descriptions", "amounts_dates_currencies", "category_definitions", "written_rules", "approved_history", "statement_structure"], policyVersion: CONSENT_POLICY_VERSION, grantedAt: NOW.toISOString(), revokedAt: null, ...over });

/** A sanitised personal classification request (people already pseudonymised in the browser). */
const classifyInput = (description = "ZELLE TO [person-1]") => ({
  profile: { baseCurrency: "AUD", categories: [{ id: "food", name: "Food", definition: "Restaurants and cafés.", parentId: null }, { id: "miscellaneous", name: "Miscellaneous", definition: "Anything else.", parentId: null }], incomeSources: [], rules: ["Payments to [person-1] are gifts"] },
  history: [],
  account: { kind: "bank", currency: "AUD" },
  transactions: [{ txnId: "t_a2d31c3b02cfe7bb", date: "2026-11-02", description, amountMinor: -2500, currency: "AUD" }],
});
const reply = { classifications: [{ id: "t1", merchantType: "person", merchantScope: "single_purpose", transactionType: "unresolved", categoryId: "", subcategoryId: "", incomeSourceId: "", status: "needs_information", uncertainty: "high", purposeEvidence: "none", purposeText: "", rationale: "Payment to a person.", evidenceKind: "none", evidenceRef: -1, question: "What was this for?", options: [] }] };

function fakeGemini(behaviour: (n: number) => { status: number; body: unknown } | "timeout") {
  const sent: string[] = [];
  const fetch: FetchLike = async (_u, init) => {
    sent.push(init.body);
    const b = behaviour(sent.length);
    if (b === "timeout") { const e = new Error("aborted"); e.name = "AbortError"; throw e; }
    return { status: b.status, text: async () => JSON.stringify(b.body) };
  };
  return { sent, provider: new GeminiProvider({ apiKey: "test-key", model: "gemini-3.1-flash-lite", timeoutMs: 1000, maxRetries: 0, fetch }) };
}
const ok = (json: unknown, usage: Record<string, number> | null = { promptTokenCount: 1200, candidatesTokenCount: 300, thoughtsTokenCount: 100 }) => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] } }], ...(usage ? { usageMetadata: usage } : {}), modelVersion: "gemini-3.1-flash-lite", responseId: "r" } });

function setup(over: Partial<PrivateGateDeps> = {}, backendOver: Partial<PrivateBackend> = {}, members: Record<string, string[]> = { [P1]: ["u1", "u2", "u3"] }, limit?: number) {
  let n = 0;
  const ledger = memoryLedger({ members, limitMicroUsd: limit });
  const logs: unknown[] = [];
  const backend: PrivateBackend = {
    verifyToken: (t) => verifyAccessToken(t, { projectUrl: PROJECT, keys, now: NOW }),
    membership: async (p, u) => (p === P1 ? (u === "u3" ? "viewer" : members[P1]?.includes(u) ? "owner" : null) : null),
    consents: async () => [consent()],
    ledger,
    log: async (e) => void logs.push(e),
    ...backendOver,
  };
  const deps: PrivateGateDeps = { env: ENV, backend, prices: PRICES, newRequestId: () => `r${++n}`, now: () => NOW, ...over };
  return { deps, ledger, logs };
}
const runtimeWith = (provider: GeminiProvider) => new AiRuntime({ config: aiConfigFromEnv(ENV), provider, approvedDatasets: new Set(), grantVerifier: verifyGrant, cacheSize: 0 });
const request = async (over: Record<string, unknown> = {}) => ({ token: await sign({ sub: "u1", role: "authenticated" }), profileId: P1, operation: "classify_transactions", input: classifyInput(), ...over });

describe("provider eligibility needs a complete, recent attestation — never a flag alone", () => {
  it("eligible only with private mode, allowance, a complete attestation for an eligible tier, recent review and prices", () => {
    expect(providerEligibility(ENV, NOW)).toMatchObject({ eligible: true, provider: "gemini" });
    const att = (o: Record<string, unknown>) => ({ ...ENV, MONEYBHAI_AI_PROVIDER_ATTESTATION: JSON.stringify({ ...ATTESTATION, ...o }) });
    expect(providerEligibility({ ...ENV, MONEYBHAI_AI_PROVIDER_ATTESTATION: "" }, NOW).eligible).toBe(false);
    expect(providerEligibility(att({ serviceTier: "free" }), NOW)).toMatchObject({ eligible: false, reason: expect.stringMatching(/free tier/) });
    expect(providerEligibility(att({ trainingUse: "product-improvement" }), NOW).eligible).toBe(false);
    expect(providerEligibility(att({ termsUrl: "https://example.com/terms" }), NOW).eligible).toBe(false);
    expect(providerEligibility(att({ reviewedAt: "2025-01-01" }), NOW)).toMatchObject({ eligible: false, reason: expect.stringMatching(/older than a year/) });
    expect(providerEligibility(att({ retention: "Zero retention of prompts and responses." }), NOW)).toMatchObject({ eligible: false, reason: expect.stringMatching(/zero retention/) });
    expect(providerEligibility({ ...ENV, MONEYBHAI_AI_PRICE_OUTPUT_PER_MTOK: "" }, NOW).eligible).toBe(false);
    expect(providerEligibility({ ...ENV, MONEYBHAI_AI_MODE: "demo" }, NOW).eligible).toBe(false);
  });
  it("the current production configuration (demo mode, no attestation) is not eligible", () => {
    expect(providerEligibility({ MONEYBHAI_AI_PROVIDER: "gemini", MONEYBHAI_AI_MODE: "demo", MONEYBHAI_AI_PRIVATE_DATA_ALLOWED: "false" }).eligible).toBe(false);
  });
});

describe("consent", () => {
  it("covers exactly the operation, provider, data and policy version; revocation applies immediately", () => {
    const q = { profileId: P1, provider: "gemini", operation: "classify_transactions" };
    expect(checkConsent([consent()], q)).toEqual({ allowed: true, consentId: "c1" });
    expect(checkConsent([], q)).toMatchObject({ reason: "no_consent" });
    expect(checkConsent([consent({ revokedAt: NOW.toISOString() })], q)).toMatchObject({ reason: "revoked" });
    expect(checkConsent([consent({ provider: "other" })], q)).toMatchObject({ reason: "other_provider" });
    expect(checkConsent([consent({ policyVersion: 0 })], q)).toMatchObject({ reason: "outdated_policy" });
    expect(checkConsent([consent({ operations: ["identify_statement_schema"] })], q)).toMatchObject({ reason: "operation_not_covered" });
    expect(checkConsent([consent({ dataCategories: ["sanitised_descriptions"] })], q)).toMatchObject({ reason: "data_not_covered" });
    expect(consentDisclosure("gemini", ["classify_transactions"]).neverSent.join(" ")).toMatch(/Original statement files/);
  });
});

describe("Supabase access tokens", () => {
  it("accepts a valid token and refuses expired, foreign, anonymous or tampered ones", async () => {
    const o = { projectUrl: PROJECT, keys, now: NOW };
    expect(await verifyAccessToken(await sign({ sub: "u1", role: "authenticated" }), o)).toMatchObject({ ok: true, user: { userId: "u1" } });
    expect(await verifyAccessToken(null, o)).toMatchObject({ reason: "missing_token" });
    expect(await verifyAccessToken(await sign({ sub: "u1", role: "authenticated" }, { exp: Math.floor(NOW.getTime() / 1000) - 60 }), o)).toMatchObject({ reason: "expired" });
    expect(await verifyAccessToken(await sign({ sub: "u1", role: "authenticated" }, { issuer: "https://other.supabase.co/auth/v1" }), o)).toMatchObject({ reason: "wrong_audience_or_issuer" });
    expect(await verifyAccessToken(await sign({ sub: "u1", role: "anon" }), o)).toMatchObject({ reason: "not_a_user" });
    const t = await sign({ sub: "u1", role: "authenticated" });
    expect(await verifyAccessToken(`${t.slice(0, -4)}AAAA`, o)).toMatchObject({ ok: false });
  });
});

describe("budget maths (integer micro-USD, rounded up; thinking tokens billed as output)", () => {
  it("worst case and actual cost", () => {
    expect(tokensToMicroUsd(1, 0.25)).toBe(1);
    expect(worstCaseMicroUsd({ promptChars: 9000, maxOutputTokens: 6144 }, PRICES)).toBe(750 + 9216);
    expect(actualMicroUsd({ inputTokens: 2000, outputTokens: 1500, thinkingTokens: 100 }, PRICES)).toBe(500 + 2400);
  });
  it("settlement: actual usage where reported; the full worst case where a call may have been billed without usage; release only with no call", () => {
    const okCall = { result: { ok: true as const, json: {}, model: "m", usage: { inputTokens: 1000, outputTokens: 200, thinkingTokens: 50 } } };
    const noUsage = { result: { ok: true as const, json: {}, model: "m", usage: { inputTokens: null, outputTokens: null } } };
    const timeout = { result: { ok: false as const, code: "timeout" as const, message: "t", retryable: true } };
    expect(settlementFor([], 9000, PRICES)).toMatchObject({ release: true, actualMicroUsd: 0 });
    expect(settlementFor([okCall], 9000, PRICES)).toMatchObject({ release: false, actualMicroUsd: 250 + 375 });
    expect(settlementFor([noUsage], 9000, PRICES)).toMatchObject({ release: false, actualMicroUsd: 9000 });
    expect(settlementFor([timeout], 9000, PRICES)).toMatchObject({ release: false, actualMicroUsd: 9000 });
    expect(settlementFor([okCall, timeout], 9000, PRICES).actualMicroUsd).toBe(625 + 9000);
  });
});

describe("the gateway: the only path for personal data", () => {
  it("a sanitised request from a consenting member runs live; the worst case is reserved first and settled to the actual cost", async () => {
    const { deps, ledger, logs } = setup();
    const g = fakeGemini(() => ok(reply));
    const out = await runPrivateAiRequest({ ...deps, runtime: runtimeWith(g.provider) }, await request());
    expect(out).toMatchObject({ status: "live", liveAi: true });
    expect(g.sent).toHaveLength(1);
    expect(g.sent[0]).toContain("[person-1]");
    expect(ledger.used(P1, 2026)).toBe(actualMicroUsd({ inputTokens: 1200, outputTokens: 300, thinkingTokens: 100 }, PRICES));
    expect(JSON.stringify(logs)).not.toMatch(/ZELLE|person-1|2500/);
    expect(logs[0]).toMatchObject({ outcome: "live", items: 1, inputTokens: 1200, outputTokens: 400 });
  });

  it("refuses, in order and before reserving or calling anything: planned operations, bad input, ineligible provider, no accounts, no/invalid token, non-member, viewer, no consent, unsanitised payload, exhausted budget", async () => {
    const cases: [Partial<PrivateGateDeps>, Partial<PrivateBackend>, Record<string, unknown>, string, number?][] = [
      [{}, {}, { operation: "copilot_answer" }, "operation_not_enabled"],
      [{}, {}, { operation: "interpret_rule" }, "operation_not_enabled"],
      [{}, {}, { input: { ...classifyInput(), fixtureSha256: "x" } }, "bad_request"],
      [{ env: { ...ENV, MONEYBHAI_AI_PROVIDER_ATTESTATION: "" } }, {}, {}, "provider_not_eligible"],
      [{ backend: null }, {}, {}, "private_ai_not_configured"],
      [{}, {}, { token: null }, "unauthenticated"],
      [{}, {}, { token: await sign({ sub: "u9", role: "authenticated" }) }, "not_a_member"],
      [{}, {}, { token: await sign({ sub: "u3", role: "authenticated" }) }, "viewer_only"],
      [{}, { consents: async () => [consent({ revokedAt: NOW.toISOString() })] }, {}, "no_consent"],
      [{}, {}, { input: classifyInput("ZELLE TO PRIYA SHARMA") }, "unsanitised_payload"],
      [{}, {}, { input: { ...classifyInput(), profile: { ...classifyInput().profile, rules: ["Card 4111 1111 1111 1111 is mine"] } } }, "unsanitised_payload"],
      [{}, {}, {}, "budget_exhausted", 5000],
    ];
    for (const [over, bOver, req, code, limit] of cases) {
      const { deps, ledger } = setup(over, bOver, undefined, limit);
      const g = fakeGemini(() => ok(reply));
      const out = await runPrivateAiRequest({ ...deps, runtime: runtimeWith(g.provider) }, await request(req));
      expect(out, code).toMatchObject({ status: "error", gate: code });
      expect(g.sent, code).toHaveLength(0);
      expect(ledger.used(P1, 2026), code).toBe(0);
    }
  });

  it("a timeout or a reply without usage is charged its full worst case — never released", async () => {
    for (const behaviour of ["timeout" as const, ok(reply, null)]) {
      const { deps, ledger } = setup();
      const decision = await authorizePrivateAiRequest(deps, await request());
      const { deps: d2, ledger: l2 } = setup();
      const g = fakeGemini(() => behaviour);
      await runPrivateAiRequest({ ...d2, runtime: runtimeWith(g.provider) }, await request());
      expect(g.sent).toHaveLength(1);
      expect(decision.allowed && l2.used(P1, 2026)).toBe(decision.allowed && decision.perCallWorstMicroUsd);
      void ledger;
    }
  });

  it("a rejected reply and its single repair are both charged; no transport retries", async () => {
    const { deps, ledger } = setup();
    const g = fakeGemini((n) => (n === 1 ? ok({ classifications: "nope" }) : ok(reply)));
    const out = await runPrivateAiRequest({ ...deps, runtime: runtimeWith(g.provider) }, await request());
    expect(out.status).toBe("live");
    expect(g.sent).toHaveLength(2);
    expect(ledger.used(P1, 2026)).toBe(2 * actualMicroUsd({ inputTokens: 1200, outputTokens: 300, thinkingTokens: 100 }, PRICES));
  });

  it("when no provider call happens (manual provider), the reservation is released", async () => {
    const { deps, ledger } = setup();
    const rt = new AiRuntime({ config: aiConfigFromEnv({ ...ENV, MONEYBHAI_AI_PROVIDER: "manual" }), provider: new (await import("@/lib/ai")).ManualProvider(), approvedDatasets: new Set(), grantVerifier: verifyGrant });
    const out = await runPrivateAiRequest({ ...deps, runtime: rt }, await request());
    expect(out.error?.code).toBe("ai_disabled");
    expect(ledger.used(P1, 2026)).toBe(0);
  });

  it("an interrupted settlement leaves the full reservation counting (never silently freed)", async () => {
    const { deps, ledger } = setup();
    const broken = { ...ledger, settle: async () => { throw new Error("network"); }, release: async () => { throw new Error("network"); } };
    const g = fakeGemini(() => ok(reply));
    const out = await runPrivateAiRequest({ ...deps, backend: { ...deps.backend!, ledger: broken }, runtime: runtimeWith(g.provider) }, await request());
    expect(out.status).toBe("live");
    const reserved = (await authorizePrivateAiRequest(setup().deps, await request())) as { reservedMicroUsd: number };
    expect(ledger.used(P1, 2026)).toBe(reserved.reservedMicroUsd);
  });

  it("the budget year is fixed at reservation: a request reserved on 31 December counts in that year, even if settled in January", async () => {
    const { deps, ledger } = setup({ now: () => new Date("2026-12-31T23:59:59Z") });
    const d = await authorizePrivateAiRequest(deps, await request());
    expect(d.allowed).toBe(true);
    if (!d.allowed) return;
    await ledger.settle(d.requestId, 1000);
    expect([ledger.used(P1, 2026), ledger.used(P1, 2027)]).toEqual([1000, 0]);
  });

  it("concurrent requests cannot exceed the limit (open reservations count); a duplicate request id cannot reserve twice", async () => {
    const one = (await authorizePrivateAiRequest(setup().deps, await request())) as { reservedMicroUsd: number };
    const { deps, ledger } = setup({}, {}, undefined, one.reservedMicroUsd * 2 + 1);
    const results = await Promise.all([1, 2, 3].map(async () => authorizePrivateAiRequest(deps, await request())));
    expect(results.filter((r) => r.allowed)).toHaveLength(2);
    expect(results.filter((r) => !r.allowed && r.code === "budget_exhausted")).toHaveLength(1);
    expect(ledger.used(P1, 2026)).toBe(one.reservedMicroUsd * 2);
    const dup = await ledger.reserve({ profileId: P1, userId: "u1", requestId: "r1", operation: "classify_transactions", amountMicroUsd: 1, year: 2026 });
    expect(dup).toMatchObject({ ok: false, reason: "duplicate_request" });
  });

  it("grants are single-use and bound to operation and profile; forged grants and synthetic runtimes never accept personal data", async () => {
    const g1 = issueGrant("classify_transactions", P1);
    expect(verifyGrant(g1, "classify_transactions", "other")).toBe(false);
    expect(verifyGrant(g1, "identify_statement_schema", P1)).toBe(false);
    expect(verifyGrant(g1, "classify_transactions", P1)).toBe(true);
    expect(verifyGrant(g1, "classify_transactions", P1)).toBe(false);
    expect(verifyGrant({}, "classify_transactions", P1)).toBe(false);
    const g = fakeGemini(() => ok(reply));
    const direct = await runtimeWith(g.provider).run({ operation: "classify_transactions", profileId: P1, origin: { kind: "private", grant: { looks: "legit" } }, input: classifyInput() });
    expect(direct.error?.code).toBe("policy_denied");
    const synthetic = new AiRuntime({ config: aiConfigFromEnv(ENV), provider: g.provider, approvedDatasets: new Set() });
    const viaSynthetic = await synthetic.run({ operation: "classify_transactions", profileId: P1, origin: { kind: "private", grant: issueGrant("classify_transactions", P1) }, input: classifyInput() });
    expect(viaSynthetic.error?.code).toBe("policy_denied");
    expect(g.sent).toHaveLength(0);
  });

  it("personal results are never cached: an identical second request makes a fresh, budgeted call", async () => {
    const { deps, ledger } = setup();
    const g = fakeGemini(() => ok(reply));
    const rt = runtimeWith(g.provider);
    await runPrivateAiRequest({ ...deps, runtime: rt }, await request());
    const second = await runPrivateAiRequest({ ...deps, runtime: rt }, await request());
    expect(second.status).toBe("live");
    expect(g.sent).toHaveLength(2);
    expect(ledger.used(P1, 2026)).toBe(2 * actualMicroUsd({ inputTokens: 1200, outputTokens: 300, thinkingTokens: 100 }, PRICES));
  });

  it("every registered private operation names its consent data and limits; planned Package C/D operations are refused until implemented", () => {
    for (const op of Object.values(PRIVATE_OPERATIONS)) {
      expect(op.dataCategories.length, op.operation).toBeGreaterThan(0);
      expect(op.maxProviderCalls, op.operation).toBeLessThanOrEqual(2);
    }
    expect(Object.values(PRIVATE_OPERATIONS).filter((o) => o.status === "implemented").map((o) => o.operation).sort()).toEqual(["classify_transactions", "identify_statement_schema"]);
  });
});
