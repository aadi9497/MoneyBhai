/**
 * Server-only request guards for the AI endpoints (never imported by browser
 * code). Interim owner gate until Phase 1C adds authentication: the owner's
 * access code, compared in constant time, plus same-origin and per-client
 * attempt limits. Limits are in memory, per server instance.
 */
import { timingSafeEqual } from "node:crypto";

export const ACCESS_CODE_HEADER = "x-moneybhai-ai-code";

/** True only when the server has an access code and the request carries exactly that code. */
export function hasAccessCode(request: Request, accessCode: string | null): boolean {
  if (!accessCode) return false;
  const given = Buffer.from(request.headers.get(ACCESS_CODE_HEADER) ?? "");
  const expected = Buffer.from(accessCode);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Browsers send Origin on cross-site POSTs; scripts without one are still limited and gated. */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

export const clientKey = (request: Request) => (request.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim() || "local";

/** Sliding-window limiter keyed by client. */
export class WindowLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}
  allow(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    this.hits.set(key, [...recent, t]);
    if (this.hits.size > 5000) this.hits.delete(this.hits.keys().next().value as string);
    return true;
  }
}
