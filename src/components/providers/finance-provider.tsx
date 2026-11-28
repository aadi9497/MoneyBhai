"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { importStatement, type ImportOutcome } from "@/lib/finance/actions";
import { applyMapping, parseCsvText } from "@/lib/finance/csv";
import { sha256Hex } from "@/lib/finance/ids";
import { buildMonthView, buildTxnViews, knownMonths, type MonthView, type TxnView } from "@/lib/finance/reconcile";
import { initialAppState, SAMPLE_STATEMENTS } from "@/lib/finance/state";
import type { AppState, MonthKey, ProfileState } from "@/lib/finance/types";
import { clearState, loadState, saveState } from "@/lib/store/local-store";

interface FinanceContextValue {
  ready: boolean;
  app: AppState;
  state: ProfileState;
  views: TxnView[];
  months: MonthKey[];
  month: MonthKey | null;
  monthView: MonthView | null;
  setMonth: (month: MonthKey) => void;
  /** Apply a pure engine action to the active profile. Returns an error message, or null on success. */
  run: (action: (state: ProfileState) => ProfileState) => string | null;
  /** Replace the active profile with a state computed from the current one. */
  commit: (state: ProfileState) => void;
  switchProfile: (profileId: string) => void;
  resetDemo: () => Promise<void>;
  loadSampleStatements: () => Promise<{ files: number; imported: number; skipped: number; error: string | null }>;
  storage: "indexeddb" | "memory" | "pending";
  /** True while the latest change has not yet been written to browser storage. */
  saving: boolean;
}

const FinanceContext = createContext<FinanceContextValue | null>(null);

export function FinanceProvider({ children }: { children: ReactNode }) {
  const [app, setApp] = useState<AppState>(initialAppState);
  const [ready, setReady] = useState(false);
  const [month, setMonthState] = useState<MonthKey | null>(null);
  const [storage, setStorage] = useState<FinanceContextValue["storage"]>("pending");
  const [savedApp, setSavedApp] = useState<AppState | null>(null);
  const loaded = useRef(false);

  useEffect(() => {
    let cancelled = false;
    loadState().then((saved) => {
      if (cancelled) return;
      if (saved?.schemaVersion === 1 && saved.profiles[saved.activeProfileId]) {
        setApp(saved);
        setSavedApp(saved);
      }
      loaded.current = true;
      setReady(true);
    });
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

  const state = app.profiles[app.activeProfileId];
  const views = useMemo(() => buildTxnViews(state), [state]);
  const months = useMemo(() => knownMonths(state), [state]);
  const activeMonth = month && months.includes(month) ? month : (months[0] ?? null);
  const monthView = useMemo(() => (activeMonth ? buildMonthView(state, activeMonth, views) : null), [state, activeMonth, views]);

  const commit = useCallback((next: ProfileState) => {
    setApp((current) => ({ ...current, profiles: { ...current.profiles, [current.activeProfileId]: next } }));
  }, []);

  const run = useCallback(
    (action: (s: ProfileState) => ProfileState) => {
      try {
        commit(action(state));
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : "Something went wrong.";
      }
    },
    [state, commit],
  );

  const switchProfile = useCallback((profileId: string) => {
    setApp((current) => (current.profiles[profileId] ? { ...current, activeProfileId: profileId } : current));
    setMonthState(null);
  }, []);

  const resetDemo = useCallback(async () => {
    await clearState();
    setApp(initialAppState());
    setMonthState(null);
  }, []);

  const loadSampleStatements = useCallback(async () => {
    let next = state;
    let imported = 0;
    let skipped = 0;
    const samples = SAMPLE_STATEMENTS.filter((s) => s.profileId === state.profile.id);
    try {
      for (const sample of samples) {
        const response = await fetch(`/samples/${sample.file}`);
        if (!response.ok) throw new Error(`Could not load ${sample.file}`);
        const text = await response.text();
        const account = next.accounts.find((a) => a.id === sample.accountId)!;
        const mapping = next.mappings[sample.accountId];
        const mapped = applyMapping(parseCsvText(text).rows, mapping, account.currency);
        if (mapped.errors.length) throw new Error(`${sample.file}: ${mapped.errors[0].message}`);
        const outcome: ImportOutcome = importStatement(next, {
          accountId: sample.accountId,
          fileName: sample.file,
          fileFingerprint: await sha256Hex(text),
          rows: mapped.rows,
          balanceCheck: mapped.balanceCheck,
          mapping,
        });
        next = outcome.state;
        imported += outcome.imported;
        skipped += outcome.skippedDuplicate + outcome.skippedLockedMonth;
      }
      commit(next);
      return { files: samples.length, imported, skipped, error: null };
    } catch (error) {
      return { files: samples.length, imported: 0, skipped: 0, error: error instanceof Error ? error.message : "Import failed." };
    }
  }, [state, commit]);

  const value: FinanceContextValue = {
    ready,
    app,
    state,
    views,
    months,
    month: activeMonth,
    monthView,
    setMonth: setMonthState,
    run,
    commit,
    switchProfile,
    resetDemo,
    loadSampleStatements,
    storage,
    saving: ready && savedApp !== app,
  };
  return <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>;
}

export function useFinance(): FinanceContextValue {
  const value = useContext(FinanceContext);
  if (!value) throw new Error("useFinance must be used inside FinanceProvider");
  return value;
}
