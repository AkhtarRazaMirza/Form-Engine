"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Inbox } from "lucide-react";

import { Skeleton } from "~/components/ui/skeleton";
import { StatusChip } from "~/components/primitives/chip";
import {
  EmptyState,
  ErrorState,
  PageHeader,
  PageShell,
  Panel,
  PanelHeader,
} from "~/components/primitives/layout";
import { useListForms, useRecentSubmissions } from "~/hooks/api/form";
import { relativeTime } from "~/lib/date";

/**
 * A cross-form view of where responses are actually arriving. Per-form reading
 * happens in the studio; this page answers "what is coming in?".
 */
export default function ResponsesPage() {
  const { forms, isLoading, error } = useListForms();
  const { recent } = useRecentSubmissions(12);

  const withResponses = React.useMemo(
    () =>
      [...(forms ?? [])]
        .filter((form) => form.submissionCount > 0)
        .sort((a, b) => b.submissionCount - a.submissionCount),
    [forms],
  );

  const total = React.useMemo(
    () => (forms ?? []).reduce((sum, form) => sum + form.submissionCount, 0),
    [forms],
  );

  return (
    <PageShell>
      <PageHeader
        eyebrow="Form data"
        title="Responses"
        description={
          total > 0
            ? "Every form that has collected something, busiest first."
            : "Responses land here as soon as people start submitting."
        }
      />

      {error ? (
        <Panel>
          <ErrorState description="Your responses couldn't be loaded just now." />
        </Panel>
      ) : isLoading ? (
        <Panel className="overflow-hidden">
          <div className="divide-y divide-hairline">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-4 py-4">
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-44" />
                  <Skeleton className="h-3 w-28" />
                </div>
                <Skeleton className="h-6 w-10" />
              </div>
            ))}
          </div>
        </Panel>
      ) : withResponses.length === 0 ? (
        <Panel>
          <EmptyState
            icon={Inbox}
            title="Nothing collected yet"
            description="Publish a form and share its link — responses will show up here."
          />
        </Panel>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
          <Panel className="overflow-hidden">
            <PanelHeader title={`${total} total`} />
            <ul className="divide-y divide-hairline">
              {withResponses.map((form) => (
                <li key={form.id}>
                  <Link
                    href={`/dashboard/forms/${form.id}/responses`}
                    className="group flex items-center gap-4 px-4 py-3.5 transition-colors duration-[120ms] hover:bg-raised focus-visible:outline-2 focus-visible:outline-brand focus-visible:-outline-offset-2"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2.5">
                        <span className="truncate text-[15px] font-medium text-ink">
                          {form.title}
                        </span>
                        <StatusChip status={form.status} />
                      </span>
                      <span className="mt-1 block text-[13px] text-ink-4">
                        Updated {relativeTime(form.updatedAt ?? form.createdAt)}
                      </span>
                    </span>

                    <span className="flex shrink-0 items-center gap-3">
                      <span className="text-right">
                        <span className="display numeric block text-[20px] leading-none text-ink">
                          {form.submissionCount}
                        </span>
                      </span>
                      <ArrowRight className="size-4 text-ink-4 transition-transform duration-[120ms] group-hover:translate-x-0.5 group-hover:text-brand" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel className="overflow-hidden">
            <PanelHeader title="Latest activity" />
            {!recent || recent.length === 0 ? (
              <EmptyState icon={Inbox} title="Nothing recent" />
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
      )}
    </PageShell>
  );
}
