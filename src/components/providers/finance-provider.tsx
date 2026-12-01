"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createDemoWorkspace, createPersonalWorkspace, createSyntheticProfile, emptyApp, isDemo, removeWorkspace, resetDemo as resetDemoData, restoreFrom, upgradeApp, type AppData } from "@/lib/app/state";
import { buildTxnViews, type TxnView } from "@/lib/finance/reconcile";
import type { MonthKey, ProfileState } from "@/lib/finance/types";
import { applyDecisions, decisionInput, type DecisionInput, type OnboardingInput, type Workspace } from "@/lib/reconciliation";
import { loadState, saveState } from "@/lib/store/local-store";

export interface AiStatus {
  provider: string;
  model: string | null;
  configured: boolean;
  live: boolean;
  mode: string;
  privateDataAllowed: boolean;
  accessCodeRequired: boolean;
  /** Whether the server holds an API key (never the key itself). */
  credentialsConfigured?: boolean;
  accessCodeConfigured?: boolean;
  /** Whether the protected connection test can run (provider + owner access code configured). */
  diagnosticsAvailable?: boolean;
}

interface FinanceContextValue {
  ready: boolean;
  app: AppData;
  /** The active profile's workspace, or null before onboarding. */
  ws: Workspace | null;
  state: ProfileState | null;
  views: TxnView[];
  demo: boolean;
  month: MonthKey | null;
  setMonth: (month: MonthKey | null) => void;
  /** A step of Monthly Reconciliation to open next (e.g. from an approval blocker elsewhere). In memory only. */
  focus: { month: MonthKey; step: string; questionId?: string } | null;
  setFocus: (focus: { month: MonthKey; step: string; questionId?: string } | null) => void;
  /** Apply a pure workspace update. Returns an error message, or null on success. */
  update: (fn: (ws: Workspace) => Workspace) => string | null;
  /** Apply user decisions (each with the user's statement) through the reconciliation library. */
  decide: (decisions: unknown[]) => string | null;
  startPersonal: (input: OnboardingInput, month: MonthKey) => string | null;
  startDemo: () => void;
  /** Opens (or creates) a synthetic profile from an approved synthetic profile context (Phase 1B.2). */
  startSynthetic: (contextId: string) => void;
  switchProfile: (id: string) => void;
  deleteProfile: (id: string) => void;
  resetDemo: () => void;
  restore: (json: unknown) => string | null;
  storage: "indexeddb" | "memory" | "pending";
  saving: boolean;
  ai: AiStatus | null;
  /** Optional owner access code for live AI in the synthetic demo — kept in memory only. */
  aiCode: string;
  setAiCode: (code: string) => void;
}

const FinanceContext = createContext<FinanceContextValue | null>(null);
const message = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");

export function FinanceProvider({ children }: { children: ReactNode }) {
  const [app, setApp] = useState<AppData>(emptyApp);
  const [ready, setReady] = useState(false);
  const [month, setMonth] = useState<MonthKey | null>(null);
  const [focus, setFocus] = useState<FinanceContextValue["focus"]>(null);
  const [storage, setStorage] = useState<FinanceContextValue["storage"]>("pending");
  const [savedApp, setSavedApp] = useState<AppData | null>(null);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [aiCode, setAiCode] = useState("");
  const loaded = useRef(false);
  // The newest state, updated synchronously: consecutive updates in one event always build on each other (none is lost).
  const latest = useRef<AppData>(app);

  useEffect(() => {
    let cancelled = false;
    loadState().then((saved) => {
      if (cancelled) return;
      if (saved?.schemaVersion === 2) {
        const upgraded = upgradeApp(saved);
        latest.current = upgraded;
        setApp(upgraded);
        setSavedApp(saved);
      }
      loaded.current = true;
      setReady(true);
    });
    // One local request for the server's AI configuration (no external call is made by this).
    fetch("/api/ai")
      .then((r) => (r.ok ? r.json() : null))
      .then((s: Omit<AiStatus, "live"> | null) => !cancelled && setAi(s ? { ...s, live: s.configured } : { provider: "none", model: null, configured: false, live: false, mode: "demo", privateDataAllowed: false, accessCodeRequired: false }))
      .catch(() => !cancelled && setAi({ provider: "none", model: null, configured: false, live: false, mode: "demo", privateDataAllowed: false, accessCodeRequired: false }));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    saveState(app).then((mode) => {
      setStorage(mode);
      setSavedApp(app);
    });
  }, [app]);

  const ws = app.activeId ? (app.workspaces[app.activeId] ?? null) : null;
  const state = ws?.engine ?? null;
  const views = useMemo(() => (state ? buildTxnViews(state) : []), [state]);

  const commit = useCallback((next: AppData) => {
    latest.current = next;
    setApp(next);
  }, []);
  const mutate = useCallback((fn: (current: AppData) => AppData) => commit(fn(latest.current)), [commit]);

  const update = useCallback(
    (fn: (w: Workspace) => Workspace) => {
      const current = latest.current;
      const id = current.activeId;
      const base = id ? current.workspaces[id] : null;
      if (!base || !id) return "Create or open a profile first.";
      try {
        const next = fn(base);
        commit({ ...current, workspaces: { ...current.workspaces, [id]: next } });
        return null;
      } catch (error) {
        return message(error);
      }
    },
    [commit],
  );

  const decide = useCallback(
    (raw: unknown[]) =>
      update((w) => {
        const parsed: DecisionInput[] = raw.map((r) => {
          const p = decisionInput.safeParse(r);
          if (!p.success) throw new Error(p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
          return p.data;
        });
        return applyDecisions(w, parsed).ws;
      }),
    [update],
  );

  const value: FinanceContextValue = {
    ready,
    app,
    ws,
    state,
    views,
    demo: isDemo(app, app.activeId),
    month,
    setMonth,
    focus,
    setFocus,
    update,
    decide,
    startPersonal: (input, m) => {
      try {
        mutate((current) => createPersonalWorkspace(current, input, m));
        setMonth(m);
        return null;
      } catch (error) {
        return message(error);
      }
    },
    startDemo: () => {
      mutate((current) => createDemoWorkspace(current));
      setMonth(null);
    },
    startSynthetic: (contextId) => {
      mutate((current) => createSyntheticProfile(current, contextId));
      setMonth(null);
    },
    switchProfile: (id) => {
      mutate((current) => (current.workspaces[id] ? { ...current, activeId: id } : current));
      setMonth(null);
    },
    deleteProfile: (id) => mutate((current) => removeWorkspace(current, id)),
    resetDemo: () => {
      mutate((current) => resetDemoData(current));
      setMonth(null);
    },
    restore: (json) => {
      try {
        const next = restoreFrom(json);
        commit(next);
        setMonth(null);
        return null;
      } catch (error) {
        return message(error);
      }
    },
    storage,
    saving: ready && savedApp !== app,
    ai,
    aiCode,
    setAiCode,
  };
  return <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>;
}

export function useFinance(): FinanceContextValue {
  const value = useContext(FinanceContext);
  if (!value) throw new Error("useFinance must be used inside FinanceProvider");
  return value;
}
