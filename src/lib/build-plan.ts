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

/** MoneyBhai 2.0 milestones. Mirrors docs/BUILD_PLAN.md and docs/RELEASE_SCOPE.md — keep all three in sync. */
export const V2_MILESTONES: readonly { id: "0" | "1A" | "1B.1" | "1B.2" | "1C"; name: string; status: MilestoneStatus }[] = [
  { id: "0", name: "Repository audit and implementation plan", status: "done" },
  { id: "1A", name: "Verified runtime LLM connectivity (production verified: 8/8, merge 0440081)", status: "done" },
  { id: "1B.1", name: "Intelligent statement structure identification and normalisation (production verified, 1ca7ba3)", status: "done" },
  { id: "1B.2", name: "Intelligent transaction classification and clarification", status: "in-progress" },
  { id: "1C", name: "Secure personal-profile runtime intelligence", status: "planned" },
];

export function milestone(phase: Phase): Milestone {
  return MILESTONES.find((m) => m.phase === phase)!;
}
