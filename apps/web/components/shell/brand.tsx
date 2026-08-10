import * as React from "react";
import { cn } from "~/lib/utils";

export const PRODUCT_NAME = "Fieldwork";

/**
 * The mark reads as stacked form fields, with the active row picked out in
 * lime — the same "current selection" language used in the builder canvas.
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      className={cn("size-6", className)}
    >
      <rect
        x="0.75"
        y="0.75"
        width="22.5"
        height="22.5"
        rx="5.25"
        className="fill-raised stroke-hairline-strong"
        strokeWidth="1.5"
      />
      <rect x="6" y="7" width="12" height="2.5" rx="1.25" className="fill-brand" />
      <rect x="6" y="11.75" width="9" height="2.5" rx="1.25" className="fill-ink-4" />
      <rect x="6" y="16.5" width="5.5" height="2.5" rx="1.25" className="fill-ink-4" />
    </svg>
  );
}

export function Wordmark({
  className,
  markClassName,
}: {
  className?: string;
  markClassName?: string;
}) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <BrandMark className={markClassName} />
      <span className="font-mono text-[13px] font-medium tracking-[0.14em] text-ink uppercase">
        {PRODUCT_NAME}
      </span>
    </span>
  );
}

/** Initials avatar. `profileImageUrl` is never written by the backend, so this
 *  is the real identity surface rather than a fallback. */
export function InitialsAvatar({
  name,
  className,
}: {
  name?: string | null;
  className?: string;
}) {
  const initials = React.useMemo(() => {
    const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "—";
    if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
    return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
  }, [name]);

  return (
    <span
      aria-hidden
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-md border border-hairline",
        "bg-raised font-mono text-[10px] font-medium tracking-wider text-ink-2",
        className,
      )}
    >
      {initials}
    </span>
  );
}
