/**
 * Live AI connection test — makes ONE real API call and validates the
 * structured reply. Synthetic data only (fictional merchant names); nothing
 * personal or financial is sent.
 *
 * It cannot pass with a mock, a cached reply or MoneyBhai's deterministic
 * rules:
 *  - it builds the real provider from server-side environment variables, with
 *    the platform's real `fetch` (no injection), and refuses any provider
 *    that is not a genuine external model;
 *  - every run uses fresh random ids, order and a nonce the model must echo;
 *  - the descriptions are ones MoneyBhai's keyword rules cannot classify;
 *  - the reply must carry the provider's own evidence (model version / response id).
 *
 * Configuration, either:
 *  - key on this machine: MONEYBHAI_AI_PROVIDER=gemini, GEMINI_API_KEY, optional GEMINI_MODEL
 *    (from the environment, or from .env.local when present); or
 *  - key injected by a network proxy (e.g. a Claude Code cloud environment's
 *    network secret for generativelanguage.googleapis.com, header x-goog-api-key):
 *    pass --key-from-proxy. The request then carries NO key header; the proxy adds
 *    it (it injects only when the header is absent), so the real key never exists
 *    on this machine. Without injection Google rejects the keyless request and the
 *    test fails (it cannot pass).
 * Run: npm run ai:connection-test [-- --key-from-proxy]   (exit 0 only when live AI is verified)
 */
import { existsSync } from "node:fs";
import { GeminiProvider, aiConfigFromEnv, describeConnectionTest, providerFromConfig, runConnectionTest } from "@/lib/ai";

const fromProxy = process.argv.includes("--key-from-proxy");
// Node's built-in fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 (Node >= 22.21); without it the
// request bypasses the injecting proxy and Google sees no key. `npm run ai:connection-test:proxy` sets it.
if (fromProxy && process.env.NODE_USE_ENV_PROXY !== "1") {
  console.log("NOT RUN: --key-from-proxy needs NODE_USE_ENV_PROXY=1 so Node's fetch uses the proxy that injects the key. Use: npm run ai:connection-test:proxy");
  process.exit(2);
}

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const config = aiConfigFromEnv(fromProxy ? { ...process.env, MONEYBHAI_AI_PROVIDER: "gemini", GEMINI_API_KEY: "" } : process.env);
const provider = fromProxy ? new GeminiProvider({ apiKey: null, keyFromProxy: true, model: config.geminiModel, timeoutMs: config.timeoutMs, maxRetries: config.maxRetries }) : providerFromConfig(config);
const keySource = fromProxy ? "injected by the network proxy (never visible on this machine)" : config.geminiApiKey ? "GEMINI_API_KEY on this machine" : "absent";
console.log(`Provider: ${provider.name} · model: ${provider.model ?? "—"} · API key: ${keySource}`);

if (!(provider instanceof GeminiProvider)) {
  console.log("LIVE AI NOT VERIFIED: no live provider is configured (set MONEYBHAI_AI_PROVIDER=gemini and GEMINI_API_KEY). Nothing was sent.");
  process.exit(2);
}

const result = await runConnectionTest(provider);
console.log(describeConnectionTest(result));
console.log(`Served model: ${result.servedModel ?? "—"} · latency: ${result.latencyMs ?? "—"} ms · tokens in/out/thinking: ${result.usage ? `${result.usage.inputTokens ?? "—"}/${result.usage.outputTokens ?? "—"}/${result.usage.thinkingTokens ?? "—"}` : "—"}`);
if (result.checks) {
  const c = result.checks;
  console.log(`Checks: ${c.correct}/${c.total} correct (needs ${c.required}) · nonce ${c.nonceEchoed ? "echoed" : "MISSING"} · every item answered once: ${c.everyItemAnsweredOnce} · categories valid: ${c.categoriesValid} · keyword-rule baseline: ${c.deterministicBaseline}/${c.total}`);
}
if (result.failure) console.log(`Failure: ${result.failure.code} — ${result.failure.message}\nAction: ${result.failure.action}`);
process.exit(result.kind === "live_verified" ? 0 : 1);
