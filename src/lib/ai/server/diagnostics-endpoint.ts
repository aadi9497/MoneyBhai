/**
 * POST /api/ai/diagnostics — the protected "Test AI connection" action.
 *
 * Not a general AI endpoint: it accepts no input at all and only ever sends
 * the fixed synthetic connection test (src/lib/ai/diagnostics.ts). Guards, in
 * order, before any model call:
 *  1. same origin;
 *  2. at most ATTEMPTS_PER_WINDOW attempts per client per window (also slows
 *     access-code guessing);
 *  3. the server must have an owner access code configured (else 403);
 *  4. the request must carry exactly that code (else 401);
 *  5. at most one test per COOLDOWN_MS on this server instance (else 429).
 * There is no fallback and no cache: the reply says exactly what happened.
 */
import type { AiConfig } from "../config";
import { runConnectionTest, type ConnectionTestResult } from "../diagnostics";
import type { LlmProvider } from "../types";
import { WindowLimiter, clientKey, hasAccessCode, sameOrigin } from "./access";

export const ATTEMPTS_PER_WINDOW = 5;
export const ATTEMPT_WINDOW_MS = 10 * 60_000;
export const COOLDOWN_MS = 15_000;

export type DiagnosticsDenial = "policy_denied" | "rate_limited" | "diagnostics_disabled" | "access_code_required" | "api_error";
export type DiagnosticsReply = { result: ConnectionTestResult } | { error: { code: DiagnosticsDenial; message: string } };

export function createDiagnosticsHandler(options: { config: AiConfig; provider: LlmProvider; now?: () => number }) {
  const now = options.now ?? Date.now;
  const attempts = new WindowLimiter(ATTEMPTS_PER_WINDOW, ATTEMPT_WINDOW_MS, now);
  const cooldown = new WindowLimiter(1, COOLDOWN_MS, now);
  const reply = (status: number, payload: DiagnosticsReply) => Response.json(payload, { status, headers: { "cache-control": "no-store" } });
  const deny = (status: number, code: DiagnosticsDenial, message: string) => reply(status, { error: { code, message } });

  return async function POST(request: Request): Promise<Response> {
    if (!sameOrigin(request)) return deny(403, "policy_denied", "Cross-origin requests are not accepted.");
    if (!attempts.allow(clientKey(request))) return deny(429, "rate_limited", "Too many connection-test attempts. Wait a few minutes and try again.");
    if (!options.config.accessCode) return deny(403, "diagnostics_disabled", "The connection test is disabled: the server has no owner access code (MONEYBHAI_AI_ACCESS_CODE). No model was called.");
    if (!hasAccessCode(request, options.config.accessCode)) return deny(401, "access_code_required", "The connection test needs the owner's access code. No model was called.");
    if (!cooldown.allow("global")) return deny(429, "rate_limited", "A connection test ran moments ago. Wait 15 seconds and try again.");
    try {
      return reply(200, { result: await runConnectionTest(options.provider, { now: () => new Date(now()) }) });
    } catch {
      // Never echo internals (or provider text) back.
      return deny(500, "api_error", "The connection test could not run.");
    }
  };
}
