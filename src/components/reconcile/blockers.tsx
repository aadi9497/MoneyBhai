"use client";

import { CircleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { TxnEditor } from "@/components/finance/txn-editor";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ErrorNote } from "@/components/ui/field";
import { fmtMonth } from "@/lib/format";
import { updateInventory, type Blocker, type BlockerStep } from "@/lib/reconciliation";

const said = (what: string) => `Confirmed in MoneyBhai: ${what}`;

/**
 * Every reason a month cannot be approved, with the exact failure and a direct way to resolve it:
 * a transaction opens its editor here; anything else opens the right step (in place, or in Monthly Reconciliation).
 * Resolving an item never changes another decision; the preview recalculates immediately.
 */
export function BlockerList({ month, blockers, onGo, limit }: { month: string; blockers: Blocker[]; onGo?: (step: BlockerStep, questionId?: string) => void; limit?: number }) {
  const { ws, views, update, setMonth, setFocus } = useFinance();
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  if (!blockers.length) return null;
  const historical = ws?.months[month]?.kind === "historical_workbook";
  const go = (step: BlockerStep, questionId?: string) => {
    if (onGo) return onGo(step, questionId);
    setMonth(month);
    setFocus({ month, step, questionId });
    router.push("/reconcile");
  };
  const shown = all || !limit ? blockers : blockers.slice(0, limit);
  const alias = (id: string) => ws?.engine.accounts.find((a) => a.id === id)?.alias ?? id;
  return (
    <div className="space-y-2" data-testid="blockers">
      <ul className="space-y-2">
        {shown.map((b) => (
          <li key={b.id} className="rounded-lg border border-caution-200 bg-caution-50 p-2 text-sm text-caution-800" data-testid="blocker" data-kind={b.kind}>
            <p className="flex items-start gap-2"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /><span className="min-w-0">{b.title}</span></p>
            {b.detail && <p className="ml-6 text-xs">{b.detail}</p>}
            {(b.expected !== null || b.actual !== null) && <p className="ml-6 text-xs" data-testid="blocker-amounts">Expected <span className="figure font-medium">{b.expected}</span> · actual <span className="figure font-medium">{b.actual}</span></p>}
            <div className="ml-6 mt-1 flex flex-wrap gap-2">
              {b.action.txnId && views.some((v) => v.txn.id === b.action.txnId) ? (
                <Button size="sm" variant="secondary" onClick={() => setEditing(b.action.txnId!)}>{b.action.label === "Resolve" ? "Resolve" : b.action.label}</Button>
              ) : b.kind === "source" && historical && b.action.accountId ? (
                <>
                  <Button size="sm" variant="secondary" onClick={() => setError(update((w) => updateInventory(w, { month, accountId: b.action.accountId!, action: "covered_by_history", userStatement: said(`my historical workbook already covers ${alias(b.action.accountId!)} for ${fmtMonth(month)}`) })))}>My workbook covers it</Button>
                  <Button size="sm" variant="ghost" onClick={() => setError(update((w) => updateInventory(w, { month, accountId: b.action.accountId!, action: "no_activity", userStatement: said(`${alias(b.action.accountId!)} had no activity in ${fmtMonth(month)}`) })))}>No activity that month</Button>
                </>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => go(b.action.step, b.action.questionId)}>{b.action.label}</Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {limit && blockers.length > limit && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${blockers.length}`}</Button>}
      <ErrorNote message={error} />
      <Dialog open={!!editing} onClose={() => setEditing(null)} title="Resolve" wide>
        {editing && views.find((v) => v.txn.id === editing) && <TxnEditor view={views.find((v) => v.txn.id === editing)!} onDone={() => setEditing(null)} />}
      </Dialog>
    </div>
  );
}
