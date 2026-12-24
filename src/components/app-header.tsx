"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { href: "/", label: "Evaluations" },
  { href: "/policies", label: "Policies" },
] as const;

export function AppHeader({ demoMode }: { demoMode: boolean }) {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-20 border-b border-rule bg-surface">
      <div className="flex h-14 items-center gap-4 px-4 sm:gap-8 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2.5 rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
        >
          {/* A lens: ring with a focus point. */}
          <span aria-hidden="true" className="grid size-6 place-items-center rounded-full border-[2.5px] border-accent">
            <span className="size-1.5 rounded-full bg-accent" />
          </span>
          <span className="text-[15px] font-semibold tracking-tight">SupportLens</span>
        </Link>

        <nav aria-label="Main" className="flex h-full items-stretch gap-1">
          {NAV.map((item) => {
            const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`relative flex items-center px-2.5 text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-3 ${
                  active ? "text-ink" : "text-ink-faint hover:text-ink"
                }`}
              >
                {item.label}
                {active && <span aria-hidden="true" className="absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-accent sm:inset-x-3" />}
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-3">
          {demoMode ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-accent/20 bg-accent-wash px-2.5 py-1 text-xs font-medium text-accent"
              title="Showing saved evaluations. Live AI evaluation is turned off on this deployment."
            >
              <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
              <span>
                Demo mode
                <span className="hidden font-normal text-accent/80 lg:inline">, saved evaluations only</span>
              </span>
            </span>
          ) : (
            <span className="hidden text-xs text-ink-faint md:inline">Live evaluation on. Synthetic conversations.</span>
          )}
        </div>
      </div>
    </header>
  );
}
