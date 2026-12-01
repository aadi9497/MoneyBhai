/**
 * Phase 1A — AI connectivity: the Gemini adapter's failure classes, the
 * connection test (which only a genuine model reply can pass) and the
 * protected diagnostics endpoint. No real network: Gemini is driven by fake
 * HTTP responses shaped like Google's documented replies. The real call is
 * `npm run ai:connection-test`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONNECTION_TEST_ITEMS,
  GeminiProvider,
  ManualProvider,
  aiConfigFromEnv,
  checkConnectionReply,
  connectionChallenge,
  describeAiResult,
  describeConnectionTest,
  runConnectionTest,
  type AiOutcome,
  type LlmProvider,
  type LlmRequest,
  type LlmResult,
} from "@/lib/ai";
import type { FetchLike } from "@/lib/ai/providers";
import { ATTEMPTS_PER_WINDOW, createDiagnosticsHandler } from "@/lib/ai/server/diagnostics-endpoint";
import { knownMerchantCategory } from "@/lib/finance/classify";

const KEY = "AIzaSy-test-key-not-real-000000000000";
const req: LlmRequest = { system: "s", user: "u", jsonSchema: {}, maxOutputTokens: 64, temperature: 0.1 };
const http = (status: number, body: unknown) => async () => ({ status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
const gemini = (fetch: FetchLike, over: Partial<{ model: string; timeoutMs: number; maxRetries: number }> = {}) =>
  new GeminiProvider({ apiKey: KEY, model: over.model ?? "gemini-3.1-flash-lite", timeoutMs: over.timeoutMs ?? 1000, maxRetries: over.maxRetries ?? 2, backoffMs: 1, fetch });
const googleError = (code: number, status: string, message: string, reason?: string) => ({ error: { code, status, message, ...(reason ? { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "googleapis.com" }] } : {}) } });

/** Simulates a model that really reads the request: it answers from the descriptions and the nonce it was given. */
function modelReply(body: string, options: { wrong?: number; evidence?: boolean } = {}) {
  const sent = JSON.parse(body) as { contents: { parts: { text: string }[] }[] };
  const text = sent.contents[0].parts[0].text;
  const nonce = /Nonce: (\w+)/.exec(text)![1];
  const items = [...text.matchAll(/\{"id":"(\w+)","description":"([^"]+)"\}/g)].map((m) => ({ id: m[1], description: m[2] }));
  const expected = new Map(CONNECTION_TEST_ITEMS.map((i) => [i.description, i.expected]));
  const classifications = items.map((i, n) => ({ id: i.id, category: n < (options.wrong ?? 0) ? (expected.get(i.description) === "health" ? "transport" : "health") : expected.get(i.description) }));
  const json = JSON.stringify({ nonce, classifications });
  return {
    candidates: [{ content: { parts: [{ text: json }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 312, candidatesTokenCount: 96, thoughtsTokenCount: 0 },
    ...(options.evidence === false ? {} : { modelVersion: "gemini-3.1-flash-lite", responseId: "resp-abc123" }),
  };
}
const answering = (options: { wrong?: number; evidence?: boolean } = {}): FetchLike => async (_url, init) => ({ status: 200, text: async () => JSON.stringify(modelReply(init.body, options)) });

describe("Gemini adapter — every failure is classified distinctly", () => {
  it("missing credentials: no request is made", async () => {
    const fetch = vi.fn();
    const p = new GeminiProvider({ apiKey: null, model: "gemini-3.1-flash-lite", timeoutMs: 1000, maxRetries: 2, fetch });
    expect(await p.generateJson(req)).toMatchObject({ ok: false, code: "missing_credentials", retryable: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("invalid key: Google's 400 INVALID_ARGUMENT / API_KEY_INVALID is invalid_credentials, not a network error, and is not retried", async () => {
    let calls = 0;
    const p = gemini(async () => (calls++, { status: 400, text: async () => JSON.stringify(googleError(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.", "API_KEY_INVALID")) }));
    const out = await p.generateJson(req);
    expect(out).toMatchObject({ ok: false, code: "invalid_credentials", retryable: false, httpStatus: 400 });
    expect(calls).toBe(1);
    // 401 (newer docs) is the same class.
    expect(await gemini(http(401, googleError(401, "UNAUTHENTICATED", "Request had invalid authentication credentials."))).generateJson(req)).toMatchObject({ code: "invalid_credentials" });
  });

  it("unsupported model: 404 NOT_FOUND is model_unavailable", async () => {
    const out = await gemini(http(404, googleError(404, "NOT_FOUND", "models/gemini-0-nope is not found for API version v1beta, or is not supported for generateContent.")), { model: "gemini-0-nope" }).generateJson(req);
    expect(out).toMatchObject({ ok: false, code: "model_unavailable", retryable: false });
    expect((out as { message: string }).message).toContain("gemini-0-nope");
  });

  it("permission failure (403), billing/region precondition (400 FAILED_PRECONDITION) and bad requests are distinct", async () => {
    expect(await gemini(http(403, googleError(403, "PERMISSION_DENIED", "Your API key was reported as leaked."))).generateJson(req)).toMatchObject({ code: "permission_denied", retryable: false });
    expect(await gemini(http(400, googleError(400, "FAILED_PRECONDITION", "Gemini API free tier is not available in your country. Please enable billing."))).generateJson(req)).toMatchObject({ code: "billing_required", retryable: false });
    expect(await gemini(http(402, googleError(402, "RESOURCE_EXHAUSTED", "Prepay credits depleted."))).generateJson(req)).toMatchObject({ code: "billing_required" });
    expect(await gemini(http(400, googleError(400, "INVALID_ARGUMENT", "Invalid JSON payload received."))).generateJson(req)).toMatchObject({ code: "bad_request", retryable: false });
  });

  it("quota exhaustion: 429 is retried with backoff; a daily quota is not", async () => {
    let calls = 0;
    const p = gemini(async () => (calls++, { status: 429, text: async () => JSON.stringify(googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for requests per minute.")) }));
    expect(await p.generateJson(req)).toMatchObject({ ok: false, code: "quota_exhausted", retryable: true });
    expect(calls).toBe(3);
    calls = 0;
    const daily = gemini(async () => (calls++, { status: 429, text: async () => JSON.stringify(googleError(429, "RESOURCE_EXHAUSTED", "Quota exceeded for requests per day.")) }));
    expect(await daily.generateJson(req)).toMatchObject({ code: "quota_exhausted", retryable: false });
    expect(calls).toBe(1);
  });

  it("also understands Google's newer string error codes (quota_exceeded is daily; rate_limit_exceeded is retried)", async () => {
    const newer = (status: number, code: string) => http(status, { error: { code, message: "x" } });
    expect(await gemini(newer(429, "quota_exceeded")).generateJson(req)).toMatchObject({ code: "quota_exhausted", retryable: false });
    expect(await gemini(newer(429, "rate_limit_exceeded"), { maxRetries: 0 }).generateJson(req)).toMatchObject({ code: "quota_exhausted", retryable: true });
    expect(await gemini(newer(404, "model_not_found")).generateJson(req)).toMatchObject({ code: "model_unavailable" });
    expect(await gemini(newer(400, "failed_precondition")).generateJson(req)).toMatchObject({ code: "billing_required" });
    expect(await gemini(newer(401, "authentication")).generateJson(req)).toMatchObject({ code: "invalid_credentials" });
    expect(await gemini(newer(402, "payment_required")).generateJson(req)).toMatchObject({ code: "billing_required" });
    expect(await gemini(newer(403, "permission_denied")).generateJson(req)).toMatchObject({ code: "permission_denied" });
    expect(await gemini(newer(400, "parameter_unknown")).generateJson(req)).toMatchObject({ code: "bad_request" });
  });

  it("timeout, network failure and provider outage are distinct", async () => {
    const slow = gemini((_u, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))), { timeoutMs: 20, maxRetries: 0 });
    expect(await slow.generateJson(req)).toMatchObject({ ok: false, code: "timeout" });
    const offline = gemini(async () => { throw new TypeError("fetch failed: getaddrinfo ENOTFOUND"); }, { maxRetries: 0 });
    expect(await offline.generateJson(req)).toMatchObject({ ok: false, code: "network_error" });
    expect(await gemini(http(503, googleError(503, "UNAVAILABLE", "The model is overloaded.")), { maxRetries: 0 }).generateJson(req)).toMatchObject({ ok: false, code: "provider_error", retryable: true });
  });

  it("malformed model output is invalid_response (including a reply cut off at the token limit)", async () => {
    expect(await gemini(http(200, { candidates: [{ content: { parts: [{ text: "Sure! Here is the JSON: {" }] } }] })).generateJson(req)).toMatchObject({ ok: false, code: "invalid_response" });
    const cut = await gemini(http(200, { candidates: [{ content: { parts: [{ text: '{"nonce":"ab' }] }, finishReason: "MAX_TOKENS" }] })).generateJson(req);
    expect(cut).toMatchObject({ code: "invalid_response" });
    expect((cut as { message: string }).message).toMatch(/cut off/);
    expect(await gemini(http(200, "<html>oops</html>")).generateJson(req)).toMatchObject({ ok: false, code: "invalid_response" });
  });

  it("a successful structured reply returns the JSON, token usage and the provider's evidence; the key stays in a header", async () => {
    let seen: { url: string; headers: Record<string, string>; body: string } | null = null;
    const p = gemini(async (url, init) => ((seen = { url, headers: init.headers, body: init.body }), { status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 2 }, modelVersion: "gemini-3.1-flash-lite", responseId: "r1" }) }));
    const out = await p.generateJson({ ...req, enforceSchema: true, jsonSchema: { type: "object" } });
    expect(out).toMatchObject({ ok: true, json: { ok: true }, usage: { inputTokens: 10, outputTokens: 4, thinkingTokens: 2 }, servedModel: "gemini-3.1-flash-lite", responseId: "r1" });
    expect(seen!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent");
    expect(seen!.url).not.toContain(KEY);
    expect(seen!.headers["x-goog-api-key"]).toBe(KEY);
    const body = JSON.parse(seen!.body);
    expect(body.generationConfig).toMatchObject({ responseMimeType: "application/json", responseJsonSchema: { type: "object" } });
    // Gemini 3: keep the default temperature (Google's guidance), so none is sent.
    expect(body.generationConfig).not.toHaveProperty("temperature");
  });

  it("proxy-injected key: no key header is sent from here (the proxy adds it), and the missing-key guard does not fire", async () => {
    let headers: Record<string, string> = {};
    const p = new GeminiProvider({ apiKey: null, keyFromProxy: true, model: "gemini-3.1-flash-lite", timeoutMs: 1000, maxRetries: 0, fetch: async (_u, init) => ((headers = init.headers), { status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }], modelVersion: "gemini-3.1-flash-lite" }) }) });
    expect(await p.generateJson(req)).toMatchObject({ ok: true });
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("x-goog-api-key");
    // Without injection Google answers that the key is missing or invalid: the test fails, it cannot pass.
    const noProxy = new GeminiProvider({ apiKey: null, keyFromProxy: true, model: "gemini-3.1-flash-lite", timeoutMs: 1000, maxRetries: 0, fetch: http(403, googleError(403, "PERMISSION_DENIED", "Method doesn't allow unregistered callers.")) });
    expect(await runConnectionTest(noProxy)).toMatchObject({ kind: "failed", liveAi: false, failure: { code: "permission_denied" } });
  });

  it("older model families keep the requested temperature; schema enforcement is opt-in", async () => {
    let body: Record<string, Record<string, unknown>> = {};
    const p = gemini(async (_u, init) => ((body = JSON.parse(init.body)), { status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }) }), { model: "gemini-2.5-flash" });
    await p.generateJson(req);
    expect(body.generationConfig.temperature).toBe(0.1);
    expect(body.generationConfig).not.toHaveProperty("responseJsonSchema");
  });

  it("error messages are MoneyBhai's own text: provider text (which can echo key fragments) is never passed on", async () => {
    const out = await gemini(http(400, googleError(400, "INVALID_ARGUMENT", `API key not valid: ${KEY}`, "API_KEY_INVALID"))).generateJson(req);
    expect(JSON.stringify(out)).not.toContain("AIza");
  });
});

describe("production key handling — proxy-injected keys are a development-diagnostics option only", () => {
  it("the server's provider comes from environment variables: with no GEMINI_API_KEY no request is made, and no variable enables proxy mode", async () => {
    const { providerFromConfig } = await import("@/lib/ai");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const p = providerFromConfig(aiConfigFromEnv({ MONEYBHAI_AI_PROVIDER: "gemini", GEMINI_API_KEY: "", MONEYBHAI_AI_KEY_FROM_PROXY: "true", NODE_USE_ENV_PROXY: "1" }));
    expect(await p.generateJson(req)).toMatchObject({ ok: false, code: "missing_credentials" });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("only the provider definition and development scripts mention proxy mode — no route, screen or library builds one", async () => {
    const { execFileSync } = await import("node:child_process");
    const files = execFileSync("git", ["grep", "-l", "keyFromProxy\\|key-from-proxy", "--", "src", "scripts"], { encoding: "utf8" }).trim().split("\n").sort();
    // Development scripts (scripts/, never deployed) may use it; in src/ only the provider definition mentions it.
    expect(files.filter((f) => f.startsWith("src/"))).toEqual(["src/lib/ai/providers.ts"]);
    expect(files.filter((f) => !f.startsWith("src/")).every((f) => f.startsWith("scripts/"))).toBe(true);
  });
});

describe("connection test — only a genuine, correct model reply verifies live AI", () => {
  it("MoneyBhai's deterministic keyword rules recognise none of the synthetic merchants", () => {
    for (const item of CONNECTION_TEST_ITEMS) {
      expect(knownMerchantCategory(item.description)).toBeNull();
      expect(knownMerchantCategory(item.description, { demo: true })).toBeNull();
    }
  });

  it("every challenge has a fresh nonce, fresh ids and the same synthetic descriptions", () => {
    const a = connectionChallenge();
    const b = connectionChallenge();
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.items.map((i) => i.id)).not.toEqual(b.items.map((i) => i.id));
    expect(new Set(a.items.map((i) => i.description))).toEqual(new Set(CONNECTION_TEST_ITEMS.map((i) => i.description)));
  });

  it("a correct structured reply from the real adapter is live_verified, with latency, usage and served model", async () => {
    const r = await runConnectionTest(gemini(answering()));
    expect(r).toMatchObject({ kind: "live_verified", liveAi: true, provider: "gemini", servedModel: "gemini-3.1-flash-lite", usage: { inputTokens: 312, outputTokens: 96 }, failure: null });
    expect(r.checks).toMatchObject({ nonceEchoed: true, everyItemAnsweredOnce: true, categoriesValid: true, correct: 8, total: 8, deterministicBaseline: 0 });
    expect(r.latencyMs).toBeTypeOf("number");
    expect(describeConnectionTest(r)).toBe("Live AI verified — gemini gemini-3.1-flash-lite");
  });

  it("a hard-coded reply (a valid earlier answer replayed) cannot pass a new challenge", async () => {
    const first = connectionChallenge();
    const recorded = { nonce: first.nonce, classifications: first.items.map((i) => ({ id: i.id, category: i.expected })) };
    expect(checkConnectionReply(first, recorded).passed).toBe(true);
    const replay: FetchLike = async () => ({ status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(recorded) }] } }], modelVersion: "gemini-3.1-flash-lite", responseId: "x" }) });
    const r = await runConnectionTest(gemini(replay));
    expect(r).toMatchObject({ kind: "failed", liveAi: false, failure: { code: "verification_failed" } });
    expect(r.checks).toMatchObject({ nonceEchoed: false, everyItemAnsweredOnce: false });
  });

  it("too many wrong classifications fail verification; one debatable answer is tolerated", async () => {
    expect(await runConnectionTest(gemini(answering({ wrong: 1 })))).toMatchObject({ kind: "live_verified", checks: { correct: 7 } });
    expect(await runConnectionTest(gemini(answering({ wrong: 2 })))).toMatchObject({ kind: "failed", failure: { code: "verification_failed" }, checks: { correct: 6 } });
  });

  it("a reply without the provider's evidence (model version / response id) is not treated as genuine", async () => {
    expect(await runConnectionTest(gemini(answering({ evidence: false })))).toMatchObject({ kind: "failed", liveAi: false, failure: { code: "evidence_missing" } });
  });

  it("provider failures are reported with a safe, actionable reason and no fallback", async () => {
    const r = await runConnectionTest(gemini(http(400, googleError(400, "INVALID_ARGUMENT", "API key not valid.", "API_KEY_INVALID"))));
    expect(r).toMatchObject({ kind: "failed", liveAi: false, failure: { code: "invalid_credentials" }, checks: null });
    expect(r.failure!.action).toMatch(/Google AI Studio/);
    expect(describeConnectionTest(r)).toBe("Not verified — The AI provider rejected the API key as invalid or expired.");
    expect(await runConnectionTest(gemini(http(404, googleError(404, "NOT_FOUND", "not found"))))).toMatchObject({ failure: { code: "model_unavailable" } });
    expect(await runConnectionTest(gemini(http(429, googleError(429, "RESOURCE_EXHAUSTED", "per day")), { maxRetries: 0 }))).toMatchObject({ failure: { code: "quota_exhausted" } });
    expect(await runConnectionTest(gemini(http(200, { candidates: [{ content: { parts: [{ text: "not json" }] } }] })))).toMatchObject({ failure: { code: "invalid_response" } });
    expect(await runConnectionTest(new GeminiProvider({ apiKey: null, model: "gemini-3.1-flash-lite", timeoutMs: 100, maxRetries: 0 }))).toMatchObject({ failure: { code: "missing_credentials" }, latencyMs: null });
  });

  it("mock versus genuine: the manual provider and test doubles can never be labelled as verified live AI", async () => {
    const manual = await runConnectionTest(new ManualProvider());
    expect(manual).toMatchObject({ kind: "not_configured", liveAi: false });
    expect(describeConnectionTest(manual)).toMatch(/^Not verified — local mode/);

    // A double that claims to be live and answers perfectly is still refused: it is not a genuine provider.
    const double: LlmProvider & { calls: number } = {
      name: "scripted-test-double", model: "scripted", live: true, calls: 0,
      async generateJson(r: LlmRequest): Promise<LlmResult> {
        this.calls++;
        return { ok: true, json: modelReply(JSON.stringify({ contents: [{ parts: [{ text: r.user }] }] })), model: "scripted", usage: { inputTokens: 1, outputTokens: 1 }, servedModel: "scripted", responseId: "fake" };
      },
    };
    const r = await runConnectionTest(double);
    expect(r).toMatchObject({ kind: "failed", liveAi: false, failure: { code: "not_live_provider" } });
    expect(double.calls).toBe(0);
  });
});

describe("AI result labels for the new failure classes", () => {
  const base: AiOutcome<unknown> = { operation: "classify", status: "fallback", liveAi: false, provider: "gemini", model: "gemini-3.1-flash-lite", data: null, fallback: { label: "Questions for you (no AI)", data: null }, error: null, provisional: true, notes: [] };
  it.each([
    ["invalid_credentials", "the AI provider rejected the server's API key as invalid"],
    ["model_unavailable", "the configured AI model is not available to the server's API key"],
    ["permission_denied", "the AI provider denied permission for the server's API key"],
    ["network_error", "the AI provider could not be reached from the server (network error)"],
  ] as const)("%s is labelled distinctly and never as AI", (code, text) => {
    const view = describeAiResult({ ...base, error: { code, message: `raw provider text with ${KEY}` } });
    expect(view).toMatchObject({ kind: "unavailable", usable: false });
    expect(view.label).toBe(`AI unavailable — ${text}. Local rules / manual fallback: Questions for you (no AI)`);
    expect(view.label).not.toContain("AIza");
  });
});

describe("POST /api/ai/diagnostics — protected, rate-limited, no fallback", () => {
  const URL_ = "https://moneybhai.example/api/ai/diagnostics";
  const post = (headers: Record<string, string> = {}) => new Request(URL_, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...headers }, body: "{}" });
  const spyProvider = () => {
    const p = gemini(answering());
    const spy = vi.spyOn(p, "generateJson");
    return { p, spy };
  };
  const handler = (env: Record<string, string>, provider: LlmProvider, now = () => 1_000_000) => createDiagnosticsHandler({ config: aiConfigFromEnv({ MONEYBHAI_AI_PROVIDER: "gemini", GEMINI_API_KEY: KEY, ...env }), provider, now });

  it("is disabled (403) when the server has no owner access code — no model call", async () => {
    const { p, spy } = spyProvider();
    const res = await handler({}, p)(post({ "x-moneybhai-ai-code": "anything" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "diagnostics_disabled" } });
    expect(spy).not.toHaveBeenCalled();
  });

  it("rejects a missing or wrong access code (401) and cross-origin requests (403) — no model call", async () => {
    const { p, spy } = spyProvider();
    const h = handler({ MONEYBHAI_AI_ACCESS_CODE: "owner-code-123" }, p);
    expect((await h(post())).status).toBe(401);
    expect((await h(post({ "x-moneybhai-ai-code": "owner-code-12" }))).status).toBe(401);
    const cross = await h(post({ origin: "https://evil.example", "x-moneybhai-ai-code": "owner-code-123" }));
    expect(cross.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it("limits attempts per client (slows access-code guessing) and enforces a cooldown between tests", async () => {
    const { p, spy } = spyProvider();
    let t = 1_000_000;
    const h = handler({ MONEYBHAI_AI_ACCESS_CODE: "owner-code-123" }, p, () => t);
    for (let i = 0; i < ATTEMPTS_PER_WINDOW; i++) expect((await h(post({ "x-moneybhai-ai-code": "wrong" }))).status).toBe(401);
    expect((await h(post({ "x-moneybhai-ai-code": "owner-code-123" }))).status).toBe(429);
    expect(spy).not.toHaveBeenCalled();

    const other = handler({ MONEYBHAI_AI_ACCESS_CODE: "owner-code-123" }, p, () => t);
    expect((await other(post({ "x-moneybhai-ai-code": "owner-code-123" }))).status).toBe(200);
    const again = await other(post({ "x-moneybhai-ai-code": "owner-code-123", "x-forwarded-for": "198.51.100.2" }));
    expect(again.status).toBe(429);
    expect(await again.json()).toMatchObject({ error: { code: "rate_limited" } });
    t += 16_000;
    expect((await other(post({ "x-moneybhai-ai-code": "owner-code-123", "x-forwarded-for": "198.51.100.2" }))).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("an authorised test runs the real adapter once and returns only safe diagnostics", async () => {
    const { p, spy } = spyProvider();
    const res = await handler({ MONEYBHAI_AI_ACCESS_CODE: "owner-code-123" }, p)(post({ "x-moneybhai-ai-code": "owner-code-123" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ result: { kind: "live_verified", liveAi: true } });
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("owner-code-123");
    expect(text).not.toMatch(/UNTRUSTED|Nonce:/); // no prompt text
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("an authorised test with failing credentials reports the failure — never a fallback", async () => {
    const p = gemini(http(400, googleError(400, "INVALID_ARGUMENT", "API key not valid.", "API_KEY_INVALID")));
    const res = await handler({ MONEYBHAI_AI_ACCESS_CODE: "owner-code-123" }, p)(post({ "x-moneybhai-ai-code": "owner-code-123" }));
    expect(await res.json()).toMatchObject({ result: { kind: "failed", liveAi: false, failure: { code: "invalid_credentials" } } });
  });
});

describe("GET /api/ai status never exposes secrets", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  it("reports safe flags only", async () => {
    vi.stubEnv("MONEYBHAI_AI_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", KEY);
    vi.stubEnv("MONEYBHAI_AI_ACCESS_CODE", "owner-code-123");
    vi.stubEnv("GEMINI_MODEL", "");
    vi.resetModules();
    const { GET } = await import("@/app/api/ai/route");
    const text = await (await GET()).text();
    expect(JSON.parse(text)).toMatchObject({ provider: "gemini", model: "gemini-3.1-flash-lite", configured: true, credentialsConfigured: true, diagnosticsAvailable: true });
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("owner-code-123");
  });
});
