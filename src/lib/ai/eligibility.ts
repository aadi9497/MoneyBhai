/**
 * Package B — whether the configured AI provider may receive (sanitised) personal financial data.
 *
 * Private data requires ALL of: private mode, the owner's explicit allowance, and a recorded attestation
 * that the provider's terms for this account do not use prompts to improve products (for Gemini: the paid
 * tier; the free tier is NOT eligible). The attestation is configuration the owner sets after checking the
 * terms; MoneyBhai never infers it. Without it, personal-data AI stays off and says why.
 */
export const PROVIDER_TERMS_ENV = "MONEYBHAI_AI_PROVIDER_DATA_TERMS";
/** Accepted attestation values per provider. */
export const ELIGIBLE_TERMS: Record<string, readonly string[]> = { gemini: ["paid-no-training"] };

export type Eligibility = { eligible: true; provider: string; terms: string } | { eligible: false; reason: string };

export function providerEligibility(env: Record<string, string | undefined>): Eligibility {
  const provider = (env.MONEYBHAI_AI_PROVIDER ?? "manual").trim();
  const terms = (env[PROVIDER_TERMS_ENV] ?? "").trim();
  if (env.MONEYBHAI_AI_MODE !== "private") return { eligible: false, reason: "Personal-data AI is off (MONEYBHAI_AI_MODE is not private)." };
  if (env.MONEYBHAI_AI_PRIVATE_DATA_ALLOWED !== "true") return { eligible: false, reason: "Personal-data AI is not allowed by the owner (MONEYBHAI_AI_PRIVATE_DATA_ALLOWED is not true)." };
  if (!ELIGIBLE_TERMS[provider]) return { eligible: false, reason: `The provider “${provider}” has no approved data-handling terms for personal data.` };
  if (!ELIGIBLE_TERMS[provider].includes(terms)) return { eligible: false, reason: `The owner has not attested eligible data-handling terms for ${provider} (${PROVIDER_TERMS_ENV}). The free tier is not eligible.` };
  return { eligible: true, provider, terms };
}
