"use client";

import * as React from "react";
import { Download, Inbox, Search } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { EmptyState, Panel } from "~/components/primitives/layout";
import { absoluteTime, relativeTime, toDate } from "~/lib/date";
import { byFieldIndex, fieldTypeMeta } from "~/lib/field-types";

import { downloadCsv, safeFilename, toCsv, isAnswerSafe } from "~/lib/csv";
import { cn } from "~/lib/utils";

export interface ResponseField {
  id: string;
  label: string;
  type: string;
  isRequired: boolean;
  index: string;
}

export interface ResponseRecord {
  id: string;
  createdAt: Date | string | null;
  values: { formFieldId: string; value: string; type?: string }[] | null;
}

export { isAnswerSafe, CONFIRMED_SAFE_TYPES } from "~/lib/csv";

/**
 * Master–detail rather than a grid. A submission is a set of answers to read,
 * not a row to scan across.
 */
export function ResponsesExplorer({
  formTitle,
  fields,
  submissions,
  isLoading,
}: {
  formTitle: string;
  fields: ResponseField[];
  submissions: ResponseRecord[];
  isLoading: boolean;
}) {
  const [query, setQuery] = React.useState("");
  const [activeId, setActiveId] = React.useState<string | null>(null);

  const orderedFields = React.useMemo(() => [...fields].sort(byFieldIndex), [fields]);
  const fieldById = React.useMemo(
    () => new Map(orderedFields.map((field) => [field.id, field])),
    [orderedFields],
  );

  const visible = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return submissions;
    return submissions.filter((submission) =>
      (submission.values ?? []).some((item) => {
        const field = fieldById.get(item.formFieldId);
        // Fail-closed: never index unknown, legacy, or sensitive answers in search
        if (!isAnswerSafe(item, field?.type)) return false;
        return item.value.toLowerCase().includes(needle);
      }),
    );
  }, [submissions, query, fieldById]);

  // Keep a selection in view as filters change, without fighting the user.
  React.useEffect(() => {
    if (visible.length === 0) {
      setActiveId(null);
      return;
    }
    if (!activeId || !visible.some((item) => item.id === activeId)) {
      setActiveId(visible[0]!.id);
    }
  }, [visible, activeId]);

  const active = visible.find((item) => item.id === activeId) ?? null;

  // Submissions arrive newest-first, so the oldest is #1.
  const ordinalById = React.useMemo(() => {
    const map = new Map<string, number>();
    submissions.forEach((submission, position) => {
      map.set(submission.id, submissions.length - position);
    });
    return map;
  }, [submissions]);

  const exportCsv = () => {
    // PASSWORD-type answers must NEVER be included in CSV exports
    const exportableFields = orderedFields.filter((field) => field.type !== "PASSWORD");
    const headers = ["Submitted at", ...exportableFields.map((field) => field.label)];
    const fieldTypes = ["DATETIME", ...exportableFields.map((field) => field.type)];

    const rows = submissions.map((submission) => {
      const map = new Map(
        (submission.values ?? []).map((item) => [item.formFieldId, item]),
      );
      return [
        toDate(submission.createdAt)?.toISOString() ?? "",
        ...exportableFields.map((field) => {
          const item = map.get(field.id);
          if (!item) return "";
          // Fail-closed: only export if explicitly verified safe by snapshot
          if (!isAnswerSafe(item, field.type)) return "";
          return item.value;
        }),
      ];
    });

    downloadCsv(`${safeFilename(formTitle)}-responses`, toCsv(headers, rows, fieldTypes));
  };

  if (isLoading) {
    return (
      <Panel className="overflow-hidden">
        <div className="grid lg:grid-cols-[320px_1fr]">
          <div className="space-y-2 border-hairline p-3 lg:border-r">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-md" />
            ))}
          </div>
          <div className="hidden p-6 lg:block">
            <Skeleton className="h-5 w-40" />
            <div className="mt-6 space-y-5">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="space-y-2">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-5 w-64" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </Panel>
    );
  }

  if (submissions.length === 0) {
    return (
      <Panel>
        <EmptyState
          icon={Inbox}
          title="No responses yet"
          description="Once someone submits this form, their answers will appear here."
        />
      </Panel>
    );
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-72">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-4"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search answers"
            aria-label="Search answers"
            className="pl-8"
          />
        </div>

        <span className="mono-label numeric text-ink-4">
          {visible.length === submissions.length
            ? `${submissions.length} total`
            : `${visible.length} of ${submissions.length}`}
        </span>

        <Button variant="outline" size="sm" onClick={exportCsv} className="ml-auto">
          <Download className="size-3.5" />
          Export CSV
        </Button>
      </div>

      <Panel className="overflow-hidden">
        <div className="grid lg:grid-cols-[320px_1fr]">
          {/* ── List ─────────────────────────────────────────────── */}
          <ul
            className="max-h-[560px] overflow-y-auto border-hairline lg:border-r"
            aria-label="Responses"
          >
            {visible.length === 0 ? (
              <li className="px-4 py-10 text-center text-sm text-ink-3">
                Nothing matches “{query.trim()}”.
              </li>
            ) : (
              visible.map((submission) => {
                const preview = firstAnswer(submission, orderedFields);
                const isActive = submission.id === activeId;

                return (
                  <li key={submission.id}>
                    <button
                      type="button"
                      onClick={() => setActiveId(submission.id)}
                      aria-current={isActive ? "true" : undefined}
                      className={cn(
                        "relative flex w-full flex-col gap-1 border-b border-hairline px-4 py-3 text-left",
                        "transition-colors duration-[120ms] ease-swift",
                        "focus-visible:outline-2 focus-visible:outline-brand focus-visible:-outline-offset-2",
                        isActive ? "bg-brand-wash" : "hover:bg-raised",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "absolute left-0 top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r-full bg-brand transition-opacity",
                          isActive ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <span className="flex items-center justify-between gap-2">
                        <span className="mono-label numeric text-ink-4">
                          #{ordinalById.get(submission.id)}
                        </span>
                        <span className="mono-label text-ink-4">
                          {relativeTime(submission.createdAt)}
                        </span>
                      </span>
                      <span
                        className={cn(
                          "truncate text-[13px]",
                          preview ? "text-ink-2" : "text-ink-4 italic",
                        )}
                      >
                        {preview ?? "No answers recorded"}
                      </span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          {/* ── Detail ───────────────────────────────────────────── */}
          <div className="min-w-0">
            {active ? (
              <ResponseDetail
                submission={active}
                orderedFields={orderedFields}
                fieldById={fieldById}
              />
            ) : (
              <div className="flex h-full items-center justify-center p-10">
                <p className="text-sm text-ink-4">Select a response to read it.</p>
              </div>
            )}
          </div>
        </div>
      </Panel>
    </>
  );
}

function ResponseDetail({
  submission,
  orderedFields,
  fieldById,
}: {
  submission: ResponseRecord;
  orderedFields: ResponseField[];
  fieldById: Map<string, ResponseField>;
}) {
  const answers = new Map(
    (submission.values ?? []).map((item) => [item.formFieldId, item]),
  );

  // A field deleted after this response was collected leaves an answer with no
  // label anywhere in the system. Showing it as orphaned beats dropping it.
  const orphans = (submission.values ?? []).filter((item) => !fieldById.has(item.formFieldId));

  return (
    <article className="p-5 md:p-6">
      <header className="mb-6 border-b border-hairline pb-4">
        <p className="mono-label text-ink-4">Submitted</p>
        <p className="mt-1 text-[15px] text-ink">{absoluteTime(submission.createdAt)}</p>
      </header>

      <dl className="space-y-5">
        {orderedFields.map((field) => {
          const item = answers.get(field.id);
          const meta = fieldTypeMeta(field.type);
          const safe = item ? isAnswerSafe(item, field.type) : false;

          return (
            <div key={field.id}>
              <dt className="mono-label mb-1.5 flex items-center gap-1.5 text-ink-4">
                <meta.icon className="size-3" />
                {field.label}
              </dt>
              <dd
                className={cn(
                  "text-[15px] leading-relaxed break-words",
                  item ? "text-ink" : "text-ink-4 italic",
                )}
              >
                {item
                  ? safe
                    ? formatAnswer(field.type, item.value)
                    : "••••••••"
                  : "No answer"}
              </dd>
            </div>
          );
        })}

        {orphans.map((item) => {
          const safe = isAnswerSafe(item, undefined);

          return (
            <div key={item.formFieldId}>
              <dt className="mono-label mb-1.5 text-warning">Removed field</dt>
              <dd className="text-[15px] leading-relaxed break-words text-ink-2">
                {safe ? item.value : "••••••••"}
              </dd>
            </div>
          );
        })}
      </dl>
    </article>
  );
}

function formatAnswer(type: string, value: string): string {
  if (type === "YES_NO") {
    if (value === "yes") return "Yes";
    if (value === "no") return "No";
  }
  // Never echo a submitted secret back into the dashboard in plain text.
  if (type === "PASSWORD" || value === "••••••••") return "••••••••";
  return value;
}

function firstAnswer(submission: ResponseRecord, orderedFields: ResponseField[]): string | null {
  const answers = new Map(
    (submission.values ?? []).map((item) => [item.formFieldId, item]),
  );
  for (const field of orderedFields) {
    if (field.type === "PASSWORD") continue;
    const item = answers.get(field.id);
    if (!item) continue;
    // Fail-closed: only preview answers with verified non-sensitive snapshot
    if (!isAnswerSafe(item, field.type)) continue;
    return formatAnswer(field.type, item.value);
  }
  return null;
}
