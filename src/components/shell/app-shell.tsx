"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { LoadingState } from "@/components/finance/bits";
import { FinanceProvider, useFinance } from "@/components/providers/finance-provider";
import { Welcome } from "@/components/screens/welcome";
import { DemoBanner } from "./demo-banner";
import { MobileNav } from "./mobile-nav";
import { Sidebar } from "./sidebar";
import { TopBar } from "./top-bar";

function Content({ children }: { children: ReactNode }) {
  const { ready, ws } = useFinance();
  const pathname = usePathname();
  if (!ready) return <LoadingState />;
  if (!ws && pathname !== "/start" && pathname !== "/migrate") return <Welcome />;
  return <>{children}</>;
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <FinanceProvider>
      <div className="flex min-h-dvh">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:shadow">
          Skip to content
        </a>
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <DemoBanner />
          <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 pb-28 pt-6 sm:px-6 lg:pb-12 lg:pt-8">
            <Content>{children}</Content>
          </main>
        </div>
        <MobileNav />
      </div>
    </FinanceProvider>
  );
}
