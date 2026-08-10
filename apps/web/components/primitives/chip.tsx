import * as React from "react";
import { cn } from "~/lib/utils";

export type FormStatus = "DRAFT" | "PUBLISHED" | "CLOSED";

/**
 * The signature small-type element: mono, uppercase, wide tracking. Used for
 * field types, counts, timestamps and any inert metadata.
 */
export function Chip({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "mono-label inline-flex items-center gap-1.5 rounded-sm border border-hairline-subtle",
        "bg-base px-1.5 py-0.5 text-ink-3 [&>svg]:size-3",
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

const STATUS_COPY: Record<FormStatus, { label: string; dot: string; text: string; ring: string }> = {
  // Lime signals "live and collecting" — the one state worth celebrating.
  PUBLISHED: { label: "Live", dot: "bg-brand", text: "text-brand", ring: "border-brand/25 bg-brand/8" },
  DRAFT: { label: "Draft", dot: "bg-ink-4", text: "text-ink-3", ring: "border-hairline-subtle bg-base" },
  CLOSED: { label: "Closed", dot: "bg-warning", text: "text-warning", ring: "border-warning/25 bg-warning/8" },
};

export function StatusChip({
  status,
  className,
  showDot = true,
}: {
  status: FormStatus;
  className?: string;
  showDot?: boolean;
}) {
  const copy = STATUS_COPY[status] ?? STATUS_COPY.DRAFT;

  return (
    <span
      className={cn(
        "mono-label inline-flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5",
        copy.ring,
        copy.text,
        className,
      )}
    >
      {showDot && (
        <span aria-hidden className={cn("size-1.5 rounded-full", copy.dot)} />
      )}
      {copy.label}
    </span>
  );
}

export function statusLabel(status: FormStatus): string {
  return (STATUS_COPY[status] ?? STATUS_COPY.DRAFT).label;
}

/** Inline keyboard hint, e.g. ⌘K in the command trigger. */
export function KbdHint({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "mono-label inline-flex h-5 min-w-5 items-center justify-center rounded-sm",
        "border border-hairline-subtle bg-inset px-1 text-ink-4",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
