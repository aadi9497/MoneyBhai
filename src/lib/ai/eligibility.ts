/**
 * Package B — whether the configured AI provider may receive (sanitised) personal financial data.
 *
 * A configuration flag alone never establishes eligibility. Private data requires ALL of:
 *  1. private mode and the owner's explicit allowance;
 *  2. a complete, recent PROVIDER ATTESTATION recorded by the owner after checking the actual provider
 *     project and its published terms: provider, project id, service tier, terms URL and version/date,
 *     the training/product-improvement use stated in those terms ("none" required), the retention stated
 *     in those terms (quoted as written — never assumed to be zero), that the use case is permitted, who
 *     reviewed it and when (within the last 365 days);
 *  3. a service tier that is not training- or data-contribution-enabled (for Gemini: the paid tier; the
 *     free tier's terms allow use to improve products and are never eligible);
 *  4. configured prices for the worst-case budget reservation.
 * MoneyBhai never infers any of this. Without it, personal-data AI stays off and says exactly why.
 */
import { z } from "zod";

export const ATTESTATION_ENV = "MONEYBHAI_AI_PROVIDER_ATTESTATION";
const TERMS_HOSTS: Record<string, readonly string[]> = { gemini: ["ai.google.dev", "cloud.google.com", "policies.google.com"] };
const ELIGIBLE_TIERS: Record<string, readonly string[]> = { gemini: ["paid", "vertex-ai"] };

export const providerAttestation = z
  .object({
    provider: z.string().min(2),
    projectId: z.string().min(3).max(100),
    serviceTier: z.string().min(2).max(40),
    termsUrl: z.string().url(),
    termsVersion: z.string().min(4).max(60),
    trainingUse: z.literal("none"),
    retention: z.string().min(10).max(400),
    useCasePermitted: z.literal(true),
    reviewedBy: z.string().min(2).max(80),
    reviewedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();
export type ProviderAttestation = z.infer<typeof providerAttestation>;

export type Eligibility = { eligible: true; provider: string; attestation: ProviderAttestation } | { eligible: false; reason: string };

export function providerEligibility(env: Record<string, string | undefined>, now: Date = new Date()): Eligibility {
  const provider = (env.MONEYBHAI_AI_PROVIDER ?? "manual").trim();
  if (env.MONEYBHAI_AI_MODE !== "private") return { eligible: false, reason: "Personal-data AI is off (MONEYBHAI_AI_MODE is not private)." };
  if (env.MONEYBHAI_AI_PRIVATE_DATA_ALLOWED !== "true") return { eligible: false, reason: "Personal-data AI is not allowed by the owner (MONEYBHAI_AI_PRIVATE_DATA_ALLOWED is not true)." };
  if (!ELIGIBLE_TIERS[provider]) return { eligible: false, reason: `The provider “${provider}” has no approved data-handling review for personal data.` };
  let parsed: ProviderAttestation;
  try {
    parsed = providerAttestation.parse(JSON.parse(env[ATTESTATION_ENV] ?? ""));
  } catch {
    return { eligible: false, reason: `No complete provider attestation (${ATTESTATION_ENV}): the owner must record the verified project, service tier, terms, training use, retention and review date.` };
  }
  if (parsed.provider !== provider) return { eligible: false, reason: "The provider attestation is for a different provider." };
  if (!ELIGIBLE_TIERS[provider].includes(parsed.serviceTier)) return { eligible: false, reason: `The attested service tier “${parsed.serviceTier}” is not eligible for personal data (training or data-contribution tiers, such as the free tier, never are).` };
  if (!TERMS_HOSTS[provider].includes(new URL(parsed.termsUrl).hostname)) return { eligible: false, reason: "The attested terms URL is not the provider's official terms." };
  const age = (now.getTime() - Date.parse(`${parsed.reviewedAt}T00:00:00Z`)) / 86_400_000;
  if (!(age >= 0 && age <= 365)) return { eligible: false, reason: "The provider attestation is older than a year (or dated in the future): review the provider's terms again." };
  if (/\bzero\b|\bno retention\b|\bnot retained\b/i.test(parsed.retention) && !/contract/i.test(parsed.retention)) return { eligible: false, reason: "The attestation claims zero retention without citing a contractual term; record the retention exactly as the provider's terms state it." };
  if (!Number(env.MONEYBHAI_AI_PRICE_INPUT_PER_MTOK) || !Number(env.MONEYBHAI_AI_PRICE_OUTPUT_PER_MTOK)) return { eligible: false, reason: "Model prices are not configured, so the worst-case budget cannot be reserved." };
  return { eligible: true, provider, attestation: parsed };
}

export const configuredPrices = (env: Record<string, string | undefined>) => ({ inputPerMTok: Number(env.MONEYBHAI_AI_PRICE_INPUT_PER_MTOK), outputPerMTok: Number(env.MONEYBHAI_AI_PRICE_OUTPUT_PER_MTOK) });
