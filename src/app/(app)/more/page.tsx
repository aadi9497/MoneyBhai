import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { navModules } from "@/lib/navigation";

export const metadata: Metadata = { title: "More" };

export default function MorePage() {
  return (
    <>
      <PageHeader title="More" description="Every MoneyBhai screen." />
      <Card className="divide-y divide-line overflow-hidden">
        {navModules().map((m) => {
          const Icon = m.icon;
          return (
            <Link key={m.id} href={m.href} className="flex items-center gap-3 px-4 py-3.5 hover:bg-surface-muted">
              <Icon className="size-5 shrink-0 text-brand-700" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium text-ink">{m.title}</span>
                <span className="block truncate text-[13px] text-ink-muted">{m.description}</span>
              </span>
              {m.available ? <Badge tone="brand">Available</Badge> : <Badge>Phase {m.phase}</Badge>}
            </Link>
          );
        })}
      </Card>
    </>
  );
}
