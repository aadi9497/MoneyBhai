import { TriangleAlert } from "lucide-react";

export function DemoBanner() {
  return (
    <div role="note" aria-label="Demonstration mode" className="border-b border-caution-200 bg-caution-50">
      <div className="mx-auto flex max-w-6xl items-start gap-2.5 px-4 py-2.5 text-[13px] leading-snug text-caution-800 sm:px-6">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          <strong className="font-semibold">Demonstration mode.</strong> Everything here is synthetic. Please don&apos;t
          import real bank or card statements — private mode with secure sign-in arrives in Build 3.
        </p>
      </div>
    </div>
  );
}
