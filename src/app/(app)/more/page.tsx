import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { GROUP_LABELS, MODULES, type ModuleGroup } from "@/lib/navigation";

export const metadata: Metadata = { title: "More" };

const GROUPS: ModuleGroup[] = ["overview", "reconcile", "understand", "obligations", "settings", "account"];

export default function MorePage() {
  return (
    <>
      <PageHeader title="More" description="Every MoneyBhai screen, with the build that delivers it." />
      <div className="space-y-6">
        {GROUPS.map((group) => {
          const modules = MODULES.filter((m) => m.group === group && m.id !== "more");
          if (modules.length === 0) return null;
          return (
            <section key={group} aria-labelledby={`more-${group}`}>
              <h2 id={`more-${group}`} className="mb-2 px-1 text-xs font-semibold uppercase tracking-[0.08em] text-ink-muted">
                {GROUP_LABELS[group]}
              </h2>
              <Card className="divide-y divide-line overflow-hidden">
                {modules.map((m) => {
                  const Icon = m.icon;
                  return (
                    <Link key={m.id} href={m.href} className="flex items-center gap-3 px-4 py-3.5 hover:bg-surface-muted">
                      <Icon className="size-5 shrink-0 text-brand-700" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] font-medium text-ink">{m.title}</span>
                        <span className="block truncate text-[13px] text-ink-muted">{m.description}</span>
                      </span>
                      {m.plannedBuild > 0 ? <Badge>Build {m.plannedBuild}</Badge> : <Badge tone="brand">Available</Badge>}
                    </Link>
                  );
                })}
              </Card>
            </section>
          );
        })}
      </div>
    </>
  );
}
