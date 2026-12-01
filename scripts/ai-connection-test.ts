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
 * Configuration: MONEYBHAI_AI_PROVIDER=gemini, GEMINI_API_KEY, optional GEMINI_MODEL
 * (read from the environment, or from .env.local when present).
 * Run: npm run ai:connection-test   (exit code 0 only when live AI is verified)
 */
import { existsSync } from "node:fs";
import { GeminiProvider, aiConfigFromEnv, describeConnectionTest, providerFromConfig, runConnectionTest } from "@/lib/ai";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const config = aiConfigFromEnv(process.env);
const provider = providerFromConfig(config);
console.log(`Provider: ${provider.name} · model: ${provider.model ?? "—"} · API key on this machine: ${config.geminiApiKey ? "present" : "absent"}`);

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
