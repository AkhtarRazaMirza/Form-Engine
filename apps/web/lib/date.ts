import { format, formatDistanceToNowStrict, isToday, isYesterday } from "date-fns";

/**
 * tRPC here runs without a transformer, so values typed as `Date` arrive over
 * the wire as ISO strings. Everything that renders a timestamp must go through
 * this — calling `.toLocaleDateString()` on a raw API value type-checks and
 * then throws at runtime.
 */
export function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "just now", "4m ago", "3d ago" — compact enough for list rows. */
export function relativeTime(value: Date | string | null | undefined): string {
  const date = toDate(value);
  if (!date) return "—";

  const seconds = (Date.now() - date.getTime()) / 1000;
  if (seconds < 45) return "just now";

  return `${formatDistanceToNowStrict(date)
    .replace(" seconds", "s")
    .replace(" second", "s")
    .replace(" minutes", "m")
    .replace(" minute", "m")
    .replace(" hours", "h")
    .replace(" hour", "h")
    .replace(" days", "d")
    .replace(" day", "d")
    .replace(" months", "mo")
    .replace(" month", "mo")
    .replace(" years", "y")
    .replace(" year", "y")} ago`;
}

/** "Today, 14:32" / "Yesterday, 09:04" / "12 Mar 2026, 09:04" */
export function absoluteTime(value: Date | string | null | undefined): string {
  const date = toDate(value);
  if (!date) return "—";

  if (isToday(date)) return `Today, ${format(date, "HH:mm")}`;
  if (isYesterday(date)) return `Yesterday, ${format(date, "HH:mm")}`;
  return format(date, "d MMM yyyy, HH:mm");
}

export function shortDate(value: Date | string | null | undefined): string {
  const date = toDate(value);
  return date ? format(date, "d MMM yyyy") : "—";
}

/** Sort key that tolerates nulls, newest first. */
export function recencyOf(form: { updatedAt?: Date | string | null; createdAt?: Date | string | null }): number {
  const date = toDate(form.updatedAt) ?? toDate(form.createdAt);
  return date ? date.getTime() : 0;
}
