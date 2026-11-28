import { ArrowLeft, CircleDashed } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { milestone } from "@/lib/build-plan";
import type { AppModule } from "@/lib/navigation";

/**
 * Honest placeholder for screens that are not built yet. It contains no
 * interactive controls, so nothing unfinished can be mistaken for a working
 * feature (spec §38).
 */
export function ModulePlaceholder({ module }: { module: AppModule }) {
  const Icon = module.icon;
  const plan = milestone(module.plannedBuild);
  return (
    <>
      <PageHeader
        eyebrow={
          <Badge tone="neutral">
            Planned · Build {plan.build} — {plan.name}
          </Badge>
        }
        title={module.title}
        description={module.description}
      />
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
            <p className="mt-1 text-sm text-ink-muted">
              This screen is delivered in Build {plan.build}. Nothing on this page processes or stores data yet.
            </p>
            {module.capabilities.length > 0 && (
              <>
                <h2 className="mt-5 text-sm font-semibold text-ink">What this screen will do</h2>
                <ul className="mt-2 space-y-1.5 text-sm text-ink-muted">
                  {module.capabilities.map((capability) => (
                    <li key={capability} className="flex gap-2">
                      <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-brand-500" />
                      {capability}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <Link
              href="/"
              className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:text-brand-800"
            >
              <ArrowLeft className="size-4" aria-hidden />
              Back to Home
            </Link>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
