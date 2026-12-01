"use client";

import { Database, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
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
      <Loader2 className="size-4 animate-spin" aria-hidden /> Loading your workspace…
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Card className="flex flex-col items-center gap-4 px-6 py-12 text-center">
      <span className="flex size-12 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
        <Database className="size-6" aria-hidden />
      </span>
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {children && <div className="mx-auto mt-1 max-w-md text-sm text-ink-muted">{children}</div>}
      </div>
      {action}
    </Card>
  );
}

/** Where a classification came from — always shown, so live AI, rules and the user's own decisions are never confused. */
const LAYER: Record<string, { label: string; tone: "brand" | "caution" | "neutral" | "dark"; title: string }> = {
  user_decision: { label: "Your decision", tone: "brand", title: "Decided by you" },
  user_historical_workbook: { label: "Your workbook", tone: "brand", title: "From your own historical workbook" },
  deterministic_rule: { label: "Rule", tone: "neutral", title: "Deterministic rule or policy (no AI)" },
  llm_interpretation_provisional: { label: "AI proposal", tone: "caution", title: "Proposal from a live AI model — not official until you accept it and approve the month" },
  unresolved: { label: "Needs you", tone: "caution", title: "Waiting for your decision" },
};
/** `ai` says whether an AI proposal came from a live model call or a cached result of an identical earlier request. */
export function LayerBadge({ layer, ai }: { layer: string; ai?: "live" | "cached" | null }) {
  const l = LAYER[layer] ?? { label: layer, tone: "neutral" as const, title: layer };
  const label = layer === "llm_interpretation_provisional" && ai ? `${l.label} · ${ai === "live" ? "live AI" : "cached AI"}` : l.label;
  return (
    <Badge tone={l.tone} title={l.title} data-layer={layer} data-ai={ai ?? undefined}>
      {label}
    </Badge>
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
