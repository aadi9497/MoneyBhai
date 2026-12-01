/**
 * Browser application state: one reconciliation Workspace per profile (the
 * same structure the verified skill uses), stored locally. A personal
 * workspace starts completely empty; the demo workspace is built from an
 * approved synthetic dataset and is flagged, labelled and isolated.
 */
import { APPROVED_PROFILE_CONTEXTS } from "@/lib/ai/approved-classification.generated";
import { DEMO_DATASETS } from "@/lib/ai/demo-datasets";
import { createWorkspace, onboardingInput, repairWorkspace, SKILL_NAME, WORKSPACE_SCHEMA_VERSION, type OnboardingInput, type Workspace } from "@/lib/reconciliation";

export const APP_SCHEMA_VERSION = 2 as const;

export interface AppData {
  schemaVersion: typeof APP_SCHEMA_VERSION;
  activeId: string | null;
  workspaces: Record<string, Workspace>;
  /** Which workspace ids are synthetic demonstrations. */
  demoIds: string[];
}

export const emptyApp = (): AppData => ({ schemaVersion: APP_SCHEMA_VERSION, activeId: null, workspaces: {}, demoIds: [] });

export const currentMonth = (now: Date = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

export const DEMO_DATASET = DEMO_DATASETS[0];

/** A new personal workspace from the onboarding answers — empty apart from what the user entered. */
export function createPersonalWorkspace(app: AppData, input: OnboardingInput, month: string, now: Date = new Date()): AppData {
  const id = uniqueId(app, input.profile.id);
  const ws = createWorkspace(onboardingInput.parse({ ...input, profile: { ...input.profile, id } }), month, now);
  return { ...app, activeId: id, workspaces: { ...app.workspaces, [id]: ws } };
}

/** The synthetic demonstration: profile and accounts only. Its documents are processed through the real workflow. */
export function createDemoWorkspace(app: AppData, now: Date = new Date()): AppData {
  const existing = app.demoIds.find((id) => app.workspaces[id]);
  if (existing) return { ...app, activeId: existing };
  const input = onboardingInput.parse(DEMO_DATASET.onboarding);
  const id = uniqueId(app, input.profile.id);
  const ws = createWorkspace({ ...input, profile: { ...input.profile, id } }, DEMO_DATASET.month, now);
  const demo: Workspace = { ...ws, engine: { ...ws.engine, profile: { ...ws.engine.profile, isDemo: true } } };
  return { ...app, activeId: id, workspaces: { ...app.workspaces, [id]: demo }, demoIds: [...app.demoIds, id] };
}

/**
 * A synthetic profile built from one of MoneyBhai's approved synthetic profile contexts (Phase 1B.2).
 * Flagged and isolated like the demo; its configuration is entirely fictional. AI classification is
 * available only while its categories and rules stay identical to the approved context.
 */
export function createSyntheticProfile(app: AppData, contextId: string, now: Date = new Date()): AppData {
  const ctx = APPROVED_PROFILE_CONTEXTS.find((c) => c.id === contextId);
  if (!ctx) throw new Error(`Unknown synthetic profile context: ${contextId}`);
  const input = onboardingInput.parse(ctx.onboarding);
  const existing = app.demoIds.find((id) => app.workspaces[id]?.engine.profile.name === input.profile.alias);
  if (existing) return { ...app, activeId: existing };
  const id = uniqueId(app, input.profile.id);
  const ws = createWorkspace({ ...input, profile: { ...input.profile, id } }, SYNTHETIC_MONTH, now);
  const synthetic: Workspace = { ...ws, engine: { ...ws.engine, profile: { ...ws.engine.profile, isDemo: true } } };
  return { ...app, activeId: id, workspaces: { ...app.workspaces, [id]: synthetic }, demoIds: [...app.demoIds, id] };
}

/** The month of the synthetic classification fixtures. */
export const SYNTHETIC_MONTH = "2026-11";

export function resetDemo(app: AppData, now: Date = new Date()): AppData {
  const workspaces = { ...app.workspaces };
  for (const id of app.demoIds) delete workspaces[id];
  const cleared: AppData = { ...app, workspaces, demoIds: [], activeId: app.activeId && app.demoIds.includes(app.activeId) ? null : app.activeId };
  return createDemoWorkspace(cleared, now);
}

export function removeWorkspace(app: AppData, id: string): AppData {
  const workspaces = { ...app.workspaces };
  delete workspaces[id];
  const rest = Object.keys(workspaces);
  return { ...app, workspaces, demoIds: app.demoIds.filter((x) => x !== id), activeId: app.activeId === id ? (rest[0] ?? null) : app.activeId };
}

/**
 * Brings records saved by an earlier version up to date when they are loaded or restored. It only adds
 * what later versions need (see repairWorkspace); transactions, documents, decisions and approved months are kept exactly.
 */
export function upgradeApp(app: AppData): AppData {
  let changed = false;
  const workspaces = Object.fromEntries(
    Object.entries(app.workspaces).map(([id, ws]) => {
      const next = repairWorkspace(ws);
      if (next !== ws) changed = true;
      return [id, next];
    }),
  );
  return changed ? { ...app, workspaces } : app;
}

export const isDemo = (app: AppData, id: string | null) => !!id && app.demoIds.includes(id);

function uniqueId(app: AppData, base: string): string {
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "profile";
  let id = clean;
  for (let n = 2; app.workspaces[id]; n++) id = `${clean}-${n}`;
  return id;
}

// ---------------------------------------------------------------------------
// Backup and restore (a local JSON file the user keeps)
// ---------------------------------------------------------------------------

export const BACKUP_KIND = "moneybhai-backup";

export function backupOf(app: AppData, now: Date = new Date()) {
  return { kind: BACKUP_KIND, schemaVersion: APP_SCHEMA_VERSION, createdAt: now.toISOString(), app };
}

/** Validates a backup file's structure before anything is replaced. */
export function restoreFrom(json: unknown): AppData {
  const b = json as { kind?: unknown; schemaVersion?: unknown; app?: AppData };
  if (!b || b.kind !== BACKUP_KIND || b.schemaVersion !== APP_SCHEMA_VERSION || !b.app || typeof b.app.workspaces !== "object") throw new Error("This file is not a MoneyBhai backup.");
  for (const [id, ws] of Object.entries(b.app.workspaces)) {
    if (ws?.skill !== SKILL_NAME || ws.schemaVersion !== WORKSPACE_SCHEMA_VERSION || ws.engine?.profile?.id !== id) throw new Error(`Profile “${id}” in the backup is not a valid MoneyBhai workspace.`);
  }
  const ids = Object.keys(b.app.workspaces);
  return upgradeApp({ schemaVersion: APP_SCHEMA_VERSION, workspaces: b.app.workspaces, demoIds: (b.app.demoIds ?? []).filter((id) => ids.includes(id)), activeId: b.app.activeId && ids.includes(b.app.activeId) ? b.app.activeId : (ids[0] ?? null) });
}
