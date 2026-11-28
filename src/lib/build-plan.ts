import type { Phase } from "./navigation";

export type MilestoneStatus = "done" | "in-progress" | "planned";

export interface Milestone {
  phase: Phase;
  name: string;
  summary: string;
  status: MilestoneStatus;
}

/** Mirrors docs/BUILD_PLAN.md — keep both in sync. */
export const MILESTONES: readonly Milestone[] = [
  { phase: 1, name: "Web app & reconciliation", summary: "CSV import, rules, review, approval, ledger", status: "done" },
  { phase: 2, name: "Intelligence & reporting", summary: "Dashboards, Excel/PDF, Ask Bhai, PDF/OCR", status: "planned" },
  { phase: 3, name: "Private database & automation", summary: "Supabase, auth, Gmail, Calendar, scheduler", status: "planned" },
  { phase: 4, name: "Redesign, test & publish", summary: "Polish, security tests, Vercel deployment", status: "planned" },
];

export function milestone(phase: Phase): Milestone {
  return MILESTONES.find((m) => m.phase === phase)!;
}
