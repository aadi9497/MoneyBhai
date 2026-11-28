"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/logo";
import { isActiveHref, sidebarGroups } from "@/lib/navigation";
import { cn } from "@/lib/utils";

export function Sidebar() {
  const pathname = usePathname();
  return (
    <aside
      className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col overflow-y-auto bg-charcoal-900 text-charcoal-300 lg:flex"
      aria-label="Primary"
    >
      <div className="px-5 pb-4 pt-6">
        <Link href="/" className="inline-flex rounded-lg" aria-label="MoneyBhai home">
          <Logo inverted />
        </Link>
      </div>
      <nav className="flex-1 space-y-6 px-3 pb-6" aria-label="Main navigation">
        {sidebarGroups().map(({ group, label, modules }) => (
          <div key={group}>
            <p className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-charcoal-300/70">
              {label}
            </p>
            <ul className="space-y-0.5">
              {modules.map((module) => {
                const active = isActiveHref(module.href, pathname);
                const Icon = module.icon;
                return (
                  <li key={module.id}>
                    <Link
                      href={module.href}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
                        active
                          ? "bg-brand-500/15 font-medium text-white"
                          : "hover:bg-charcoal-800 hover:text-white",
                      )}
                    >
                      <Icon className={cn("size-4", active ? "text-brand-300" : "text-charcoal-300")} aria-hidden />
                      <span className="flex-1">{module.title}</span>
                      {module.plannedBuild > 0 && (
                        <span className="text-[10px] font-medium text-charcoal-300/60" title={`Planned for Build ${module.plannedBuild}`}>
                          B{module.plannedBuild}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className="border-t border-charcoal-800 px-5 py-4 text-xs leading-relaxed text-charcoal-300/80">
        Your Money. Your Clarity.
        <br />
        Your MoneyBhai.
      </div>
    </aside>
  );
}
