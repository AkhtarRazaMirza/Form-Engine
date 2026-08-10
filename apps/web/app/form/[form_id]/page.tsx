"use client";

import * as React from "react";
import { use } from "react";
import { useForm } from "react-hook-form";
import { CheckCircle2, FileQuestion, Loader2, Lock } from "lucide-react";

import { Button } from "~/components/ui/button";
import { BrandMark, PRODUCT_NAME } from "~/components/shell/brand";
import { QuestionBlock, type PublicField } from "~/components/public-form/question-block";
import { useGetForm, useSubmitForm } from "~/hooks/api/form";
import { byFieldIndex } from "~/lib/field-types";
import { mapActionError } from "~/lib/errors";
import { absoluteTime } from "~/lib/date";

export default function PublicFormPage({ params }: { params: Promise<{ form_id: string }> }) {
  const { form_id: formId } = use(params);

  const { form, isLoading } = useGetForm(formId);
  const { submitFormAsync } = useSubmitForm();

  const [submittedAt, setSubmittedAt] = React.useState<Date | null>(null);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<Record<string, string>>({ mode: "onBlur" });

  const fields = React.useMemo<PublicField[]>(
    () => [...(form?.fields ?? [])].sort(byFieldIndex) as PublicField[],
    [form?.fields],
  );

  const answers = watch();

  // Progress tracks required questions when there are any, otherwise overall
  // completion — either way it reflects real answers, never elapsed steps.
  const progress = React.useMemo(() => {
    const tracked = fields.filter((field) => field.isRequired);
    const pool = tracked.length > 0 ? tracked : fields;
    if (pool.length === 0) return 0;
    const done = pool.filter((field) => {
      const value = answers[field.id];
      return value !== undefined && value !== "";
    }).length;
    return Math.round((done / pool.length) * 100);
  }, [fields, answers]);

  const onSubmit = handleSubmit(
    async (data) => {
      setSubmitError(null);

      const values = fields
        .filter((field) => data[field.id] !== undefined && data[field.id] !== "")
        .map((field) => ({ formFieldId: field.id, value: String(data[field.id]) }));

      // submitForm requires at least one value. Without this guard an
      // all-optional form fails server-side with nothing shown to the person
      // filling it in.
      if (values.length === 0) {
        setSubmitError("Answer at least one question before submitting.");
        return;
      }

      try {
        await submitFormAsync({ formId, values });
        setSubmittedAt(new Date());
      } catch (error) {
        setSubmitError(mapActionError(error, "Your response couldn't be sent. Please try again."));
      }
    },
    // Move focus to the first problem so keyboard and screen-reader users are
    // not stranded at the bottom of a long form.
    (invalid) => {
      const firstError = Object.keys(invalid)[0];
      if (firstError) document.getElementById(`field-${firstError}`)?.focus();
    },
  );

  if (isLoading) {
    return (
      <PublicFrame>
        <div className="flex min-h-[60vh] items-center justify-center">
          <span className="flex items-center gap-2.5 text-ink-4">
            <Loader2 className="size-4 animate-spin" />
            <span className="mono-label">Loading</span>
          </span>
        </div>
      </PublicFrame>
    );
  }

  if (!form) {
    return (
      <PublicFrame>
        <StatusPanel
          icon={FileQuestion}
          title="Form not found"
          description="This link may be wrong, or the form may have been deleted."
        />
      </PublicFrame>
    );
  }

  if (form.status !== "PUBLISHED") {
    return (
      <PublicFrame>
        <StatusPanel
          icon={Lock}
          title="Not accepting responses"
          description="This form isn't published yet. Check back later, or contact whoever shared the link."
        />
      </PublicFrame>
    );
  }

  if (submittedAt) {
    return (
      <PublicFrame>
        <div className="mx-auto max-w-lg py-16 text-center md:py-24">
          <div className="mx-auto mb-6 flex size-14 items-center justify-center rounded-lg border border-brand/30 bg-brand-wash">
            <CheckCircle2 className="size-7 text-brand" />
          </div>
          <h1 className="display text-[32px] leading-tight text-ink md:text-[40px]">
            Response received
          </h1>
          <p className="mx-auto mt-3 max-w-sm text-[15px] leading-relaxed text-ink-3">
            Thanks for filling in <span className="text-ink">{form.title}</span>.
          </p>
          <p className="mono-label mt-6 text-ink-4">{absoluteTime(submittedAt)}</p>

          <Button
            variant="outline"
            className="mt-8"
            onClick={() => {
              reset();
              setSubmittedAt(null);
            }}
          >
            Submit another response
          </Button>
        </div>
      </PublicFrame>
    );
  }

  if (fields.length === 0) {
    return (
      <PublicFrame>
        <StatusPanel
          icon={FileQuestion}
          title="Nothing to fill in yet"
          description="This form doesn't have any questions."
        />
      </PublicFrame>
    );
  }

  return (
    <PublicFrame progress={progress}>
      <div className="mx-auto max-w-2xl">
        <header className="border-b border-hairline py-10 md:py-14">
          <h1 className="display text-[34px] leading-[1.1] text-ink md:text-[44px]">
            {form.title}
          </h1>
          {form.description && (
            <p className="mt-4 max-w-xl text-[16px] leading-relaxed text-ink-3 md:text-[17px]">
              {form.description}
            </p>
          )}
          <p className="mono-label mt-6 text-ink-4">
            {fields.length} {fields.length === 1 ? "question" : "questions"}
            {fields.some((field) => field.isRequired) && " · * required"}
          </p>
        </header>

        <form onSubmit={onSubmit} noValidate>
          <div className="divide-y divide-hairline">
            {fields.map((field, index) => (
              <QuestionBlock
                key={field.id}
                field={field}
                position={index + 1}
                register={register}
                setValue={setValue}
                watch={watch}
                error={errors[field.id]}
              />
            ))}
          </div>

          <div className="border-t border-hairline py-8">
            {submitError && (
              <p
                role="alert"
                className="mb-4 rounded-md border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-[13px] text-danger"
              >
                {submitError}
              </p>
            )}

            <Button
              type="submit"
              size="lg"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className="h-12 w-full text-[15px] sm:w-auto sm:min-w-44"
            >
              {isSubmitting && <Loader2 className="size-4 animate-spin" />}
              {isSubmitting ? "Sending…" : "Submit response"}
            </Button>

            <p className="mt-4 text-[13px] text-ink-4">
              Your answers are sent to whoever created this form.
            </p>
          </div>
        </form>
      </div>
    </PublicFrame>
  );
}

