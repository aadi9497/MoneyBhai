import {
  ArrowRight,
  Circle,
  CircleCheck,
  CircleDashed,
  Cloud,
  Laptop,
  MessagesSquare,
  Plus,
  Upload,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MILESTONES } from "@/lib/build-plan";
import { demoAccountSummaries, demoScenarioCount } from "@/lib/fixtures/summary";

const KPIS = ["Income", "Expenses", "Net savings", "Savings rate"] as const;

const ACCOUNT_KIND_LABEL: Record<string, string> = {
  bank: "Bank account",
  credit_card: "Credit card",
  forex_card: "Forex card",
  savings: "Savings",
  investment: "Investments",
};

const QUICK_ACTIONS: { href: string; label: string; detail: string; icon: LucideIcon; build: number }[] = [
  { href: "/import", label: "Import statements", detail: "CSV on your device", icon: Upload, build: 1 },
  { href: "/activity", label: "Add transaction", detail: "Manual entry", icon: Plus, build: 1 },
  { href: "/ask", label: "Ask Bhai", detail: "Ask about your money", icon: MessagesSquare, build: 2 },
];

function monthLabel(key: string) {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
}

export default function HomePage() {
  const accounts = demoAccountSummaries();
  const totalRows = accounts.reduce((sum, a) => sum + a.rows, 0);
  const totalStatements = accounts.reduce((sum, a) => sum + a.statements, 0);

  return (
    <>
      <PageHeader
        eyebrow={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone="caution">Demo profile</Badge>
            <span>Sam&apos;s Finances · USD</span>
          </span>
        }
        title="Home"
        description="No month has been reconciled yet. Totals appear here once a month is reviewed and approved."
      />

      <section aria-labelledby="kpi-heading" className="mb-6">
        <h2 id="kpi-heading" className="sr-only">
          Monthly totals
        </h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {KPIS.map((label) => (
            <Card key={label} className="p-4">
              <p className="text-[13px] font-medium text-ink-muted">{label}</p>
              <p className="figure mt-2 text-2xl font-semibold text-ink-faint" aria-label={`${label}: not available yet`}>
                —
              </p>
              <p className="mt-1 text-xs text-ink-muted">After first approved month</p>
            </Card>
          ))}
        </div>
      </section>

      <section aria-labelledby="actions-heading" className="mb-6">
        <h2 id="actions-heading" className="sr-only">
          Quick actions
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {QUICK_ACTIONS.map(({ href, label, detail, icon: Icon, build }) => (
            <Link key={href} href={href} className="group rounded-[var(--radius-card)]">
              <Card className="flex items-center gap-3 p-4 transition-colors group-hover:border-brand-200">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-700 text-white">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink">{label}</span>
                  <span className="block text-[13px] text-ink-muted">{detail}</span>
                </span>
                <Badge>Build {build}</Badge>
              </Card>
            </Link>
          ))}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader>
            <div>
              <CardTitle>Synthetic demo data ready</CardTitle>
              <CardDescription className="mt-1">
                {totalStatements} statements · {totalRows} transactions · {demoScenarioCount()} edge-case scenarios.
                Fictional people and merchants only.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-line">
              {accounts.map((account) => (
                <li key={account.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-ink">
                      {account.alias} <span className="figure font-normal text-ink-muted">··{account.last4}</span>
                    </p>
                    <p className="text-[13px] text-ink-muted">
                      {ACCOUNT_KIND_LABEL[account.kind] ?? account.kind} · {account.currency}
                    </p>
                  </div>
                  <div className="text-right">
                    {account.statements > 0 ? (
                      <>
                        <p className="figure text-sm font-medium text-ink">{account.rows} rows</p>
                        <p className="text-[13px] text-ink-muted">{account.months.map(monthLabel).join(", ")} 2026</p>
                      </>
                    ) : (
                      <Badge tone="caution">No statement — coverage gap</Badge>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Build roadmap</CardTitle>
            <Link href="/more" className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:text-brand-800">
              All screens <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </CardHeader>
          <CardContent>
            <ol className="space-y-2.5">
              {MILESTONES.map((m) => {
                const StatusIcon = m.status === "done" ? CircleCheck : m.status === "in-progress" ? CircleDashed : Circle;
                return (
                  <li key={m.build} className="flex items-start gap-2.5 text-sm">
                    <StatusIcon
                      className={m.status === "done" ? "mt-0.5 size-4 text-brand-600" : "mt-0.5 size-4 text-ink-faint"}
                      aria-label={m.status === "done" ? "Done" : m.status === "in-progress" ? "In progress" : "Planned"}
                    />
                    <span className="min-w-0">
                      <span className="font-medium text-ink">
                        Build {m.build} · {m.name}
                      </span>
                      <span className="block text-[13px] text-ink-muted">{m.summary}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          </CardContent>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Where your data lives</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="flex gap-3">
            <Laptop className="mt-0.5 size-5 shrink-0 text-brand-700" aria-hidden />
            <div>
              <p className="text-sm font-medium text-ink">On your device</p>
              <p className="mt-1 text-sm text-ink-muted">
                Original statements, file reading and OCR, import drafts, downloaded workbooks, reports and backups.
                Original files are not uploaded.
              </p>
            </div>
          </div>
          <div className="flex gap-3">
            <Cloud className="mt-0.5 size-5 shrink-0 text-brand-700" aria-hidden />
            <div>
              <p className="text-sm font-medium text-ink">In your private cloud workspace (from Build 3)</p>
              <p className="mt-1 text-sm text-ink-muted">
                Only structured records you approve — transactions, rules, shared expenses, bills and reminders — so
                your devices stay in sync. These are still sensitive and are protected accordingly.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </>
  );
}
