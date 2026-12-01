/**
 * POST /api/ai — the only runtime AI endpoint. Not a general LLM proxy:
 *  - accepts one of the typed operations, never a free-form prompt;
 *  - demo mode (default): only a server-held approved synthetic dataset id, or an approved synthetic upload
 *    verified row by row on the server;
 *  - personal data: ONLY the `{ private: … }` body, through the private gateway (eligibility attestation,
 *    Supabase sign-in, membership, consent, residual privacy scan, worst-case budget reservation); there is no
 *    client-side consent flag and no other path;
 *  - same-origin only, size-limited, rate-limited, schema-validated.
 * * GET /api/ai — configuration status (never secrets).
 *  - live AI needs the owner's access code (MONEYBHAI_AI_ACCESS_CODE); other requests get the manual fallback.
 */
import { z } from "zod";
import { AI_OPERATIONS, APPROVED_DATASET_IDS, AiRuntime, DEMO_DATASETS, GeminiProvider, ManualProvider, aiConfigFromEnv, providerFromConfig, runDemoOperation } from "@/lib/ai";
import { configuredPrices } from "@/lib/ai/eligibility";
import { hasAccessCode, sameOrigin } from "@/lib/ai/server/access";
import { verifyFixtureInput } from "@/lib/ai/server/fixture-verifier";
import { verifyGrant } from "@/lib/ai/server/grant";
import { runPrivateAiRequest } from "@/lib/ai/server/private-gate";
import { supabaseBackend, supabaseServerConfig } from "@/lib/ai/server/supabase-backend";

export const maxDuration = 60;

const MAX_BODY_BYTES = 256 * 1024;
const config = aiConfigFromEnv(process.env);
const liveProvider = providerFromConfig(config);
const ai = new AiRuntime({ config, provider: liveProvider, approvedDatasets: APPROVED_DATASET_IDS, fixtureVerifier: verifyFixtureInput });
/** Requests without the owner's access code get the labelled manual fallback — they can never spend the owner's quota. */
const manual = new AiRuntime({ config, provider: new ManualProvider(), approvedDatasets: APPROVED_DATASET_IDS, fixtureVerifier: verifyFixtureInput });
/**
 * Personal data: a separate runtime that accepts ONLY private-gateway grants (no synthetic verifier, no cache,
 * no transport retries — every provider call is reserved and settled). Synthetic runtimes have no grant verifier,
 * so they can never accept personal data.
 */
const privateProvider = liveProvider instanceof GeminiProvider ? new GeminiProvider({ apiKey: config.geminiApiKey, model: config.geminiModel, timeoutMs: 45_000, maxRetries: 0 }) : new ManualProvider();
const privateRuntime = new AiRuntime({ config, provider: privateProvider, approvedDatasets: new Set(), grantVerifier: verifyGrant, cacheSize: 0 });
const cloud = supabaseServerConfig(process.env);

const authorised = (request: Request) => hasAccessCode(request, config.accessCode);
const perIp = new Map<string, number[]>();

const body = z.union([
  z.object({ operation: z.enum(AI_OPERATIONS), datasetId: z.string().max(80), demoContext: z.unknown().optional() }).strict(),
  // Package B: personal data — only through the private gateway (Supabase sign-in, membership, consent, privacy scan, budget).
  z.object({ private: z.object({ operation: z.string().regex(/^[a-z_]{2,40}$/), profileId: z.string().regex(/^[0-9a-f-]{36}$/), input: z.unknown() }).strict() }).strict(),
  // Phases 1B.1/1B.2: an approved synthetic upload's structure, or its normalised transactions with an approved synthetic profile context; rebuilt and verified on the server.
  z.object({ operation: z.enum(["identify_statement_schema", "classify_transactions"]), fixture: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(), profileId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/), input: z.unknown() }).strict(),
]);

const json = (status: number, payload: unknown) => Response.json(payload, { status, headers: { "cache-control": "no-store" } });

function ipAllowed(request: Request): boolean {
  const ip = (request.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
  const now = Date.now();
  const recent = (perIp.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= config.requestsPerMinute * 2) return (perIp.set(ip, recent), false);
  perIp.set(ip, [...recent, now]);
  return true;
}

export async function GET() {
  return json(200, {
    provider: config.provider,
    model: config.provider === "gemini" ? config.geminiModel : null,
    configured: config.provider === "gemini" && Boolean(config.geminiApiKey),
    // Safe flags only: whether a key exists, never any part of it.
    credentialsConfigured: Boolean(config.geminiApiKey),
    accessCodeRequired: true,
    accessCodeConfigured: Boolean(config.accessCode),
    // The protected connection test (POST /api/ai/diagnostics) needs a provider and the owner's access code.
    diagnosticsAvailable: config.provider === "gemini" && Boolean(config.accessCode),
    mode: config.mode,
    privateDataAllowed: config.mode === "private" && config.privateDataAllowed,
    demoDatasets: DEMO_DATASETS.map((d) => ({ id: d.id, label: d.label })),
    operations: AI_OPERATIONS,
  });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return json(403, { error: { code: "policy_denied", message: "Cross-origin requests are not accepted." } });
  if (!ipAllowed(request)) return json(429, { error: { code: "rate_limited", message: "Too many AI requests. Try again in a minute." } });
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return json(413, { error: { code: "bad_request", message: "Request too large." } });
  let parsed: z.infer<typeof body>;
  try {
    const result = body.safeParse(JSON.parse(text));
    if (!result.success) return json(400, { error: { code: "bad_request", message: "Unsupported request shape." } });
    parsed = result.data;
  } catch {
    return json(400, { error: { code: "bad_request", message: "Body must be JSON." } });
  }
  if ("private" in parsed) {
    try {
      const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "") || null;
      const outcome = await runPrivateAiRequest({ env: process.env, backend: cloud ? supabaseBackend(cloud) : null, prices: configuredPrices(process.env), newRequestId: () => crypto.randomUUID(), runtime: privateRuntime }, { token, profileId: parsed.private.profileId, operation: parsed.private.operation, input: parsed.private.input });
      return json(200, outcome);
    } catch {
      return json(500, { error: { code: "api_error", message: "The AI operation failed. Nothing about your data was logged." } });
    }
  }
  try {
    const allowed = authorised(request);
    const rt = allowed ? ai : manual;
    const outcome =
      "datasetId" in parsed
        ? await runDemoOperation(rt, parsed.datasetId, parsed.operation, parsed.demoContext)
        : await rt.run({ operation: parsed.operation, profileId: parsed.profileId, origin: { kind: "approved_fixture", sha256: parsed.fixture.sha256 }, input: parsed.input });
    // A provider is configured but this request has no valid access code: say so, rather than "not configured".
    if (!allowed && liveProvider.live && outcome && "error" in outcome && typeof outcome.error === "object" && outcome.error?.code === "ai_disabled") {
      return json(200, { ...outcome, error: { code: "access_code_required", message: "Live AI needs the owner's access code. No model was called." } });
    }
    return json(200, outcome);
  } catch {
    // Never echo internals (or data) back.
    return json(500, { error: { code: "api_error", message: "The AI operation failed. MoneyBhai still works without AI." } });
  }
}
