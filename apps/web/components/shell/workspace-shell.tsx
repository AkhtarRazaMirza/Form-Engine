"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Plus, Search } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { BrandMark, PRODUCT_NAME, Wordmark } from "~/components/shell/brand";
import { CommandBar } from "~/components/shell/command-bar";
import { NAV_ITEMS, isNavItemActive } from "~/components/shell/nav-items";
import { UserMenu } from "~/components/shell/user-menu";
import { KbdHint } from "~/components/primitives/chip";
import { CreateFormDialog } from "~/components/forms/create-form-dialog";
import { useUser } from "~/hooks/api/auth";
import { cn } from "~/lib/utils";

const RAIL_WIDE = 248;
const RAIL_ICON = 64;

/**
 * Three deliberate layouts rather than one that degrades:
 *   ≥1024px  full rail with labels
 *   768px    icon rail, tooltip-labelled
 *   <768px   top bar + bottom tab bar, thumb-reachable
 */
export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, isSignedOut, isLoading } = useUser();

  const [commandOpen, setCommandOpen] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);

  // The API cookie is httpOnly on a different origin, so a real session check
  // can only happen here, against the query result.
  React.useEffect(() => {
    if (isSignedOut) router.replace("/login");
  }, [isSignedOut, router]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
      if (mod && event.key.toLowerCase() === "n") {
        event.preventDefault();
        setCreateOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (isLoading || (!user && !isSignedOut)) {
    return <ShellSkeleton />;
  }

  if (isSignedOut) {
    return <ShellSkeleton />;
  }

  return (
    <div className="min-h-dvh bg-void">
      {/* ── Desktop / tablet rail ─────────────────────────────────── */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-hairline bg-base",
          "md:flex lg:hidden",
        )}
        style={{ width: RAIL_ICON }}
        data-rail="icon"
      >
        <RailContent
          collapsed
          pathname={pathname}
          onCommand={() => setCommandOpen(true)}
          onCreate={() => setCreateOpen(true)}
        />
      </aside>

      <aside
        className="fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-hairline bg-base lg:flex"
        style={{ width: RAIL_WIDE }}
        data-rail="wide"
      >
        <RailContent
          pathname={pathname}
          onCommand={() => setCommandOpen(true)}
          onCreate={() => setCreateOpen(true)}
        />
      </aside>

      {/* ── Mobile top bar ────────────────────────────────────────── */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-hairline bg-base/95 px-4 backdrop-blur-sm md:hidden">
        <Link
          href="/dashboard"
          className="flex items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2"
          aria-label={`${PRODUCT_NAME} home`}
        >
          <BrandMark className="size-6" />
          <span className="font-mono text-[12px] font-medium tracking-[0.14em] text-ink uppercase">
            {PRODUCT_NAME}
          </span>
        </Link>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setCommandOpen(true)}
            aria-label="Search"
            className="size-11"
          >
            <Search className="size-[18px]" />
          </Button>
          <UserMenu collapsed />
        </div>
      </header>

      {/* ── Content ───────────────────────────────────────────────── */}
      <main
        className="min-h-dvh pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0"
        style={{ paddingLeft: 0 }}
      >
        <div className="md:pl-16 lg:pl-[248px]">{children}</div>
      </main>

      {/* ── Mobile bottom tabs ────────────────────────────────────── */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-hairline bg-base/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm md:hidden"
      >
        <ul className="grid grid-cols-5">
          {NAV_ITEMS.slice(0, 2).map((item) => (
            <MobileTab key={item.href} item={item} pathname={pathname} />
          ))}

          <li className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              aria-label="Create a new form"
              className={cn(
                "-mt-4 flex size-12 items-center justify-center rounded-lg border border-brand/30",
                "bg-brand text-brand-ink transition-transform duration-[120ms] ease-swift",
                "active:scale-95 focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
              )}
            >
              <Plus className="size-5" />
            </button>
          </li>

          {NAV_ITEMS.slice(2).map((item) => (
            <MobileTab key={item.href} item={item} pathname={pathname} />
          ))}
        </ul>
      </nav>

      <CommandBar
        open={commandOpen}
        onOpenChange={setCommandOpen}
        onCreateForm={() => setCreateOpen(true)}
      />
      <CreateFormDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}

function RailContent({
  collapsed = false,
  pathname,
  onCommand,
  onCreate,
}: {
  collapsed?: boolean;
  pathname: string;
  onCommand: () => void;
  onCreate: () => void;
}) {
  return (
    <>
      <div
        className={cn(
          "flex h-14 shrink-0 items-center border-b border-hairline",
          collapsed ? "justify-center px-0" : "px-4",
        )}
      >
        <Link
          href="/dashboard"
          className="flex items-center rounded-md focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2"
          aria-label={`${PRODUCT_NAME} home`}
        >
          {collapsed ? <BrandMark /> : <Wordmark />}
        </Link>
      </div>

      <div className={cn("shrink-0 py-3", collapsed ? "px-2" : "px-3")}>
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon"
                onClick={onCreate}
                aria-label="Create a new form"
                className="w-full"
              >
                <Plus className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">New form · ⌘N</TooltipContent>
          </Tooltip>
        ) : (
          <Button onClick={onCreate} className="w-full justify-start gap-2">
            <Plus className="size-4" />
            New form
            <KbdHint className="ml-auto border-brand-ink/20 bg-brand-ink/10 text-brand-ink/70">
              ⌘N
            </KbdHint>
          </Button>
        )}
      </div>

      <div className={cn("shrink-0 pb-3", collapsed ? "px-2" : "px-3")}>
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                onClick={onCommand}
                aria-label="Open command menu"
                className="w-full"
              >
                <Search className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Search · ⌘K</TooltipContent>
          </Tooltip>
        ) : (
          <button
            type="button"
            onClick={onCommand}
            className={cn(
              "flex h-9 w-full items-center gap-2 rounded-md border border-hairline bg-inset px-2.5",
              "text-[13px] text-ink-4 transition-colors duration-[120ms] ease-swift",
              "hover:border-hairline-strong hover:text-ink-3",
              "focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
            )}
          >
            <Search className="size-3.5" />
            Search
            <KbdHint className="ml-auto">⌘K</KbdHint>
          </button>
        )}
      </div>

      <nav aria-label="Primary" className={cn("flex-1 overflow-y-auto", collapsed ? "px-2" : "px-3")}>
        <ul className="space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const active = isNavItemActive(item, pathname);
            const link = (
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group relative flex items-center rounded-md text-[13px] font-medium",
                  "transition-colors duration-[120ms] ease-swift",
                  "focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
                  collapsed ? "h-10 w-full justify-center" : "h-9 gap-2.5 px-2.5",
                  active
                    ? "bg-raised text-ink"
                    : "text-ink-3 hover:bg-raised/60 hover:text-ink-2",
                )}
              >
                {/* The lime tick is the only place the accent appears in nav —
                    it means "you are here", nothing else. */}
                <span
                  aria-hidden
                  className={cn(
                    "absolute left-0 h-4 w-0.5 rounded-r-full bg-brand transition-opacity duration-[120ms]",
                    collapsed ? "-left-2" : "-left-3",
                    active ? "opacity-100" : "opacity-0",
                  )}
                />
                <item.icon className={cn("size-4 shrink-0", active && "text-brand")} />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </Link>
            );

            return (
              <li key={item.href}>
                {collapsed ? (
                  <Tooltip>
                    <TooltipTrigger asChild>{link}</TooltipTrigger>
                    <TooltipContent side="right">{item.label}</TooltipContent>
                  </Tooltip>
                ) : (
                  link
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      <div className={cn("shrink-0 border-t border-hairline p-2", collapsed && "px-2")}>
        <UserMenu collapsed={collapsed} />
      </div>
    </>
  );
}

function MobileTab({
  item,
  pathname,
}: {
  item: (typeof NAV_ITEMS)[number];
  pathname: string;
}) {
  const active = isNavItemActive(item, pathname);
  return (
    <li>
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-16 flex-col items-center justify-center gap-1 text-[10px] font-medium",
          "transition-colors duration-[120ms] ease-swift",
          "focus-visible:outline-2 focus-visible:outline-brand focus-visible:-outline-offset-2",
          active ? "text-brand" : "text-ink-4",
        )}
      >
        <item.icon className="size-[18px]" />
        <span className="tracking-wide">{item.label}</span>
      </Link>
    </li>
  );
}

function ShellSkeleton() {
  return (
    <div className="min-h-dvh bg-void">
      <div className="fixed inset-y-0 left-0 hidden border-r border-hairline bg-base md:block md:w-16 lg:w-[248px]" />
      <div className="flex min-h-dvh items-center justify-center md:pl-16 lg:pl-[248px]">
        <div className="flex items-center gap-2.5 text-ink-4">
          <span className="size-1.5 animate-pulse rounded-full bg-brand" />
          <span className="mono-label">Loading workspace</span>
        </div>
      </div>
    </div>
  );
}
