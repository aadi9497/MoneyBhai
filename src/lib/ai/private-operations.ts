/**
 * Package B — the registry of AI operations that may ever process (sanitised) personal data.
 *
 * Browser-safe and shared by every package. An operation can reach the private gateway only if it is
 * listed here with status "implemented"; "planned" operations (Package C workbook understanding,
 * Package D Copilot) are refused by the server until they are built, reviewed and switched to
 * "implemented" in the same change that adds their payload schema and minimiser. Each entry names the
 * consent data categories it sends (shown in the consent disclosure) and its limits.
 *
 * Synthetic workflows (approved synthetic datasets and fixtures) do not use this registry: they never
 * carry personal data and keep their own server-side canonical verification.
 */
import type { DataCategory } from "@/lib/consent";

export interface PrivateOperationPolicy {
  operation: string;
  status: "implemented" | "planned";
  /** Which package owns it. */
  owner: "B" | "C" | "D";
  title: string;
  dataCategories: readonly DataCategory[];
  /** Upper bound of items per request (transactions, rows, cells, messages). */
  maxItems: number;
  /** Provider output limit for the worst-case budget reservation. */
  maxOutputTokens: number;
  /** At most this many provider calls per request (1 + the runtime's single repair). */
  maxProviderCalls: number;
}

export const PRIVATE_OPERATIONS: Readonly<Record<string, PrivateOperationPolicy>> = {
  classify_transactions: { operation: "classify_transactions", status: "implemented", owner: "B", title: "Understand and classify your transactions", dataCategories: ["sanitised_descriptions", "amounts_dates_currencies", "category_definitions", "written_rules", "approved_history"], maxItems: 25, maxOutputTokens: 6144, maxProviderCalls: 2 },
  identify_statement_schema: { operation: "identify_statement_schema", status: "implemented", owner: "B", title: "Understand an unfamiliar statement's columns", dataCategories: ["statement_structure"], maxItems: 24, maxOutputTokens: 4096, maxProviderCalls: 2 },
  interpret_workbook: { operation: "interpret_workbook", status: "planned", owner: "C", title: "Understand your historical workbook's structure", dataCategories: ["statement_structure", "category_definitions"], maxItems: 40, maxOutputTokens: 4096, maxProviderCalls: 2 },
  discover_preferences: { operation: "discover_preferences", status: "planned", owner: "C", title: "Propose rules from your approved history", dataCategories: ["approved_history", "category_definitions", "written_rules"], maxItems: 60, maxOutputTokens: 4096, maxProviderCalls: 2 },
  copilot_answer: { operation: "copilot_answer", status: "planned", owner: "D", title: "Answer a question about your finances", dataCategories: ["sanitised_descriptions", "amounts_dates_currencies", "category_definitions"], maxItems: 50, maxOutputTokens: 2048, maxProviderCalls: 2 },
  copilot_plan_action: { operation: "copilot_plan_action", status: "planned", owner: "D", title: "Turn your instruction into a change for you to confirm", dataCategories: ["sanitised_descriptions", "category_definitions", "written_rules"], maxItems: 25, maxOutputTokens: 2048, maxProviderCalls: 2 },
};

export const privateOperation = (operation: string): PrivateOperationPolicy | null => PRIVATE_OPERATIONS[operation] ?? null;
export const implementedPrivateOperations = () => Object.values(PRIVATE_OPERATIONS).filter((o) => o.status === "implemented");
