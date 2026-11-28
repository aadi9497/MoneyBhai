"use client";

import { useState } from "react";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { ErrorNote, Field, Select } from "@/components/ui/field";
import { correctTransaction, type CorrectionScope } from "@/lib/finance/actions";
import type { SourceTransaction, TransactionType } from "@/lib/finance/types";
import { CHOOSABLE_TYPES, TYPE_LABELS } from "@/lib/format";

const NEEDS_CATEGORY: TransactionType[] = ["personal_expense", "merchant_refund", "loan_interest_fees"];

export function ClassifyForm({ txn, initialType, initialCategory, onDone }: { txn: SourceTransaction; initialType?: TransactionType; initialCategory?: string | null; onDone?: () => void }) {
  const { state, run } = useFinance();
  const inflow = txn.amountMinor > 0;
  const [type, setType] = useState<TransactionType>(initialType && initialType !== "pending" ? initialType : inflow ? "money_received" : "personal_expense");
  const [categoryId, setCategoryId] = useState(initialCategory ?? "");
  const [incomeSourceId, setIncomeSourceId] = useState(state.profile.incomeSources[0]?.id ?? "");
  const [scope, setScope] = useState<CorrectionScope>("this");
  const [error, setError] = useState<string | null>(null);
  const categories = state.categories.filter((c) => !c.archived);

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const err = run((s) =>
          correctTransaction(
            s,
            txn.id,
            {
              type,
              categoryId: NEEDS_CATEGORY.includes(type) ? categoryId || null : null,
              incomeSourceId: type === "income" ? incomeSourceId || null : null,
              note: null,
            },
            scope,
          ),
        );
        setError(err);
        if (!err) onDone?.();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Transaction type">
          <Select value={type} onChange={(e) => setType(e.target.value as TransactionType)} aria-label="Transaction type">
            {CHOOSABLE_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </Select>
        </Field>
        {NEEDS_CATEGORY.includes(type) && (
          <Field label="Category">
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
              <option value="">Choose…</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {type === "income" && (
          <Field label="Income source" hint={state.profile.incomeSources.length === 0 ? "Add an income source in Settings first." : undefined}>
            <Select value={incomeSourceId} onChange={(e) => setIncomeSourceId(e.target.value)} aria-label="Income source">
              {state.profile.incomeSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <fieldset>
        <legend className="mb-1 text-[13px] font-medium text-ink">Apply to</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {(
            [
              ["this", "This transaction only"],
              ["month", `All ${txn.merchant} this month`],
              ["permanent", "Create a permanent rule"],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex items-center gap-1.5">
              <input type="radio" name={`scope-${txn.id}`} value={value} checked={scope === value} onChange={() => setScope(value)} className="accent-brand-700" />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorNote message={error} />
      <Button type="submit" size="sm">
        Save classification
      </Button>
    </form>
  );
}
