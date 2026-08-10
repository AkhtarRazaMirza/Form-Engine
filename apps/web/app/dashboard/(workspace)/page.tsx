"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Inbox, Plus, SquareStack } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import {
  EmptyState,
  ErrorState,
  PageShell,
  Panel,
  PanelHeader,
} from "~/components/primitives/layout";
import { KbdHint } from "~/components/primitives/chip";
import { ActivityChart, MetricTile } from "~/components/dashboard/activity";
import { FormRow } from "~/components/forms/form-row";
import { CreateFormDialog } from "~/components/forms/create-form-dialog";
import { useDashboardStats, useListForms, useRecentSubmissions } from "~/hooks/api/form";
import { useUser } from "~/hooks/api/auth";
import { recencyOf, relativeTime } from "~/lib/date";

export default function DashboardOverviewPage() {
  const { user } = useUser();
  const { stats, isLoading: statsLoading, error: statsError } = useDashboardStats();
  const { forms, isLoading: formsLoading } = useListForms();
  const { recent } = useRecentSubmissions(6);
  const [createOpen, setCreateOpen] = React.useState(false);

  const greeting = useGreeting();

  const recentForms = React.useMemo(
    () => [...(forms ?? [])].sort((a, b) => recencyOf(b) - recencyOf(a)).slice(0, 5),
    [forms],
  );

  const firstName = (user?.fullName ?? "").trim().split(/\s+/)[0] || null;
  const hasForms = (forms?.length ?? 0) > 0;

  // Only a real prior period justifies showing a delta.
  const delta =
    stats && (stats.responsesLast7Days > 0 || stats.responsesPrev7Days > 0)
      ? {
          value: stats.responsesLast7Days - stats.responsesPrev7Days,
          label: "vs prev 7d",
        }
      : null;

  return (
    <PageShell>
      <header className="mb-8">
        <p className="mono-label mb-2 text-ink-4">
          {greeting.stamp}
        </p>
        <h1 className="display text-[28px] leading-tight text-ink md:text-[36px]">
          {greeting.salutation}
          {firstName ? <>, <span className="text-brand">{firstName}</span></> : null}
        </h1>
        <p className="mt-2 max-w-lg text-sm leading-relaxed text-ink-3">
          {hasForms
            ? "Here's what your forms have been collecting."
            : "Build a form, share the link, and read what comes back."}
        </p>
      </header>

      {/* ── Create ─────────────────────────────────────────────── */}
      <button
        type="button"
        onClick={() => setCreateOpen(true)}
        className="group mb-8 flex w-full items-center gap-4 rounded-lg border border-hairline bg-base p-4 text-left transition-colors duration-[120ms] ease-swift hover:border-brand/30 hover:bg-raised focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2 md:p-5"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-brand text-brand-ink transition-transform duration-[160ms] ease-spring group-hover:scale-105">
          <Plus className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium text-ink">Create a new form</span>
          <span className="mt-0.5 block text-[13px] text-ink-3">
            Start from a blank canvas and add fields as you go.
          </span>
        </span>
        <KbdHint className="hidden sm:inline-flex">⌘N</KbdHint>
      </button>

      {/* ── Metrics ────────────────────────────────────────────── */}
      {statsError ? (
        <Panel className="mb-8">
          <ErrorState description="Your stats couldn't be loaded just now." />
        </Panel>
      ) : (
        <Panel className="mb-8 overflow-hidden">
          <div className="grid grid-cols-2 divide-x divide-y divide-hairline sm:grid-cols-4 sm:divide-y-0">
            {statsLoading || !stats ? (
              Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="flex flex-col gap-3 p-4">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-7 w-12" />
                </div>
              ))
            ) : (
              <>
                <MetricTile label="Forms" value={stats.totalForms} />
                <MetricTile label="Responses" value={stats.totalResponses} />
                <MetricTile
                  label="Last 7 days"
                  value={stats.responsesLast7Days}
                  delta={delta}
                />
                <MetricTile
                  label="Live forms"
                  value={(forms ?? []).filter((f) => f.status === "PUBLISHED").length}
                  hint={hasForms ? undefined : "Nothing published"}
                />
              </>
            )}
          </div>

          {stats && stats.totalResponses > 0 && (
            <div className="border-t border-hairline px-2 pb-2 pt-1">
              <ActivityChart data={stats.dailyCounts} />
            </div>
          )}
        </Panel>
      )}

      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
        {/* ── Recent forms ─────────────────────────────────────── */}
        <Panel className="overflow-hidden">
          <PanelHeader
            title="Recent forms"
            action={
              hasForms ? (
                <Link
                  href="/dashboard/forms"
                  className="mono-label flex items-center gap-1 text-ink-3 transition-colors hover:text-brand focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2"
                >
                  All forms
                  <ArrowRight className="size-3" />
                </Link>
              ) : null
            }
          />

          {formsLoading ? (
            <div className="divide-y divide-hairline">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="flex items-center gap-4 px-4 py-4">
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-3 w-56" />
                  </div>
                  <Skeleton className="h-4 w-10" />
                </div>
              ))}
            </div>
          ) : recentForms.length === 0 ? (
            <EmptyState
              icon={SquareStack}
              title="No forms yet"
              description="Your first form takes about a minute to put together."
              action={
                <Button onClick={() => setCreateOpen(true)}>
                  <Plus className="size-4" />
                  Create a form
                </Button>
              }
            />
          ) : (
            <div>
              {recentForms.map((form) => (
                <FormRow key={form.id} form={form} />
              ))}
            </div>
          )}
        </Panel>

        {/* ── Response activity ────────────────────────────────── */}
        <Panel className="overflow-hidden">
          <PanelHeader
            title="Latest responses"
            action={
              (recent?.length ?? 0) > 0 ? (
                <Link
                  href="/dashboard/responses"
                  className="mono-label flex items-center gap-1 text-ink-3 transition-colors hover:text-brand focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2"
                >
                  All
                  <ArrowRight className="size-3" />
                </Link>
              ) : null
            }
          />

          {!recent ? (
            <div className="space-y-3 p-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-9 w-full" />
              ))}
            </div>
          ) : recent.length === 0 ? (
            <EmptyState
              icon={Inbox}
              title="Nothing yet"
              description={
                hasForms
                  ? "Share a published form and responses will land here."
                  : "Responses show up once a form is live."
              }
            />
          ) : (
            <ul className="divide-y divide-hairline">
              {recent.map((item) => (
                <li key={item.id}>
                  <Link
                    href={`/dashboard/forms/${item.formId}/responses`}
                    className="flex items-center gap-3 px-4 py-3 transition-colors duration-[120ms] hover:bg-raised focus-visible:outline-2 focus-visible:outline-brand focus-visible:-outline-offset-2"
                  >
                    <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-brand" />
                    <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">
                      {item.formTitle}
                    </span>
                    <span className="mono-label shrink-0 text-ink-4">
                      {relativeTime(item.createdAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <CreateFormDialog open={createOpen} onOpenChange={setCreateOpen} />
    </PageShell>
  );
}

/**
 * Time of day is resolved after mount. Deriving it during render would make the
 * server and client disagree whenever they straddle a boundary, which React
 * reports as a hydration error.
 */
function useGreeting() {
  const [greeting, setGreeting] = React.useState<{ salutation: string; stamp: string }>({
    salutation: "Welcome back",
    stamp: "",
  });

  React.useEffect(() => {
    const now = new Date();
    const hour = now.getHours();
    const salutation =
      hour < 5 ? "Still up" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

    setGreeting({
      salutation,
      stamp: now
        .toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })
        .toUpperCase(),
    });
  }, []);

  return greeting;
}
