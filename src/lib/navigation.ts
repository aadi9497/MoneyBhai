import { ArrowLeftRight, BookOpenCheck, ClipboardCheck, LayoutDashboard, Settings, type LucideIcon } from "lucide-react";

/**
 * MoneyBhai's five principal tabs — the single source of truth for the
 * desktop sidebar and the mobile navigation.
 */
export interface AppModule {
  id: "overview" | "reconcile" | "transactions" | "rulebook" | "settings";
  title: string;
  shortTitle: string;
  href: string;
  icon: LucideIcon;
  description: string;
}

export const MODULES: readonly AppModule[] = [
  { id: "overview", title: "Overview", shortTitle: "Overview", href: "/", icon: LayoutDashboard, description: "Your approved finances at a glance, with reports." },
  { id: "reconcile", title: "Monthly Reconciliation", shortTitle: "Reconcile", href: "/reconcile", icon: ClipboardCheck, description: "Bring in statements, answer questions, review and approve a month." },
  { id: "transactions", title: "All Transactions", shortTitle: "Transactions", href: "/transactions", icon: ArrowLeftRight, description: "Every transaction, its classification and its source." },
  { id: "rulebook", title: "Rulebook", shortTitle: "Rulebook", href: "/rulebook", icon: BookOpenCheck, description: "Your categories and classification rules." },
  { id: "settings", title: "Settings", shortTitle: "Settings", href: "/settings", icon: Settings, description: "Profile, accounts, preferences, AI status and backups." },
];

export function getModule(id: AppModule["id"]): AppModule {
  return MODULES.find((m) => m.id === id)!;
}

export function isActiveHref(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
