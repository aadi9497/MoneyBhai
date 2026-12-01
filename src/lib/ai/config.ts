/**
 * Runtime AI configuration from server-side environment variables only.
 * Nothing here is ever exposed to the browser (no NEXT_PUBLIC_ prefix).
 */
export interface AiConfig {
  provider: "gemini" | "none";
  geminiApiKey: string | null;
  geminiModel: string;
  /** "demo": only server-held approved synthetic datasets may be sent. "private": user data, with consent and the explicit opt-in below. */
  mode: "demo" | "private";
  /** Must be explicitly "true" before any non-synthetic data is sent (provider data-handling terms verified by the owner). */
  privateDataAllowed: boolean;
  timeoutMs: number;
  maxRetries: number;
  requestsPerMinute: number;
  /** Owner's access code: with a live provider, only requests carrying it may use live AI (protects the quota). */
  accessCode: string | null;
}

export const AI_ENV = {
  provider: "MONEYBHAI_AI_PROVIDER",
  geminiApiKey: "GEMINI_API_KEY",
  geminiModel: "GEMINI_MODEL",
  mode: "MONEYBHAI_AI_MODE",
  privateDataAllowed: "MONEYBHAI_AI_PRIVATE_DATA_ALLOWED",
  timeoutMs: "MONEYBHAI_AI_TIMEOUT_MS",
  requestsPerMinute: "MONEYBHAI_AI_REQUESTS_PER_MINUTE",
  accessCode: "MONEYBHAI_AI_ACCESS_CODE",
} as const;

/**
 * Default model when GEMINI_MODEL is empty. Always overridable: set GEMINI_MODEL
 * to any model id the key can use. gemini-3.1-flash-lite is Google's GA low-cost
 * model (Phase 1A owner decision); gemini-2.5-flash-lite is limited to projects
 * that used it before, so a new key may get 404 for it.
 */
export const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";

const int = (v: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function aiConfigFromEnv(env: Readonly<Record<string, string | undefined>>): AiConfig {
  const provider = (env[AI_ENV.provider] ?? "").trim().toLowerCase() === "gemini" ? "gemini" : "none";
  return {
    provider,
    geminiApiKey: env[AI_ENV.geminiApiKey]?.trim() || null,
    geminiModel: env[AI_ENV.geminiModel]?.trim() || DEFAULT_GEMINI_MODEL,
    mode: (env[AI_ENV.mode] ?? "").trim().toLowerCase() === "private" ? "private" : "demo",
    privateDataAllowed: (env[AI_ENV.privateDataAllowed] ?? "").trim().toLowerCase() === "true",
    timeoutMs: int(env[AI_ENV.timeoutMs], 20_000, 2_000, 60_000),
    maxRetries: 2,
    requestsPerMinute: int(env[AI_ENV.requestsPerMinute], 10, 1, 60),
    accessCode: env[AI_ENV.accessCode]?.trim() || null,
  };
}
