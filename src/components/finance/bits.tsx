"use client";

import { Database, Loader2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useFinance } from "@/components/providers/finance-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorNote } from "@/components/ui/field";
import type { MonthStatus } from "@/lib/finance/reconcile";
import type { TransactionType } from "@/lib/finance/types";
import { fmt, MONTH_STATUS_LABEL, TYPE_LABELS } from "@/lib/format";
import { cn } from "@/lib/utils";

export function Amount({ minor, currency, className, colored = false }: { minor: number; currency: string; className?: string; colored?: boolean }) {
  return <span className={cn("figure whitespace-nowrap", colored && minor > 0 && "text-brand-700", className)}>{fmt(minor, currency)}</span>;
}

const TYPE_TONE: Partial<Record<TransactionType, "brand" | "caution" | "neutral" | "dark">> = {
  income: "brand",
  pending: "caution",
  excluded: "dark",
};

export function TypeBadge({ type }: { type: TransactionType }) {
  return <Badge tone={TYPE_TONE[type] ?? "neutral"}>{TYPE_LABELS[type]}</Badge>;
}

export function MonthStatusBadge({ status }: { status: MonthStatus }) {
  const tone = status === "approved" ? "brand" : status === "ready_for_approval" ? "brand" : status === "not_started" ? "neutral" : "caution";
  return <Badge tone={tone}>{MONTH_STATUS_LABEL[status]}</Badge>;
}

export function LoadingState() {
  return (
    <div className="flex items-center gap-2 py-16 text-sm text-ink-muted" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden /> Loading your demo workspace…
    </div>
  );
}

export function EmptyWorkspace() {
  const { loadSampleStatements, state } = useFinance();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card className="flex flex-col items-center gap-4 px-6 py-12 text-center">
      <span className="flex size-12 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
        <Database className="size-6" aria-hidden />
      </span>
      <div>
        <h2 className="text-lg font-semibold">No statements in {state.profile.name} yet</h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-ink-muted">
          Load the synthetic sample statements to try the full workflow, or import a CSV yourself. Files are processed in your browser.
        </p>
      </div>
      <ErrorNote message={error} />
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const result = await loadSampleStatements();
            setError(result.error);
            setBusy(false);
          }}
        >
          {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Load sample statements
        </Button>
        <Link href="/import" className="inline-flex h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-muted">
          Import a CSV or Excel file
        </Link>
        <Link href="/import?mode=history" className="inline-flex h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-muted">
          Import historical workbook
        </Link>
      </div>
    </Card>
  );
}

export function Stat({ label, value, sub, testId }: { label: string; value: React.ReactNode; sub?: React.ReactNode; testId?: string }) {
  return (
    <Card className="p-4">
      <p className="text-[13px] font-medium text-ink-muted">{label}</p>
      <p className="figure mt-1.5 text-xl font-semibold text-ink sm:text-2xl" data-testid={testId}>
        {value}
      </p>
      {sub && <p className="mt-1 text-xs text-ink-muted">{sub}</p>}
    </Card>
  );
}
