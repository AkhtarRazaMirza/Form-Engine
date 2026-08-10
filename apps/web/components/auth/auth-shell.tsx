import * as React from "react";
import Link from "next/link";

import { BrandMark, PRODUCT_NAME } from "~/components/shell/brand";

/**
 * Split composition: a quiet brand panel and a focused form. On mobile the
 * panel collapses to a compact header rather than stacking a decorative block
 * above the fold.
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      {/* Brand side */}
      <aside className="relative hidden flex-col justify-between border-r border-hairline bg-base p-10 lg:flex xl:p-14">
        <Link
          href="/"
          className="flex w-fit items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2"
        >
          <BrandMark />
          <span className="font-mono text-[13px] font-medium uppercase tracking-[0.14em] text-ink">
            {PRODUCT_NAME}
          </span>
        </Link>

        <div className="max-w-md">
          <p className="display text-[38px] leading-[1.15] text-ink xl:text-[44px]">
            Ask a question.
            <br />
            <span className="text-ink-3">Read the answers.</span>
          </p>
          <p className="mt-5 text-[15px] leading-relaxed text-ink-3">
            Build a form field by field, publish it with one link, and watch the
            responses arrive.
          </p>
        </div>

        {/* Three hairline rows echoing the brand mark — quiet, not decorative. */}
        <div aria-hidden className="flex items-center gap-2">
          <span className="h-0.5 w-10 rounded-full bg-brand" />
          <span className="h-0.5 w-6 rounded-full bg-hairline-strong" />
          <span className="h-0.5 w-3 rounded-full bg-hairline" />
        </div>
      </aside>

      {/* Form side */}
      <main className="flex flex-col justify-center px-5 py-10 sm:px-10 md:py-14">
        <div className="mx-auto w-full max-w-[380px]">
          <Link
            href="/"
            className="mb-10 flex w-fit items-center gap-2.5 rounded-md lg:hidden focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2"
          >
            <BrandMark />
            <span className="font-mono text-[13px] font-medium uppercase tracking-[0.14em] text-ink">
              {PRODUCT_NAME}
            </span>
          </Link>

          <header className="mb-8">
            <h1 className="display text-[28px] leading-tight text-ink">{title}</h1>
            <p className="mt-2 text-sm leading-relaxed text-ink-3">{subtitle}</p>
          </header>

          {children}

          <p className="mt-8 text-[13px] text-ink-3">{footer}</p>
        </div>
      </main>
    </div>
  );
}

/** Consistent labelled field with error wiring for both auth forms. */
export function AuthField({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="mono-label block text-ink-4">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="flex items-center gap-1.5 text-[13px] text-danger">
          <span aria-hidden className="size-1 rounded-full bg-danger" />
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-[12px] text-ink-4">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
