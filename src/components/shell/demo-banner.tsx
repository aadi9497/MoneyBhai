"use client";

import { TriangleAlert } from "lucide-react";
import { useFinance } from "@/components/providers/finance-provider";

export function DemoBanner() {
  const { demo } = useFinance();
  if (!demo) return null;
  return (
    <div role="note" aria-label="Demonstration mode" className="border-b border-caution-200 bg-caution-50">
      <div className="mx-auto flex max-w-6xl items-start gap-2.5 px-4 py-2 text-[13px] leading-snug text-caution-800 sm:px-6">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          <strong className="font-semibold">Synthetic demo.</strong> Every account, merchant and amount here is fictional and stays in this demo profile. Reset it any time in Settings.
        </p>
      </div>
    </div>
  );
}
