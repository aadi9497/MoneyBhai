/**
 * Package B — durable annual AI budget (USD 5 per profile per year) in integer micro-USD.
 *
 * Flow for every personal-data AI request (server side):
 *   1. estimate the WORST CASE before the call (conservative input estimate + the request's full output
 *      limit) and reserve it atomically in Supabase (`reserve_ai_budget`, row-locked, idempotent per request);
 *   2. call the provider only if the reservation succeeded;
 *   3. settle with the provider's actual usage (`settle_ai_budget`), or release when nothing billable
 *      happened (`release_ai_budget`).
 * Open reservations count against the limit at their reserved amount, so parallel requests can never
 * overspend. Prices are configuration (never hard-coded in the ledger) and are always rounded UP.
 */
export const MICRO = 1_000_000;
export const ANNUAL_LIMIT_MICRO_USD = 5 * MICRO;

export interface Prices {
  /** USD per million input tokens. */
  inputPerMTok: number;
  /** USD per million output tokens (thinking included). */
  outputPerMTok: number;
}

/** Integer micro-USD for a token count at a per-million price, rounded up (never under-reserve). */
export const tokensToMicroUsd = (tokens: number, usdPerMTok: number) => Math.ceil(Math.max(0, tokens) * usdPerMTok);

/** Conservative estimate: one token per three characters of everything sent. */
export const estimateInputTokens = (chars: number) => Math.ceil(chars / 3);

export function worstCaseMicroUsd(req: { promptChars: number; maxOutputTokens: number }, prices: Prices): number {
  return tokensToMicroUsd(estimateInputTokens(req.promptChars), prices.inputPerMTok) + tokensToMicroUsd(req.maxOutputTokens, prices.outputPerMTok);
}

export function actualMicroUsd(usage: { inputTokens?: number | null; outputTokens?: number | null; thinkingTokens?: number | null }, prices: Prices): number {
  return tokensToMicroUsd(usage.inputTokens ?? 0, prices.inputPerMTok) + tokensToMicroUsd((usage.outputTokens ?? 0) + (usage.thinkingTokens ?? 0), prices.outputPerMTok);
}

export const budgetYear = (now: Date) => now.getUTCFullYear();

export type ReserveResult = { ok: true; usedMicroUsd: number; limitMicroUsd: number } | { ok: false; reason: "budget_exhausted" | "not_a_member" | "unknown_profile" | "duplicate_request" | "unavailable"; usedMicroUsd?: number; limitMicroUsd?: number };

/** The server's view of the ledger. Implemented by Supabase RPCs in production and in memory for tests. */
export interface BudgetLedger {
  reserve(a: { profileId: string; userId: string; requestId: string; operation: string; amountMicroUsd: number; year: number }): Promise<ReserveResult>;
  settle(requestId: string, actualMicroUsd: number): Promise<{ ok: boolean; overrun?: boolean }>;
  release(requestId: string): Promise<{ ok: boolean }>;
}

/**
 * Supabase implementation (server only): calls the SECURITY DEFINER functions through PostgREST with the
 * secret key. The key must never reach the browser; nothing here runs until the owner configures it.
 */
export function supabaseLedger(cfg: { url: string; secretKey: string; fetch?: typeof fetch }): BudgetLedger {
  const call = async (fn: string, args: Record<string, unknown>) => {
    const res = await (cfg.fetch ?? fetch)(`${cfg.url.replace(/\/$/, "")}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { "content-type": "application/json", apikey: cfg.secretKey, authorization: `Bearer ${cfg.secretKey}` },
      body: JSON.stringify(args),
    });
    if (!res.ok) throw new Error(`Budget service error (${res.status}).`);
    return (await res.json()) as Record<string, unknown>;
  };
  return {
    async reserve(a) {
      try {
        const r = await call("reserve_ai_budget", { p_profile: a.profileId, p_user: a.userId, p_request: a.requestId, p_operation: a.operation, p_amount_micro_usd: a.amountMicroUsd, p_year: a.year });
        return r.ok ? { ok: true, usedMicroUsd: Number(r.used_micro_usd), limitMicroUsd: Number(r.limit_micro_usd) } : { ok: false, reason: r.reason as never, usedMicroUsd: r.used_micro_usd as number | undefined, limitMicroUsd: r.limit_micro_usd as number | undefined };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },
    async settle(requestId, actual) {
      const r = await call("settle_ai_budget", { p_request: requestId, p_actual_micro_usd: actual });
      return { ok: Boolean(r.ok), overrun: Boolean(r.overrun) };
    },
    async release(requestId) {
      const r = await call("release_ai_budget", { p_request: requestId });
      return { ok: Boolean(r.ok) };
    },
  };
}

/** In-memory ledger with the same semantics as the SQL functions (tests and local development). */
export function memoryLedger(opts: { members: Record<string, string[]>; limitMicroUsd?: number }): BudgetLedger & { used(profileId: string, year: number): number } {
  const rows = new Map<string, { profileId: string; year: number; reserved: number; actual: number | null; status: "reserved" | "settled" | "released" }>();
  const limit = opts.limitMicroUsd ?? ANNUAL_LIMIT_MICRO_USD;
  const used = (profileId: string, year: number) =>
    [...rows.values()].filter((r) => r.profileId === profileId && r.year === year).reduce((n, r) => n + (r.status === "reserved" ? r.reserved : r.status === "settled" ? (r.actual ?? 0) : 0), 0);
  return {
    used,
    async reserve(a) {
      if (!Number.isInteger(a.amountMicroUsd) || a.amountMicroUsd <= 0) throw new Error("invalid amount");
      if (!opts.members[a.profileId]) return { ok: false, reason: "unknown_profile" };
      if (!opts.members[a.profileId].includes(a.userId)) return { ok: false, reason: "not_a_member" };
      if (rows.has(a.requestId)) return { ok: false, reason: "duplicate_request" };
      const u = used(a.profileId, a.year);
      if (u + a.amountMicroUsd > limit) return { ok: false, reason: "budget_exhausted", usedMicroUsd: u, limitMicroUsd: limit };
      rows.set(a.requestId, { profileId: a.profileId, year: a.year, reserved: a.amountMicroUsd, actual: null, status: "reserved" });
      return { ok: true, usedMicroUsd: u + a.amountMicroUsd, limitMicroUsd: limit };
    },
    async settle(requestId, actual) {
      const r = rows.get(requestId);
      if (!r || r.status !== "reserved") return { ok: !!r && r.status === "settled" && r.actual === actual };
      r.status = "settled";
      r.actual = actual;
      return { ok: true, overrun: actual > r.reserved };
    },
    async release(requestId) {
      const r = rows.get(requestId);
      if (!r || r.status !== "reserved") return { ok: false };
      r.status = "released";
      r.actual = 0;
      return { ok: true };
    },
  };
}
