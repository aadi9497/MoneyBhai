export type Phase = 1 | 2 | 3 | 4;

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
  { phase: 2, name: "Financial intelligence", summary: "Dashboards, master ledger, Excel import/export, PDF reports", status: "done" },
  { phase: 3, name: "Remaining local features", summary: "Onboarding, local profiles, five-tab reconciliation app, backup/restore", status: "done" },
  { phase: 4, name: "Ship", summary: "UI refinement, regression tests, Vercel deployment, demo", status: "in-progress" },
];

export function milestone(phase: Phase): Milestone {
  return MILESTONES.find((m) => m.phase === phase)!;
}
