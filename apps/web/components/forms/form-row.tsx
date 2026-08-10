"use client";

import * as React from "react";
import Link from "next/link";
import { Inbox, Rows3 } from "lucide-react";

import { StatusChip } from "~/components/primitives/chip";
import { FormActionsMenu } from "~/components/forms/form-actions";
import { relativeTime } from "~/lib/date";
import { cn } from "~/lib/utils";

export interface FormRowData {
  id: string;
  title: string;
  description?: string | null;
  status: "DRAFT" | "PUBLISHED";
  updatedAt: Date | string | null;
  createdAt: Date | string | null;
  fieldCount: number;
  submissionCount: number;
}

/**
 * Row and card are the same component at two densities — a table would bury
 * the one thing that matters (has anyone responded yet).
 */
export function FormRow({ form, layout = "row" }: { form: FormRowData; layout?: "row" | "card" }) {
  const isCard = layout === "card";

  return (
    <div
      className={cn(
        "group relative isolate bg-base transition-colors duration-[120ms] ease-swift",
        "hover:bg-raised focus-within:bg-raised",
        isCard
          ? "flex flex-col gap-4 rounded-lg border border-hairline p-4"
          : "flex items-center gap-4 border-b border-hairline px-4 py-3.5 last:border-b-0",
      )}
    >
      <div className={cn("min-w-0", isCard ? "" : "flex-1")}>
        <div className="flex items-center gap-2.5">
          {/* Stretched link keeps the whole row clickable without nesting
              interactive elements inside an anchor. */}
          <Link
            href={`/dashboard/forms/${form.id}`}
            className="min-w-0 truncate text-[15px] font-medium text-ink outline-none before:absolute before:inset-0 before:z-0 before:content-[''] focus-visible:underline focus-visible:decoration-brand focus-visible:underline-offset-4"
          >
            {form.title}
          </Link>
          <StatusChip status={form.status} className="relative z-10 shrink-0" />
        </div>

        {form.description ? (
          <p className="mt-1 line-clamp-1 text-[13px] leading-relaxed text-ink-3">
            {form.description}
          </p>
        ) : (
          <p className="mt-1 text-[13px] text-ink-4">No description</p>
        )}
      </div>

      <div
        className={cn(
          "flex items-center gap-4",
          isCard && "mt-auto justify-between border-t border-hairline-subtle pt-3",
        )}
      >
        <div className="flex items-center gap-4">
          <Metric
            icon={Inbox}
            value={form.submissionCount}
            label={form.submissionCount === 1 ? "response" : "responses"}
            emphasise={form.submissionCount > 0}
          />
          <Metric
            icon={Rows3}
            value={form.fieldCount}
            label={form.fieldCount === 1 ? "field" : "fields"}
          />
          <span className="mono-label hidden shrink-0 text-ink-4 sm:block">
            {relativeTime(form.updatedAt ?? form.createdAt)}
          </span>
        </div>

        <div className="relative z-10 shrink-0">
          <FormActionsMenu form={form} />
        </div>
      </div>
    </div>
  );
}

function Metric({
  icon: Icon,
  value,
  label,
  emphasise = false,
}: {
  icon: React.ComponentType<{ className?: string }>;
  value: number;
  label: string;
  emphasise?: boolean;
}) {
  return (
    <span
      className="flex shrink-0 items-center gap-1.5"
      title={`${value} ${label}`}
    >
      <Icon className={cn("size-3.5", emphasise ? "text-brand" : "text-ink-4")} />
      <span className={cn("mono-label numeric", emphasise ? "text-ink-2" : "text-ink-4")}>
        {value}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
