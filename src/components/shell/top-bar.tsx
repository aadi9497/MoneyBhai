"use client";

import { FlaskConical, Laptop } from "lucide-react";
import Link from "next/link";
import { LogoMark } from "@/components/logo";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { fmtMonth } from "@/lib/format";

const selectClass =
  "h-9 min-w-0 max-w-[11rem] truncate rounded-lg border border-line bg-surface pl-2.5 pr-7 text-[13px] font-medium text-ink sm:max-w-none";

export function TopBar() {
  const { app, state, switchProfile, months, month, setMonth, ready, saving, storage } = useFinance();
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur">
      <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 sm:px-6">
        <Link href="/" className="flex items-center gap-2 rounded-lg lg:hidden" aria-label="MoneyBhai overview">
          <LogoMark className="size-7" />
          <span className="text-base font-semibold tracking-tight">
            Money<span className="text-brand-700">Bhai</span>
          </span>
        </Link>
        <div className="order-3 flex w-full min-w-0 items-center gap-2 sm:order-none sm:w-auto">
          <label className="sr-only" htmlFor="profile-select">
            Financial profile
          </label>
          <select id="profile-select" className={selectClass} value={app.activeProfileId} onChange={(e) => switchProfile(e.target.value)} disabled={!ready}>
            {Object.values(app.profiles).map((p) => (
              <option key={p.profile.id} value={p.profile.id}>
                {p.profile.name}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="month-select">
            Month
          </label>
          <select id="month-select" className={selectClass} value={month ?? ""} onChange={(e) => setMonth(e.target.value)} disabled={!ready || months.length === 0}>
            {months.length === 0 && <option value="">No months yet</option>}
            {months.map((m) => (
              <option key={m} value={m}>
                {fmtMonth(m)}
              </option>
            ))}
          </select>
        </div>
        <ul className="ml-auto flex items-center gap-1.5" aria-label="Application status">
          <li className="text-xs text-ink-muted" data-testid="save-status" data-state={!ready ? "loading" : saving ? "saving" : "saved"} aria-live="polite">
            {!ready ? "Loading…" : saving ? "Saving…" : storage === "memory" ? "Not saved (storage unavailable)" : "Saved in this browser"}
          </li>
          <li>
            <Badge tone="caution" title="Synthetic demonstration data only">
              <FlaskConical className="size-3" aria-hidden />
              Demo
            </Badge>
          </li>
          <li className="hidden md:block">
            <Badge tone="brand" title="Statements are read in your browser and never uploaded">
              <Laptop className="size-3" aria-hidden />
              On-device · {state.profile.baseCurrency}
            </Badge>
          </li>
        </ul>
      </div>
    </header>
  );
}
