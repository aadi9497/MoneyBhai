"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useFinance } from "@/components/providers/finance-provider";
import { activeMobileTab, mobileTabs } from "@/lib/navigation";
import { cn } from "@/lib/utils";

export function MobileNav() {
  const pathname = usePathname();
  const active = activeMobileTab(pathname);
  const { monthView } = useFinance();
  const openIssues = monthView?.issues.length ?? 0;
  return (
    <nav aria-label="Mobile navigation" className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
      <ul className="mx-auto grid max-w-lg grid-cols-5">
        {mobileTabs().map((tab) => {
          const isActive = tab.id === active;
          const Icon = tab.icon;
          return (
            <li key={tab.id}>
              <Link
                href={tab.href}
                aria-current={isActive ? "page" : undefined}
                className={cn("relative flex min-h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium", isActive ? "text-brand-700" : "text-ink-muted")}
              >
                <Icon className="size-5" aria-hidden strokeWidth={isActive ? 2.25 : 1.75} />
                {tab.shortTitle ?? tab.title}
                {tab.id === "review" && openIssues > 0 && (
                  <span className="absolute right-[22%] top-1.5 min-w-4 rounded-full bg-brand-700 px-1 text-center text-[10px] leading-4 text-white" aria-label={`${openIssues} open items`}>
                    {openIssues}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
