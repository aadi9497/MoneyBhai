"use client";

import { Bot, FlaskConical, Laptop, Plus } from "lucide-react";
import Link from "next/link";
import { LogoMark } from "@/components/logo";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";

const selectClass = "h-9 min-w-0 max-w-[12rem] truncate rounded-lg border border-line bg-surface pl-2.5 pr-7 text-[13px] font-medium text-ink sm:max-w-none";

export function aiModeLabel(ai: ReturnType<typeof useFinance>["ai"], demo: boolean): { text: string; tone: "neutral" | "brand" } {
  if (!ai || !ai.configured) return { text: "Local mode — no external AI provider configured", tone: "neutral" };
  return demo ? { text: `Live AI available for the synthetic demo (${ai.provider})`, tone: "brand" } : { text: "Local mode — AI is limited to the synthetic demo", tone: "neutral" };
}

export function TopBar() {
  const { app, ws, switchProfile, ready, saving, storage, demo, ai } = useFinance();
  const mode = aiModeLabel(ai, demo);
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur">
      <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 sm:px-6">
        <Link href="/" className="flex items-center gap-2 rounded-lg lg:hidden" aria-label="MoneyBhai overview">
          <LogoMark className="size-7" />
          <span className="text-base font-semibold tracking-tight">
            Money<span className="text-brand-700">Bhai</span>
          </span>
        </Link>
        {ws && (
          <div className="order-3 flex w-full min-w-0 items-center gap-2 sm:order-none sm:w-auto">
            <label className="sr-only" htmlFor="profile-select">
              Profile
            </label>
            <select id="profile-select" className={selectClass} value={app.activeId ?? ""} onChange={(e) => switchProfile(e.target.value)} disabled={!ready}>
              {Object.values(app.workspaces).map((w) => (
                <option key={w.engine.profile.id} value={w.engine.profile.id}>
                  {w.engine.profile.name}
                  {app.demoIds.includes(w.engine.profile.id) ? " (demo)" : ""}
                </option>
              ))}
            </select>
            <Link href="/start" className="inline-flex h-9 items-center gap-1 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-surface-muted" aria-label="Add a profile">
              <Plus className="size-4" aria-hidden />
              <span className="hidden sm:inline">Profile</span>
            </Link>
          </div>
        )}
        <ul className="ml-auto flex flex-wrap items-center justify-end gap-1.5" aria-label="Application status">
          <li className="text-xs text-ink-muted" data-testid="save-status" data-state={!ready ? "loading" : saving ? "saving" : "saved"} aria-live="polite">
            {!ready ? "Loading…" : saving ? "Saving…" : storage === "memory" ? "Not saved (browser storage unavailable)" : "Saved in this browser"}
          </li>
          {demo && (
            <li>
              <Badge tone="caution" title="Synthetic demonstration data">
                <FlaskConical className="size-3" aria-hidden />
                Synthetic demo
              </Badge>
            </li>
          )}
          <li className="hidden md:block">
            <Badge tone={mode.tone} title={mode.text} data-testid="ai-mode">
              <Bot className="size-3" aria-hidden />
              {mode.text}
            </Badge>
          </li>
          {ws && (
            <li className="hidden lg:block">
              <Badge tone="brand" title="Statements are read in your browser and never uploaded">
                <Laptop className="size-3" aria-hidden />
                On-device · {ws.engine.profile.baseCurrency}
              </Badge>
            </li>
          )}
        </ul>
      </div>
    </header>
  );
}
