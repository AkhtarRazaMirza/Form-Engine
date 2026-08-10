"use client";

import { use } from "react";
import Link from "next/link";
import { ArrowLeft, ExternalLink, PenLine } from "lucide-react";

import { Button } from "~/components/ui/button";
import { StatusChip } from "~/components/primitives/chip";
import { ErrorState, PageShell } from "~/components/primitives/layout";
import { ResponsesExplorer } from "~/components/responses/responses-explorer";
import { useGetFields, useGetForm, useGetFormSubmissions } from "~/hooks/api/form";
import { shortDate } from "~/lib/date";

export default function FormResponsesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: formId } = use(params);

  const { form, isLoading: formLoading, error: formError } = useGetForm(formId);
  const { fields, isLoading: fieldsLoading } = useGetFields(formId);
  const {
    submissions,
    isLoading: submissionsLoading,
    error: submissionsError,
  } = useGetFormSubmissions(formId);

  if (formError || (!formLoading && !form)) {
    return (
      <div className="flex h-dvh items-center justify-center">
        <ErrorState
          title="Form not found"
          description="It may have been deleted, or the link is wrong."
          action={
            <Button variant="outline" asChild>
              <Link href="/dashboard/forms">Back to forms</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const list = submissions ?? [];
  // getFormSubmissions is ordered created_at DESC.
  const newest = list.length > 0 ? list[0]!.createdAt : null;
  const oldest = list.length > 0 ? list[list.length - 1]!.createdAt : null;

  return (
    <div className="h-dvh overflow-y-auto">
      <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-hairline bg-base/95 px-3 backdrop-blur-sm">
        <Button variant="ghost" size="icon-sm" asChild>
          <Link href="/dashboard/forms" aria-label="Back to forms">
            <ArrowLeft className="size-4" />
          </Link>
        </Button>

        <span className="min-w-0 flex-1 truncate px-1 text-[15px] font-medium text-ink">
          {form?.title ?? "…"}
        </span>

        {form && <StatusChip status={form.status} />}

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button variant="ghost" size="sm" asChild>
            <Link href={`/dashboard/forms/${formId}`}>
              <PenLine className="size-3.5" />
              <span className="hidden sm:inline">Edit</span>
            </Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a href={`/form/${formId}`} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="size-3.5" />
              <span className="hidden sm:inline">Open form</span>
            </a>
          </Button>
        </div>
      </header>

      <PageShell>
        <header className="mb-6">
          <p className="mono-label mb-2 text-ink-4">Responses</p>
          <h1 className="display text-[28px] leading-tight text-ink md:text-[32px]">
            <span className="numeric">{list.length}</span>{" "}
            <span className="text-ink-3">{list.length === 1 ? "response" : "responses"}</span>
          </h1>
          {list.length > 1 && (
            <p className="mt-2 text-sm text-ink-3">
              {shortDate(oldest)} — {shortDate(newest)}
            </p>
          )}
        </header>

        {submissionsError ? (
          <ErrorState description="These responses couldn't be loaded just now." />
        ) : (
          <ResponsesExplorer
            formTitle={form?.title ?? "form"}
            fields={fields ?? []}
            submissions={list}
            isLoading={submissionsLoading || fieldsLoading}
          />
        )}
      </PageShell>
    </div>
  );
}
