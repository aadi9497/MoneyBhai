"use client";

import { useState } from "react";
import { LoadingState } from "@/components/finance/bits";
import { HistoricalImport } from "@/components/finance/historical-import";
import { StatementImport } from "@/components/finance/statement-queue";
import { PageHeader } from "@/components/page-header";
import { useFinance } from "@/components/providers/finance-provider";

export function ImportScreen() {
  const [mode, setMode] = useState<"statement" | "history">(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mode") === "history" ? "history" : "statement"));
  const { ready } = useFinance();
  if (!ready) return <LoadingState />;
  return (
    <>
      <PageHeader title="Import Statements" description="Bring in CSV or Excel statements and historical workbooks. Each file is read in this browser; the original file is never uploaded." />
      <div className="mb-4 flex gap-1 rounded-lg bg-surface-muted p-1 text-sm sm:w-fit" role="tablist" aria-label="Import type">
        {(
          [
            ["statement", "Statement (CSV or Excel)"],
            ["history", "Historical workbook (Excel)"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={mode === id} onClick={() => setMode(id)} className={`flex-1 rounded-md px-3 py-1.5 font-medium sm:flex-none ${mode === id ? "bg-surface shadow-sm" : "text-ink-muted"}`}>
            {label}
          </button>
        ))}
      </div>
      {mode === "history" ? <HistoricalImport /> : <StatementImport />}
    </>
  );
}