/**
 * Deliberately unlike the dashboard: no rail, no chrome, one column of reading.
 */
function PublicFrame({ children, progress }: { children: React.ReactNode; progress?: number }) {
  return (
    <div className="min-h-dvh bg-void">
      {/* Cyan is rationed to exactly this: real completion progress. */}
      {progress !== undefined && (
        <div
          className="fixed inset-x-0 top-0 z-30 h-0.5 bg-hairline-subtle"
          role="progressbar"
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Completion"
        >
          <div
            className="h-full bg-signal transition-[width] duration-[200ms] ease-swift"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      <div className="mx-auto w-full max-w-3xl px-5 pb-20 md:px-8">{children}</div>

      <footer className="border-t border-hairline py-6">
        <div className="mx-auto flex max-w-3xl items-center justify-center gap-2 px-5 md:px-8">
          <BrandMark className="size-4" />
          <span className="mono-label text-ink-4">Made with {PRODUCT_NAME}</span>
        </div>
      </footer>
    </div>
  );
}

function StatusPanel({
  icon: Icon,
  title,
  description,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
}) {
  return (
    <div className="mx-auto max-w-md py-20 text-center md:py-28">
      <div className="mx-auto mb-6 flex size-12 items-center justify-center rounded-lg border border-hairline bg-raised">
        <Icon className="size-5 text-ink-4" />
      </div>
      <h1 className="display text-[26px] leading-tight text-ink md:text-[30px]">{title}</h1>
      <p className="mx-auto mt-3 max-w-sm text-[15px] leading-relaxed text-ink-3">{description}</p>
    </div>
  );
}
