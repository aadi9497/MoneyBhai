import type { Category } from "./types";

/** The six foundation expense categories (spec §9). IDs are stable forever. */
export const FOUNDATION_CATEGORIES: readonly Category[] = [
  { id: "food", name: "Food", foundation: true, archived: false },
  { id: "transport", name: "Transport", foundation: true, archived: false },
  { id: "shopping", name: "Shopping", foundation: true, archived: false },
  { id: "household", name: "Household", foundation: true, archived: false },
  { id: "rent", name: "Rent", foundation: true, archived: false },
  { id: "miscellaneous", name: "Miscellaneous", foundation: true, archived: false },
];

export const FOUNDATION_CATEGORY_IDS = FOUNDATION_CATEGORIES.map((c) => c.id);

/**
 * Foundation categories the accounting policies rely on: Rent (housing amounts
 * and the monthly housing check) and Miscellaneous (fallback for fees, cash
 * withdrawals and interest). They can be renamed, redefined and given
 * subcategories, but not archived or merged away. The other foundation
 * categories are editable defaults: rename, redefine, merge or archive them.
 */
export const SYSTEM_CATEGORY_IDS: ReadonlySet<string> = new Set(["rent", "miscellaneous"]);

/** Optional categories recommended from onboarding answers. */
export const RECOMMENDED_CATEGORIES = [
  "Healthcare",
  "Education",
  "Insurance",
  "Entertainment",
  "Travel",
  "Pets",
  "Family and dependents",
  "Taxes",
  "Business",
  "Fitness",
  "Subscriptions",
] as const;

export function categoryName(categories: readonly Category[], id: string | null): string {
  if (!id) return "—";
  return categories.find((c) => c.id === id)?.name ?? id;
}
