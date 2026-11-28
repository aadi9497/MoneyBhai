import type { BuildNumber } from "./navigation";

export type MilestoneStatus = "done" | "in-progress" | "planned";

export interface Milestone {
  build: BuildNumber;
  name: string;
  summary: string;
  status: MilestoneStatus;
}

/** Mirrors docs/BUILD_PLAN.md — keep both in sync when a milestone changes status. */
export const MILESTONES: readonly Milestone[] = [
  { build: 0, name: "Project foundation", summary: "Docs, app shell, fixtures, testing", status: "done" },
  { build: 1, name: "Core reconciliation", summary: "CSV import, rules, review, approval", status: "planned" },
  { build: 2, name: "Dashboards & Excel", summary: "Ledger, dashboards, workbook export", status: "planned" },
  { build: 3, name: "Private database & auth", summary: "Supabase, profiles, RLS, sync", status: "planned" },
  { build: 4, name: "Advanced document ingestion", summary: "XLSX, PDF, OCR on device", status: "planned" },
  { build: 5, name: "Financial obligations", summary: "Money owed, bills, reminders", status: "planned" },
  { build: 6, name: "External integrations", summary: "Gmail, Calendar, push, PDF reports", status: "planned" },
  { build: 7, name: "Redesign & mobile install", summary: "PWA, accessibility, backups", status: "planned" },
  { build: 8, name: "Additional intelligence", summary: "Budgets, goals, anomalies", status: "planned" },
  { build: 9, name: "Ship", summary: "Regression, security, deploy", status: "planned" },
];

export function milestone(build: BuildNumber): Milestone {
  const found = MILESTONES.find((m) => m.build === build);
  if (!found) throw new Error(`Unknown build ${build}`);
  return found;
}
