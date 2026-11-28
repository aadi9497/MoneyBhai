import {
  ArrowLeftRight,
  BellRing,
  CalendarCheck,
  ChartColumn,
  ClipboardCheck,
  DatabaseBackup,
  Ellipsis,
  FileText,
  HandCoins,
  HardDrive,
  House,
  LogIn,
  MessagesSquare,
  PiggyBank,
  Plug,
  Bell,
  Receipt,
  Scale,
  Settings,
  ShieldCheck,
  Sparkles,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";

/**
 * Single source of truth for MoneyBhai's screens. The desktop sidebar, the
 * mobile tab bar, the "More" screen and the placeholder routes are all
 * generated from this list, so a module cannot appear in navigation without
 * also declaring which build delivers it.
 */

export type ModuleGroup = "overview" | "reconcile" | "understand" | "obligations" | "settings" | "account";

export type BuildNumber = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export interface AppModule {
  id: string;
  title: string;
  /** Short label for compact navigation. */
  shortTitle?: string;
  href: string;
  icon: LucideIcon;
  group: ModuleGroup;
  description: string;
  /** What the finished screen will let people do — shown on placeholder pages. */
  capabilities: string[];
  /** Milestone that delivers the first working version of this screen. */
  plannedBuild: BuildNumber;
  /** Shown in the desktop sidebar. */
  inSidebar: boolean;
}

export const GROUP_LABELS: Record<ModuleGroup, string> = {
  overview: "Overview",
  reconcile: "Reconcile",
  understand: "Understand",
  obligations: "Obligations",
  settings: "Settings",
  account: "Account",
};

export const MODULES: readonly AppModule[] = [
  {
    id: "home",
    title: "Home",
    href: "/",
    icon: House,
    group: "overview",
    description: "Your month at a glance: income, expenses, savings, outstanding money and items to review.",
    capabilities: [],
    plannedBuild: 0,
    inSidebar: true,
  },
  {
    id: "ask",
    title: "Ask Bhai",
    href: "/ask",
    icon: MessagesSquare,
    group: "overview",
    description: "Ask questions about your approved finances and get answers calculated from your ledger.",
    capabilities: [
      "Answer supported questions such as “How much did I spend on food this month?”",
      "Calculate every answer with deterministic queries — never invented numbers",
      "Resolve review questions conversationally, updating the same records as the Review Centre",
      "Clearly label rules-based mode when no AI provider is connected",
    ],
    plannedBuild: 2,
    inSidebar: true,
  },
  {
    id: "import",
    title: "Import statements",
    shortTitle: "Import",
    href: "/import",
    icon: Upload,
    group: "reconcile",
    description: "Bring in bank, card and wallet statements. Files are processed on your device.",
    capabilities: [
      "Import CSV statements locally with column mapping and preview (Build 1)",
      "Import Excel, PDF, scanned PDF and screenshots with on-device OCR (Build 4)",
      "Detect duplicate imports using document fingerprints",
      "Track statement coverage for every account and month",
    ],
    plannedBuild: 1,
    inSidebar: true,
  },
  {
    id: "activity",
    title: "Activity",
    href: "/activity",
    icon: ArrowLeftRight,
    group: "reconcile",
    description: "Every transaction with its type, category, source and approval status.",
    capabilities: [
      "Browse, filter and search transactions",
      "Add manual transactions",
      "See where each transaction came from (file, page or row)",
      "Edit classification with one-time or permanent scope",
    ],
    plannedBuild: 1,
    inSidebar: true,
  },
  {
    id: "review",
    title: "Review Centre",
    shortTitle: "Review",
    href: "/review",
    icon: ClipboardCheck,
    group: "reconcile",
    description: "One place to resolve anything MoneyBhai is unsure about, with the reason it needs you.",
    capabilities: [
      "Resolve unclassified transactions, possible duplicates and possible transfers",
      "Confirm shared expenses, refunds, income and housing personal shares",
      "Split, exclude, add notes or create permanent rules",
      "Answer the month-end questions before closing",
    ],
    plannedBuild: 1,
    inSidebar: true,
  },
  {
    id: "close",
    title: "Monthly closure",
    shortTitle: "Close month",
    href: "/close",
    icon: CalendarCheck,
    group: "reconcile",
    description: "Check coverage, preview the reconciled month and approve it into your ledger.",
    capabilities: [
      "Confirm every account's statement coverage",
      "Preview the full transaction-level month before approval",
      "Approve, close and — if needed — reopen months with version history",
    ],
    plannedBuild: 1,
    inSidebar: true,
  },
  {
    id: "insights",
    title: "Insights",
    href: "/insights",
    icon: ChartColumn,
    group: "understand",
    description: "Monthly, yearly and lifetime dashboards built from your approved ledger.",
    capabilities: [
      "Monthly and historical dashboards with drill-through to transactions",
      "Month-by-category matrix across your whole history",
      "Income versus expenses, savings and investment trends",
    ],
    plannedBuild: 2,
    inSidebar: true,
  },
  {
    id: "reports",
    title: "Reports",
    href: "/reports",
    icon: FileText,
    group: "understand",
    description: "Download Excel workbooks and PDF reports to your own device.",
    capabilities: [
      "MoneyBhai Standard Financial Workbook (XLSX) and CSV exports (Build 2)",
      "Monthly PDF BI report (Build 6)",
      "Scheduled monthly report delivery by email (Build 6)",
    ],
    plannedBuild: 2,
    inSidebar: true,
  },
  {
    id: "budgets",
    title: "Budgets & goals",
    shortTitle: "Budgets",
    href: "/budgets",
    icon: PiggyBank,
    group: "understand",
    description: "Plan category budgets and track savings goals.",
    capabilities: ["Monthly category budgets and utilisation", "Savings goals with progress tracking"],
    plannedBuild: 8,
    inSidebar: true,
  },
  {
    id: "reminders",
    title: "Reminders",
    href: "/reminders",
    icon: BellRing,
    group: "obligations",
    description: "Money to collect, bills to pay and the reminders MoneyBhai will send.",
    capabilities: [
      "Daily 12:00 PM consolidated reminder for money owed to you",
      "Bill checklist on the 1st–3rd of every month",
      "Clearly labelled previews — demo mode never sends real notifications",
    ],
    plannedBuild: 5,
    inSidebar: true,
  },
  {
    id: "money-owed",
    title: "Money Owed",
    href: "/money-owed",
    icon: HandCoins,
    group: "obligations",
    description: "Track money others owe you and money you owe others, with partial settlements.",
    capabilities: [
      "Equal, unequal, percentage and exact-share splits that always add up exactly",
      "Receivables and payables per participant",
      "Full and partial settlements, waivers and write-offs",
    ],
    plannedBuild: 1,
    inSidebar: true,
  },
  {
    id: "bills",
    title: "Bills & obligations",
    shortTitle: "Bills",
    href: "/bills",
    icon: Receipt,
    group: "obligations",
    description: "Recurring bills, due dates and payment status.",
    capabilities: [
      "Suggest recurring bills from your history for confirmation",
      "Monthly bill instances with paid / unpaid status",
      "Match bill payments from imported statements",
    ],
    plannedBuild: 5,
    inSidebar: true,
  },
  {
    id: "settings",
    title: "Settings",
    href: "/settings",
    icon: Settings,
    group: "settings",
    description: "Profiles, rules, integrations, notifications, privacy and storage.",
    capabilities: [],
    plannedBuild: 0,
    inSidebar: true,
  },
  {
    id: "profiles",
    title: "Financial profiles",
    shortTitle: "Profiles",
    href: "/settings/profiles",
    icon: Users,
    group: "settings",
    description: "Create separate profiles such as Personal, Partner or Freelance — each fully independent.",
    capabilities: ["Multiple independent profiles per account", "Base currency, country and home timezone per profile"],
    plannedBuild: 3,
    inSidebar: false,
  },
  {
    id: "rules",
    title: "Financial rules",
    shortTitle: "Rules",
    href: "/settings/rules",
    icon: Scale,
    group: "settings",
    description: "Review the accounting policies and permanent rules MoneyBhai applies.",
    capabilities: ["Versioned permanent rules with clear precedence", "Edit, disable or delete your own rules"],
    plannedBuild: 1,
    inSidebar: false,
  },
  {
    id: "integrations",
    title: "Integrations",
    href: "/settings/integrations",
    icon: Plug,
    group: "settings",
    description: "Connect Gmail (send-only) and Google Calendar with your explicit permission.",
    capabilities: ["Gmail send-only reminders and reports", "Dedicated MoneyBhai Google Calendar", "Disconnect at any time"],
    plannedBuild: 6,
    inSidebar: false,
  },
  {
    id: "notifications",
    title: "Notifications",
    href: "/settings/notifications",
    icon: Bell,
    group: "settings",
    description: "Choose reminder channels, times and lock-screen privacy.",
    capabilities: ["Email and mobile push preferences", "Reminder times in your home timezone"],
    plannedBuild: 6,
    inSidebar: false,
  },
  {
    id: "privacy",
    title: "Privacy & retention",
    shortTitle: "Privacy",
    href: "/settings/privacy",
    icon: ShieldCheck,
    group: "settings",
    description: "Control document retention, data export and account deletion.",
    capabilities: ["Export all your data", "Delete profiles or your account", "Temporary document retention policy"],
    plannedBuild: 3,
    inSidebar: false,
  },
  {
    id: "data-storage",
    title: "Data & Storage",
    href: "/settings/data-storage",
    icon: HardDrive,
    group: "settings",
    description: "See exactly what stays on your device and what is stored in the cloud.",
    capabilities: ["Where each type of data lives", "Suggested folder organisation for your downloads"],
    plannedBuild: 7,
    inSidebar: false,
  },
  {
    id: "backup",
    title: "Backup & restore",
    shortTitle: "Backup",
    href: "/settings/backup",
    icon: DatabaseBackup,
    group: "settings",
    description: "Download password-encrypted backups and restore them safely.",
    capabilities: ["Versioned, password-encrypted backups", "Restore with preview and duplicate detection"],
    plannedBuild: 7,
    inSidebar: false,
  },
  {
    id: "onboarding",
    title: "Financial onboarding",
    shortTitle: "Onboarding",
    href: "/onboarding",
    icon: Sparkles,
    group: "account",
    description: "A guided setup that learns your accounts, living arrangements and goals.",
    capabilities: [
      "Recommend categories and an accounting rulebook for your situation",
      "Never asks for bank passwords or full card numbers",
    ],
    plannedBuild: 3,
    inSidebar: false,
  },
  {
    id: "login",
    title: "Sign in",
    href: "/login",
    icon: LogIn,
    group: "account",
    description: "Secure sign-in for your private MoneyBhai workspace.",
    capabilities: ["Private, authenticated workspace", "Sync across your devices"],
    plannedBuild: 3,
    inSidebar: false,
  },
  {
    id: "more",
    title: "More",
    href: "/more",
    icon: Ellipsis,
    group: "overview",
    description: "Every MoneyBhai screen in one list.",
    capabilities: [],
    plannedBuild: 0,
    inSidebar: false,
  },
];

/** Mobile tab bar, in the order required by the product spec (§38). */
export const MOBILE_TAB_IDS = ["home", "activity", "insights", "reminders", "more"] as const;

export function getModule(id: string): AppModule {
  const found = MODULES.find((m) => m.id === id);
  if (!found) throw new Error(`Unknown module "${id}"`);
  return found;
}

export function findModuleByHref(href: string): AppModule | undefined {
  return MODULES.find((m) => m.href === href);
}

export const mobileTabs = (): AppModule[] => MOBILE_TAB_IDS.map(getModule);

export function sidebarGroups(): { group: ModuleGroup; label: string; modules: AppModule[] }[] {
  const order: ModuleGroup[] = ["overview", "reconcile", "understand", "obligations", "settings"];
  return order.map((group) => ({
    group,
    label: GROUP_LABELS[group],
    modules: MODULES.filter((m) => m.group === group && m.inSidebar),
  }));
}

/** Is `href` the active destination for `pathname`? Home only matches "/". */
export function isActiveHref(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Modules that currently render the honest "planned" placeholder. Home, More
 * and Settings are real pages. Each placeholder has its own page file so that
 * unknown URLs return a genuine 404.
 */
export const placeholderModules = (): AppModule[] =>
  MODULES.filter((m) => !["home", "more", "settings"].includes(m.id));

const TAB_FOR_GROUP: Record<ModuleGroup, (typeof MOBILE_TAB_IDS)[number]> = {
  overview: "more",
  reconcile: "activity",
  understand: "insights",
  obligations: "reminders",
  settings: "more",
  account: "more",
};

/** Which mobile tab should be highlighted for a given path. */
export function activeMobileTab(pathname: string): (typeof MOBILE_TAB_IDS)[number] | null {
  if (pathname === "/") return "home";
  const match = [...MODULES]
    .filter((m) => m.href !== "/" && isActiveHref(m.href, pathname))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return match ? TAB_FOR_GROUP[match.group] : null;
}
