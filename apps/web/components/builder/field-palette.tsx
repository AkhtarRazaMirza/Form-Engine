"use client";

import * as React from "react";
import { Plus } from "lucide-react";

import { FIELD_TYPE_LIST, type FieldType } from "~/lib/field-types";
import { cn } from "~/lib/utils";

/**
 * Exactly five tools, because the backend supports exactly five field types.
 * Anything else here would fail at the API boundary.
 */
export function FieldPalette({
  onInsert,
  disabled = false,
  variant = "rail",
}: {
  onInsert: (type: FieldType) => void;
  disabled?: boolean;
  variant?: "rail" | "sheet";
}) {
  return (
    <div className={cn(variant === "rail" ? "p-3" : "p-4")}>
      <p className="mono-label mb-3 px-1 text-ink-4">Add a field</p>

      <ul className="space-y-1">
        {FIELD_TYPE_LIST.map((meta, index) => (
          <li key={meta.type}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onInsert(meta.type)}
              className={cn(
                "group flex w-full items-center gap-3 rounded-md border border-transparent px-2.5 text-left",
                "transition-all duration-[120ms] ease-swift",
                "hover:border-hairline hover:bg-raised active:scale-[0.99]",
                "focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
                "disabled:pointer-events-none disabled:opacity-40",
                variant === "rail" ? "h-11" : "h-14",
              )}
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-hairline-subtle bg-inset text-ink-3 transition-colors group-hover:border-brand/30 group-hover:text-brand">
                <meta.icon className="size-3.5" />
              </span>

              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-ink-2 group-hover:text-ink">
                  {meta.label}
                </span>
                {variant === "sheet" && (
                  <span className="block truncate text-[11px] text-ink-4">{meta.hint}</span>
                )}
              </span>

              {/* Number keys insert directly — the palette teaches its own shortcut. */}
              <kbd className="mono-label hidden h-5 min-w-5 items-center justify-center rounded-sm border border-hairline-subtle bg-inset px-1 text-ink-4 group-hover:border-hairline group-hover:text-ink-3 lg:inline-flex">
                {index + 1}
              </kbd>
              {variant === "sheet" && <Plus className="size-4 shrink-0 text-ink-4" />}
            </button>
          </li>
        ))}
      </ul>

      {variant === "rail" && (
        <p className="mt-4 px-1 text-[11px] leading-relaxed text-ink-4">
          Press <span className="font-mono text-ink-3">1</span>–
          <span className="font-mono text-ink-3">5</span> to add a field without
          leaving the keyboard.
        </p>
      )}
    </div>
  );
}
