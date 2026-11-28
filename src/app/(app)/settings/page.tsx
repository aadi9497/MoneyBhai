import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { MODULES } from "@/lib/navigation";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  const sections = MODULES.filter((m) => m.group === "settings" && m.id !== "settings");
  return (
    <>
      <PageHeader title="Settings" description="Profiles, rules, integrations, notifications, privacy and storage." />
      <div className="grid gap-3 sm:grid-cols-2">
        {sections.map((m) => {
          const Icon = m.icon;
          return (
            <Link key={m.id} href={m.href} className="group rounded-[var(--radius-card)]">
              <Card className="flex h-full items-start gap-3 p-4 transition-colors group-hover:border-brand-200">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">{m.title}</span>
                    <Badge>Build {m.plannedBuild}</Badge>
                  </span>
                  <span className="mt-1 block text-sm text-ink-muted">{m.description}</span>
                </span>
              </Card>
            </Link>
          );
        })}
      </div>
    </>
  );
}
