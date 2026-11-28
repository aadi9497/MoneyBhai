"use client";

import { Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { ErrorNote, Field, Input, Select } from "@/components/ui/field";
import { createSharedExpense } from "@/lib/finance/actions";
import { computeSplit, YOU } from "@/lib/finance/shared";
import type { SplitMethod } from "@/lib/finance/types";
import { fmt, parseAmountInput } from "@/lib/format";

/**
 * Split a transaction the user paid, or record an expense someone else paid.
 * The preview is computed by the same deterministic engine that saves it.
 */
export function SplitForm({
  txnId,
  totalMinor,
  date,
  defaultDescription,
  defaultCategory,
  onDone,
}: {
  txnId: string | null;
  totalMinor: number | null;
  date: string;
  defaultDescription: string;
  defaultCategory: string | null;
  onDone?: () => void;
}) {
  const { state, run } = useFinance();
  const currency = state.profile.baseCurrency;
  const [description, setDescription] = useState(defaultDescription);
  const [categoryId, setCategoryId] = useState(defaultCategory ?? "food");
  const [method, setMethod] = useState<SplitMethod>("equal");
  const [others, setOthers] = useState<string[]>([""]);
  const [values, setValues] = useState<string[]>(["", ""]);
  const [totalText, setTotalText] = useState("");
  const [paidBy, setPaidBy] = useState<string>(YOU);
  const [error, setError] = useState<string | null>(null);
  const fixedTotal = txnId !== null;

  const people = [YOU, ...others];
  const preview = useMemo(() => {
    try {
      const total = fixedTotal ? { ok: true as const, minor: totalMinor! } : parseAmountInput(totalText, currency);
      if (!total.ok) return { error: total.error };
      let parsedValues: number[] | undefined;
      if (method === "exact") {
        parsedValues = values.slice(0, people.length).map((v) => {
          const r = parseAmountInput(v || "0", currency);
          if (!r.ok) throw new Error(r.error);
          return r.minor;
        });
      } else if (method === "percentage") {
        parsedValues = values.slice(0, people.length).map((v) => Math.round(Number(v || "0") * 100));
      }
      const split = computeSplit({ method, totalMinor: total.minor, currency, others, values: parsedValues });
      return { split, totalMinor: total.minor };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [method, others, values, totalText, totalMinor, fixedTotal, currency, people.length]);

  const setOther = (i: number, name: string) => setOthers((list) => list.map((n, j) => (j === i ? name : n)));
  const setValue = (i: number, v: string) => setValues((list) => Object.assign([...list], { [i]: v }));

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if ("error" in preview) return setError(preview.error ?? "Check the split.");
        const err = run((s) =>
          createSharedExpense(s, {
            txnId,
            date,
            description,
            categoryId,
            paidBy: fixedTotal ? YOU : paidBy,
            split: {
              method,
              totalMinor: preview.totalMinor,
              currency,
              others,
              values:
                method === "exact"
                  ? values.slice(0, people.length).map((v) => (parseAmountInput(v || "0", currency) as { minor: number }).minor)
                  : method === "percentage"
                    ? values.slice(0, people.length).map((v) => Math.round(Number(v || "0") * 100))
                    : undefined,
            },
          }),
        );
        setError(err);
        if (!err) onDone?.();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Description">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Category">
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {state.categories.filter((c) => !c.archived).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        {!fixedTotal && (
          <Field label={`Total (${currency})`}>
            <Input inputMode="decimal" value={totalText} onChange={(e) => setTotalText(e.target.value)} placeholder="0.00" />
          </Field>
        )}
        <Field label="Split method">
          <Select value={method} onChange={(e) => setMethod(e.target.value as SplitMethod)} aria-label="Split method">
            <option value="equal">Equally</option>
            <option value="exact">Exact amounts</option>
            <option value="percentage">Percentages</option>
          </Select>
        </Field>
      </div>

      <div>
        <p className="mb-1 text-[13px] font-medium text-ink">People sharing this expense</p>
        <ul className="space-y-2">
          {people.map((person, i) => (
            <li key={i} className="flex items-center gap-2">
              {i === 0 ? (
                <span className="flex h-10 flex-1 items-center rounded-lg bg-surface-muted px-3 text-sm font-medium">You</span>
              ) : (
                <Input aria-label={`Person ${i} name`} placeholder="Name" value={person} onChange={(e) => setOther(i - 1, e.target.value)} className="flex-1" />
              )}
              {method !== "equal" && (
                <Input
                  aria-label={`${i === 0 ? "Your" : `Person ${i}`} ${method === "exact" ? "amount" : "percentage"}`}
                  inputMode="decimal"
                  className="w-28"
                  placeholder={method === "exact" ? "0.00" : "%"}
                  value={values[i] ?? ""}
                  onChange={(e) => setValue(i, e.target.value)}
                />
              )}
              {i > 0 && others.length > 1 && (
                <Button variant="ghost" size="sm" aria-label="Remove person" onClick={() => setOthers((list) => list.filter((_, j) => j !== i - 1))}>
                  <X className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
        <Button variant="ghost" size="sm" className="mt-1" onClick={() => setOthers((list) => [...list, ""])}>
          <Plus className="size-4" aria-hidden /> Add person
        </Button>
      </div>

      {!fixedTotal && (
        <Field label="Who paid?">
          <Select value={paidBy} onChange={(e) => setPaidBy(e.target.value)}>
            <option value={YOU} disabled>
              Choose the person who paid
            </option>
            {others.filter(Boolean).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
      )}

      <div className="rounded-lg bg-surface-muted p-3 text-sm" aria-live="polite">
        {"split" in preview && preview.split ? (
          <>
            <p>
              Your share: <strong className="figure">{fmt(preview.split.userShareMinor, currency)}</strong> (counts as your spending)
            </p>
            {preview.split.participants.map((p) => (
              <p key={p.name} className="text-ink-muted">
                {p.name}: <span className="figure">{fmt(p.shareMinor, currency)}</span> {fixedTotal ? "owed to you" : ""}
              </p>
            ))}
          </>
        ) : (
          <p className="text-ink-muted">{preview.error}</p>
        )}
      </div>
      <ErrorNote message={error} />
      <Button type="submit" size="sm">
        Save split
      </Button>
    </form>
  );
}
