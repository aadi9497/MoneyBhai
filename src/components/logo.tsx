import { cn } from "@/lib/utils";

/** MoneyBhai mark: an emerald tile with a rising "M" stroke — original artwork. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn("size-8 shrink-0", className)}>
      <rect width="32" height="32" rx="9" fill="#059669" />
      <path
        d="M8 22V11.5l6 6.5 4-4.5 6 6"
        fill="none"
        stroke="#ecfdf5"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="24" cy="10" r="2.4" fill="#a7f3d0" />
    </svg>
  );
}

export function Logo({ className, inverted = false }: { className?: string; inverted?: boolean }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className={cn("text-[17px] font-semibold tracking-tight", inverted ? "text-white" : "text-ink")}>
        Money<span className={inverted ? "text-brand-300" : "text-brand-700"}>Bhai</span>
      </span>
    </span>
  );
}
