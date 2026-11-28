import {
  ArrowLeftRight,
  ChartColumn,
  ClipboardCheck,
  Ellipsis,
  FileText,
  HandCoins,
  LayoutDashboard,
  MessagesSquare,
  Receipt,
  Settings,
  Upload,
  type LucideIcon,
} from "lucide-react";

/**
 * Single source of truth for MoneyBhai's screens (spec §23). The desktop
 * sidebar, mobile navigation and "More" screen are generated from this list.
 */

export type Phase = 1 | 2 | 3 | 4;

export interface AppModule {
  id: string;
  title: string;
  shortTitle?: string;
  href: string;
  icon: LucideIcon;
  description: string;
  /** Phase that delivers the first working version. */
  phase: Phase;
  /** False → the route renders an honest "planned" placeholder. */
  available: boolean;
  /** Deferred to the post-hackathon v2.0 release: hidden from navigation, route kept. */
  deferred?: boolean;
  capabilities: string[];
}

export const MODULES: readonly AppModule[] = [
  { id: "overview", title: "Overview", href: "/", icon: LayoutDashboard, phase: 1, available: true, description: "Your month at a glance.", capabilities: [] },
  { id: "transactions", title: "Transactions", href: "/transactions", icon: ArrowLeftRight, phase: 1, available: true, description: "Every transaction, its classification and its source.", capabilities: [] },
  { id: "import", title: "Import Statements", shortTitle: "Import", href: "/import", icon: Upload, phase: 1, available: true, description: "Import CSV statements — processed on your device.", capabilities: [] },
  { id: "review", title: "Review Centre", shortTitle: "Review", href: "/review", icon: ClipboardCheck, phase: 1, available: true, description: "Resolve open questions and approve the month.", capabilities: [] },
  {
    id: "insights",
    title: "Insights",
    href: "/insights",
    icon: ChartColumn,
    phase: 2,
    available: false,
    description: "Monthly and lifetime dashboards built from your approved ledger.",
    capabilities: ["Monthly, yearly and lifetime dashboards", "Month-by-category matrix across your history", "Drill-through from every chart to transactions"],
  },
  { id: "money-owed", title: "Money Owed", href: "/money-owed", icon: HandCoins, phase: 1, available: true, description: "Who owes you, whom you owe, and settlements.", capabilities: [] },
  {
    id: "bills",
    title: "Bills",
    href: "/bills",
    icon: Receipt,
    phase: 3,
    available: false,
    description: "Recurring bills, due dates and the monthly payment checklist.",
    capabilities: ["Recurring bills with due dates", "Monthly bill checklist with manual payment confirmation", "In-app indicators for unpaid bills"],
  },
  {
    id: "reports",
    title: "Reports",
    href: "/reports",
    icon: FileText,
    phase: 2,
    available: false,
    description: "Excel workbooks and PDF reports downloaded to your device.",
    capabilities: ["MoneyBhai consolidated Excel workbook and CSV exports", "Monthly PDF BI report"],
  },
  {
    id: "ask",
    title: "Ask Bhai",
    href: "/ask",
    icon: MessagesSquare,
    phase: 2,
    available: false,
    deferred: true,
    description: "Ask questions about your approved finances. Deferred to v2.0 (after the hackathon).",
    capabilities: ["Structured answers calculated from your ledger — never invented", "Clear labelling of rules-based mode when no AI provider is connected"],
  },
  { id: "settings", title: "Settings", href: "/settings", icon: Settings, phase: 1, available: true, description: "Profile, accounts, categories, rules and demo data.", capabilities: [] },
];

export const MORE: AppModule = {
  id: "more",
  title: "More",
  href: "/more",
  icon: Ellipsis,
  phase: 1,
  available: true,
  description: "Every MoneyBhai screen.",
  capabilities: [],
};

/** Simplified mobile navigation (spec §23). */
export const MOBILE_TAB_IDS = ["overview", "transactions", "import", "review", "more"] as const;

export function getModule(id: string): AppModule {
  const found = id === "more" ? MORE : MODULES.find((m) => m.id === id);
  if (!found) throw new Error(`Unknown module "${id}"`);
  return found;
}

/** Modules shown in navigation (deferred v2.0 modules are hidden). */
export const navModules = (): AppModule[] => MODULES.filter((m) => !m.deferred);

export const mobileTabs = (): AppModule[] => MOBILE_TAB_IDS.map(getModule);

export function isActiveHref(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Which mobile tab to highlight: a primary tab, otherwise "More". */
export function activeMobileTab(pathname: string): (typeof MOBILE_TAB_IDS)[number] {
  for (const id of MOBILE_TAB_IDS) {
    if (id !== "more" && isActiveHref(getModule(id).href, pathname)) return id;
  }
  return "more";
}
