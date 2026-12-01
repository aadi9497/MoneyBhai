/**
 * Package B — revocable, per-profile consent for sending sanitised personal data to an AI provider.
 *
 * A consent names the profile, the provider, the operations and the data categories it covers, and the
 * version of the disclosure the user saw. It is checked on every request; revocation takes effect on the
 * next request. A new disclosure version (for example a new data category) requires consent again.
 */
export const CONSENT_POLICY_VERSION = 1;

export const DATA_CATEGORIES = {
  sanitised_descriptions: "Statement descriptions with people, account numbers and other identifiers removed",
  amounts_dates_currencies: "Transaction amounts, dates and currencies",
  category_definitions: "Your category names and definitions",
  written_rules: "Your rules in your own words (sanitised)",
  approved_history: "Approved examples of how you classified similar transactions (sanitised)",
  statement_structure: "Column headers and up to 24 sanitised sample rows of a statement or workbook",
} as const;
export type DataCategory = keyof typeof DATA_CATEGORIES;

/** What each operation sends (the disclosure shown before consent). */
export const OPERATION_DATA: Record<string, readonly DataCategory[]> = {
  classify_transactions: ["sanitised_descriptions", "amounts_dates_currencies", "category_definitions", "written_rules", "approved_history"],
  identify_statement_schema: ["statement_structure"],
  interpret_workbook: ["statement_structure", "category_definitions"],
  discover_preferences: ["approved_history", "category_definitions", "written_rules"],
  copilot_answer: ["sanitised_descriptions", "amounts_dates_currencies", "category_definitions"],
  copilot_plan_action: ["sanitised_descriptions", "category_definitions", "written_rules"],
};

export interface ConsentRecord {
  id: string;
  profileId: string;
  grantedBy: string;
  provider: string;
  operations: readonly string[];
  dataCategories: readonly DataCategory[];
  policyVersion: number;
  grantedAt: string;
  revokedAt: string | null;
}

export type ConsentDecision = { allowed: true; consentId: string } | { allowed: false; reason: "no_consent" | "revoked" | "outdated_policy" | "operation_not_covered" | "data_not_covered" | "other_provider" };

/** Whether a valid, unrevoked consent covers this operation, provider and the data it sends. */
export function checkConsent(consents: readonly ConsentRecord[], q: { profileId: string; provider: string; operation: string }): ConsentDecision {
  const mine = consents.filter((c) => c.profileId === q.profileId);
  if (!mine.length) return { allowed: false, reason: "no_consent" };
  const active = mine.filter((c) => !c.revokedAt);
  if (!active.length) return { allowed: false, reason: "revoked" };
  const forProvider = active.filter((c) => c.provider === q.provider);
  if (!forProvider.length) return { allowed: false, reason: "other_provider" };
  const current = forProvider.filter((c) => c.policyVersion >= CONSENT_POLICY_VERSION);
  if (!current.length) return { allowed: false, reason: "outdated_policy" };
  const forOp = current.filter((c) => c.operations.includes(q.operation));
  if (!forOp.length) return { allowed: false, reason: "operation_not_covered" };
  const needed = OPERATION_DATA[q.operation] ?? [];
  const covering = forOp.find((c) => needed.every((d) => c.dataCategories.includes(d)));
  return covering ? { allowed: true, consentId: covering.id } : { allowed: false, reason: "data_not_covered" };
}

/** The consent request shown to the user: exactly what will be sent, to whom, and how to revoke. */
export function consentDisclosure(provider: string, operations: readonly string[]) {
  const categories = [...new Set(operations.flatMap((o) => OPERATION_DATA[o] ?? []))];
  return {
    provider,
    operations,
    policyVersion: CONSENT_POLICY_VERSION,
    dataCategories: categories.map((c) => ({ id: c, description: DATA_CATEGORIES[c] })),
    neverSent: ["Original statement files", "Names of people (replaced by [person-1], …)", "Account, card and reference numbers, IBANs, payment handles", "Government IDs, phone numbers, e-mail and street addresses", "Passwords, PINs, OTPs and CVVs"],
    revocation: "You can revoke this consent at any time in Settings; it applies from the next request.",
  };
}
