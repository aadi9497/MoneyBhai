/**
 * How the UI reads an AI outcome. Four distinct cases:
 *  - live:        a fresh model reply that passed every check;
 *  - cached:      an earlier model reply for identical input, reused with no new
 *                 API call (it passed the same checks when it was first made, and
 *                 operation-level checks such as line provenance run again on it);
 *  - fallback:    MoneyBhai's own deterministic result — never labelled as AI;
 *  - unavailable: no usable AI result, with a sanitised reason (no provider
 *                 messages, keys or document text are shown).
 * Live and cached replies are equally usable as provisional suggestions; only
 * their labels differ.
 */
import type { AiErrorCode, AiOutcome } from "./types";

export type AiResultKind = "live" | "cached" | "fallback" | "unavailable";

export interface AiResultView<T> {
  kind: AiResultKind;
  /** True only for a live or cached AI reply with data and no error. */
  usable: boolean;
  data: T | null;
  /** Short badge text for items that came from this result. */
  badge: string;
  /** Full, accurate source label. */
  label: string;
  model: string | null;
}

const PROVIDER_NAMES: Record<string, string> = { gemini: "Gemini" };
const NOT_A_MODEL = new Set(["", "none", "manual", "remote"]);

export function providerName(provider: string | null | undefined): string {
  if (!provider || NOT_A_MODEL.has(provider)) return "AI provider";
  return PROVIDER_NAMES[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

/** Fixed wording per error code: raw provider or validation messages are never shown. */
const REASONS: Record<AiErrorCode, string> = {
  ai_disabled: "no AI provider is configured (local mode)",
  private_ai_disabled: "personal-data AI is not activated on this server",
  unauthenticated: "you need to sign in again",
  consent_required: "this profile has not consented to this AI request",
  budget_exhausted: "this profile's AI budget for the year is used up",
  access_code_required: "live AI needs the owner's access code (Settings → AI assistance)",
  missing_credentials: "the server has no API key for the AI provider",
  invalid_credentials: "the AI provider rejected the server's API key as invalid",
  permission_denied: "the AI provider denied permission for the server's API key",
  model_unavailable: "the configured AI model is not available to the server's API key",
  billing_required: "the AI provider needs billing enabled (or is not available in this region) for this project",
  quota_exhausted: "the AI provider's free-tier quota is used up for now",
  rate_limited: "too many AI requests in the last minute; try again shortly",
  timeout: "the AI provider did not answer in time",
  network_error: "the AI provider could not be reached from the server (network error)",
  provider_error: "the AI provider had a server error; try again later",
  api_error: "the MoneyBhai AI service could not be reached",
  blocked: "the AI provider declined to answer this request",
  invalid_response: "the AI reply failed MoneyBhai's checks, so nothing from it was used",
  policy_denied: "this data is not allowed to be sent to the AI provider",
  bad_request: "the AI service did not accept this request",
  workflow_gate: "this AI request is not available at this step",
  context_unsupported: "this view cannot be reproduced from the approved synthetic demo, so AI insights are not offered for it",
  context_mismatch: "the AI's figures did not match your approved figures, so its insights were not shown",
};

/** Codes whose message is written by MoneyBhai itself (a fixed template naming the missing prerequisite), never by a provider. */
const OWN_MESSAGES = new Set<string>(["workflow_gate", "context_unsupported"]);

export function aiUnavailableReason(code: string | null | undefined): string {
  return (code && REASONS[code as AiErrorCode]) || "the AI service returned no usable result";
}

export function describeAiResult<T>(out: AiOutcome<T>): AiResultView<T> {
  const name = providerName(out.provider);
  const ok = out.data !== null && out.data !== undefined && !out.error;
  if (ok && out.status === "live" && out.liveAi) {
    return { kind: "live", usable: true, data: out.data, badge: "Live AI", label: `Live AI — ${name}`, model: out.model };
  }
  if (ok && out.status === "cached") {
    return { kind: "cached", usable: true, data: out.data, badge: "Cached AI", label: `Cached AI suggestion — ${name}; no new API call`, model: out.model };
  }
  if (out.status === "fallback" && !out.error) {
    return { kind: "fallback", usable: false, data: null, badge: "Local rules", label: `Local rules / manual fallback${out.fallback ? `: ${out.fallback.label}` : ""}`, model: null };
  }
  const reason = out.error && OWN_MESSAGES.has(out.error.code) && out.error.message ? out.error.message.replace(/\.$/, "") : aiUnavailableReason(out.error?.code);
  return { kind: "unavailable", usable: false, data: null, badge: "AI unavailable", label: `AI unavailable — ${reason}${out.fallback ? `. Local rules / manual fallback: ${out.fallback.label}` : ""}`, model: null };
}
