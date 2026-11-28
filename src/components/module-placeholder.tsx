import { ArrowLeft, CircleDashed } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { milestone } from "@/lib/build-plan";
import type { AppModule } from "@/lib/navigation";

/** Honest placeholder for screens in later phases — no controls, so nothing unfinished looks operational. */
export function ModulePlaceholder({ module }: { module: AppModule }) {
  const Icon = module.icon;
  const plan = milestone(module.phase);
  return (
    <>
      <PageHeader eyebrow={<Badge>{module.deferred ? "Deferred to v2.0 — after the hackathon" : `Planned · Phase ${plan.phase} — ${plan.name}`}</Badge>} title={module.title} description={module.description} />
      <Card>
        <CardContent className="flex flex-col gap-6 pt-5 sm:flex-row sm:items-start">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
            <Icon className="size-6" aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 font-medium text-ink">
              <CircleDashed className="size-4 text-ink-faint" aria-hidden />
              Not available yet
            </p>
            <p className="mt-1 text-sm text-ink-muted">{module.deferred ? "This screen is planned for the v2.0 release." : `This screen arrives in Phase ${plan.phase}.`} Nothing on this page processes or stores data yet.</p>
            {module.capabilities.length > 0 && (
              <>
                <h2 className="mt-5 text-sm font-semibold text-ink">What it will do</h2>
                <ul className="mt-2 space-y-1.5 text-sm text-ink-muted">
                  {module.capabilities.map((c) => (
                    <li key={c} className="flex gap-2">
                      <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-brand-500" />
                      {c}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <Link href="/" className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:text-brand-800">
              <ArrowLeft className="size-4" aria-hidden /> Back to Overview
            </Link>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
