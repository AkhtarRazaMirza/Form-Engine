"use client";

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import type { FieldError, UseFormRegister, UseFormSetValue, UseFormWatch } from "react-hook-form";

import { Input } from "~/components/ui/input";
import { NO_VALUE, YES_VALUE, fieldTypeMeta } from "~/lib/field-types";
import { cn } from "~/lib/utils";

export interface PublicField {
  id: string;
  label: string;
  labelKey: string;
  type: string;
  description?: string | null;
  placeholder?: string | null;
  isRequired: boolean;
  index: string;
}

/**
 * Inputs are registered by `field.id`, never `labelKey`: the backend generates
 * labelKey from the label and does not enforce uniqueness, so two fields both
 * called "Email" would otherwise share a single value.
 */
export function QuestionBlock({
  field,
  position,
  register,
  setValue,
  watch,
  error,
}: {
  field: PublicField;
  position: number;
  register: UseFormRegister<Record<string, string>>;
  setValue: UseFormSetValue<Record<string, string>>;
  watch: UseFormWatch<Record<string, string>>;
  error?: FieldError;
}) {
  const meta = fieldTypeMeta(field.type);
  const inputId = `field-${field.id}`;
  const describedBy =
    [field.description ? `${inputId}-help` : null, error ? `${inputId}-error` : null]
      .filter(Boolean)
      .join(" ") || undefined;

  const rules = {
    required: field.isRequired ? `${field.label} is required.` : false,
    ...(field.type === "EMAIL"
      ? {
          pattern: {
            value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
            message: "Enter a valid email address.",
          },
        }
      : {}),
  };

  return (
    <div className="scroll-mt-24 py-7 first:pt-0" id={`${inputId}-block`}>
      <div className="mb-3 flex items-baseline gap-3">
        <span className="mono-label numeric shrink-0 pt-1 text-ink-4">
          {String(position).padStart(2, "0")}
        </span>
        <div className="min-w-0 flex-1">
          <label
            htmlFor={inputId}
            className="block text-[20px] font-medium leading-snug tracking-[-0.01em] text-ink md:text-[24px]"
          >
            {field.label}
            {field.isRequired && (
              <span className="ml-1.5 align-super text-[13px] text-brand" aria-hidden>
                *
              </span>
            )}
            {field.isRequired && <span className="sr-only"> (required)</span>}
          </label>

          {field.description && (
            <p id={`${inputId}-help`} className="mt-2 text-[15px] leading-relaxed text-ink-3">
              {field.description}
            </p>
          )}
        </div>
      </div>

      <div className="pl-0 md:pl-9">
        {field.type === "YES_NO" ? (
          <YesNoChoice
            field={field}
            inputId={inputId}
            value={watch(field.id)}
            invalid={!!error}
            describedBy={describedBy}
            onChange={(value) => setValue(field.id, value, { shouldValidate: true })}
            register={register}
            rules={rules}
          />
        ) : field.type === "PASSWORD" ? (
          <PasswordInput
            inputId={inputId}
            placeholder={field.placeholder}
            invalid={!!error}
            describedBy={describedBy}
            registration={register(field.id, rules)}
          />
        ) : (
          <Input
            id={inputId}
            type={meta.inputType}
            inputMode={field.type === "NUMBER" ? "decimal" : undefined}
            placeholder={field.placeholder ?? undefined}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className="h-12 rounded-md px-3.5 text-[16px] md:text-[15px]"
            {...register(field.id, rules)}
          />
        )}

        {error && (
          <p
            id={`${inputId}-error`}
            role="alert"
            className="mt-2 flex items-center gap-1.5 text-[13px] text-danger"
          >
            <span aria-hidden className="size-1 rounded-full bg-danger" />
            {error.message}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Two large targets rather than radio dots. The submitted strings stay exactly
 * "yes"/"no" — the backend defines no convention, so existing data depends on
 * these literals.
 */
function YesNoChoice({
  field,
  inputId,
  value,
  invalid,
  describedBy,
  onChange,
  register,
  rules,
}: {
  field: PublicField;
  inputId: string;
  value?: string;
  invalid: boolean;
  describedBy?: string;
  onChange: (value: string) => void;
  register: UseFormRegister<Record<string, string>>;
  rules: Record<string, unknown>;
}) {
  const choices = [
    { value: YES_VALUE, label: "Yes" },
    { value: NO_VALUE, label: "No" },
  ];

  return (
    <>
      {/* Registered but visually hidden so RHF owns validation while the
          buttons provide the target size. */}
      <input type="hidden" {...register(field.id, rules)} />

      <div
        role="radiogroup"
        aria-labelledby={inputId}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        className="grid grid-cols-2 gap-2.5 sm:max-w-md"
      >
        {choices.map((choice) => {
          const selected = value === choice.value;
          return (
            <button
              key={choice.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(choice.value)}
              className={cn(
                "flex h-14 items-center justify-center gap-2.5 rounded-md border text-[15px] font-medium",
                "transition-[background-color,border-color,transform] duration-[120ms] ease-swift",
                "active:scale-[0.98]",
                "focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
                selected
                  ? "border-brand/50 bg-brand-wash text-ink"
                  : "border-hairline bg-inset text-ink-3 hover:border-hairline-strong hover:text-ink-2",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-2 rounded-full transition-colors",
                  selected ? "bg-brand" : "bg-ink-4/40",
                )}
              />
              {choice.label}
            </button>
          );
        })}
      </div>
    </>
  );
}

function PasswordInput({
  inputId,
  placeholder,
  invalid,
  describedBy,
  registration,
}: {
  inputId: string;
  placeholder?: string | null;
  invalid: boolean;
  describedBy?: string;
  registration: ReturnType<UseFormRegister<Record<string, string>>>;
}) {
  const [revealed, setRevealed] = React.useState(false);

  return (
    <div className="relative sm:max-w-md">
      <Input
        id={inputId}
        type={revealed ? "text" : "password"}
        placeholder={placeholder ?? undefined}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        className="h-12 rounded-md px-3.5 pr-12 text-[16px] md:text-[15px]"
        {...registration}
      />
      <button
        type="button"
        onClick={() => setRevealed((current) => !current)}
        aria-label={revealed ? "Hide value" : "Show value"}
        aria-pressed={revealed}
        className="absolute right-1 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-md text-ink-4 transition-colors hover:text-ink-2 focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2"
      >
        {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}
