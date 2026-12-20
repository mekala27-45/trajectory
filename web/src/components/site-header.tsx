import Link from "next/link";

import { ThemeToggle } from "./theme-toggle";

const NAV = [
  { href: "/", label: "Leaderboard" },
  { href: "/reliability/", label: "Reliability" },
  { href: "/agents/", label: "Agent map" },
  { href: "/failures/", label: "Failure modes" },
  { href: "/guide/", label: "Guide" },
] as const;

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-page/95 backdrop-blur">
      <div className="mx-auto flex w-full max-w-[1280px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 sm:flex-nowrap sm:px-6">
        <Link href="/" className="group mr-auto flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="h-[11px] w-[11px] shrink-0 rounded-[2px] bg-accent" />
          <span className="font-display text-[19px] font-medium tracking-[-0.01em] group-hover:text-accent">
            trajectory
          </span>
          <span className="hidden truncate pl-1 text-xs text-dim lg:inline">
            evaluation harness for coding agents
          </span>
        </Link>
        <nav
          aria-label="Sections"
          className="order-last flex w-full items-center justify-between sm:order-none sm:ml-auto sm:w-auto sm:gap-1"
        >
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md px-0.5 py-1 text-[11px] sm:px-2 sm:text-[13px] text-muted hover:bg-hover hover:text-fg"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <ThemeToggle />
      </div>
    </header>
  );
}
