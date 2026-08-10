import * as React from "react";
import { cn } from "~/lib/utils";

/**
 * Page scaffolding. Consistent max width and rhythm across every workspace
 * screen, so nothing has to re-invent its own padding.
 */
export function PageShell({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("mx-auto w-full max-w-[1180px] px-5 py-8 md:px-8 md:py-10", className)}>
      {children}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("mb-8 flex flex-wrap items-end justify-between gap-4", className)}>
      <div className="min-w-0">
        {eyebrow && <div className="mono-label mb-2 text-ink-4">{eyebrow}</div>}
        <h1 className="display text-[26px] leading-tight text-ink md:text-[32px]">{title}</h1>
        {description && (
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-3">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Hairline-bordered panel. Elevation is drawn, not shadowed. */
export function Panel({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("rounded-lg border border-hairline bg-base", className)}
      {...props}
    >
      {children}
    </div>
  );
}

export function PanelHeader({
  title,
  description,
  action,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-11 flex-col justify-center sm:flex-row sm:items-center justify-between gap-2 border-b border-hairline px-4 py-2.5",
        className,
      )}
    >
      <div>
        <span className="mono-label text-ink-4">{title}</span>
        {description && (
          <p className="mt-0.5 text-[12px] font-sans normal-case text-ink-3">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}

/**
 * Empty states are a designed surface here, not an afterthought — every list in
 * the app has a real one.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center px-6 py-14 text-center",
        className,
      )}
    >
      {Icon && (
        <div className="mb-4 flex size-11 items-center justify-center rounded-lg border border-hairline-subtle bg-raised">
          <Icon className="size-5 text-ink-4" />
        </div>
      )}
      <p className="text-[15px] font-medium text-ink">{title}</p>
      {description && (
        <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-ink-3">{description}</p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Inline error surface for failed queries. */
export function ErrorState({
  title = "Couldn't load this",
  description,
  action,
  className,
}: {
  title?: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-14 text-center", className)}>
      <div className="mb-4 flex size-11 items-center justify-center rounded-lg border border-danger/25 bg-danger/10">
        <span aria-hidden className="size-2 rounded-full bg-danger" />
      </div>
      <p className="text-[15px] font-medium text-ink">{title}</p>
      {description && (
        <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-ink-3">{description}</p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
