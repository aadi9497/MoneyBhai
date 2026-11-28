import { CloudOff, FlaskConical, Laptop } from "lucide-react";
import Link from "next/link";
import { LogoMark } from "@/components/logo";
import { Badge } from "@/components/ui/badge";

/**
 * Status chips are informational only in Build 0. They state facts that are
 * true today: demo mode, on-device processing, cloud sync not configured.
 */
export function TopBar() {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 rounded-lg lg:hidden" aria-label="MoneyBhai home">
          <LogoMark className="size-7" />
          <span className="text-base font-semibold tracking-tight">
            Money<span className="text-brand-700">Bhai</span>
          </span>
        </Link>
        <p className="hidden text-sm text-ink-muted lg:block">
          Profile: <span className="font-medium text-ink">Sam&apos;s Finances (Demo)</span>
        </p>
        <ul className="flex items-center gap-1.5" aria-label="Application status">
          <li>
            <Badge tone="caution">
              <FlaskConical className="size-3" aria-hidden />
              Demo
            </Badge>
          </li>
          <li className="hidden sm:block">
            <Badge tone="brand" title="Statements are processed in your browser">
              <Laptop className="size-3" aria-hidden />
              On-device processing
            </Badge>
          </li>
          <li>
            <Badge tone="neutral" title="Cloud sync arrives in Build 3">
              <CloudOff className="size-3" aria-hidden />
              <span className="sr-only sm:not-sr-only">Cloud sync off</span>
            </Badge>
          </li>
        </ul>
      </div>
    </header>
  );
}
