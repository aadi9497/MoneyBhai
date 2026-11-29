"use client";

import { FlaskConical, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFinance } from "@/components/providers/finance-provider";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export function Welcome() {
  const { startDemo, app } = useFinance();
  const router = useRouter();
  return (
    <div className="mx-auto max-w-3xl py-4">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">Welcome to MoneyBhai</h1>
      <p className="mt-2 max-w-2xl text-[15px] text-ink-muted">
        Reconcile each month from your own statements: MoneyBhai reads them in your browser, asks only what it cannot know, and keeps every figure exact. Nothing is uploaded, and no AI service is needed.
      </p>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <Card className="flex flex-col gap-3 p-5">
          <span className="flex size-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
            <Sparkles className="size-5" aria-hidden />
          </span>
          <h2 className="text-lg font-semibold">Start My Finances</h2>
          <p className="flex-1 text-sm text-ink-muted">Create an empty personal profile for your own accounts, currency and circumstances. Your records stay on this device.</p>
          <Link href="/start" className="inline-flex h-10 items-center justify-center rounded-lg bg-brand-700 px-4 text-sm font-medium text-white hover:bg-brand-800">
            Start My Finances
          </Link>
          <Link href="/migrate" className="inline-flex h-10 items-center justify-center rounded-lg border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-muted">
            Import existing finances
          </Link>
        </Card>
        <Card className="flex flex-col gap-3 p-5">
          <span className="flex size-10 items-center justify-center rounded-xl bg-caution-50 text-caution-800">
            <FlaskConical className="size-5" aria-hidden />
          </span>
          <h2 className="text-lg font-semibold">Explore Demo</h2>
          <p className="flex-1 text-sm text-ink-muted">Walk through a complete month with a fictional profile and synthetic statements. The demo is kept separate from your own profiles and can be reset.</p>
          <Button
            variant="secondary"
            onClick={() => {
              startDemo();
              router.push("/reconcile");
            }}
          >
            {app.demoIds.length ? "Open the demo" : "Explore Demo"}
          </Button>
        </Card>
      </div>
    </div>
  );
}
