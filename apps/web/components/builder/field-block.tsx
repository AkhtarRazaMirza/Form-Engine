"use client";

import * as React from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Copy, GripVertical, Trash2 } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { fieldTypeMeta } from "~/lib/field-types";
import { cn } from "~/lib/utils";

export interface BuilderField {
  id: string;
  label: string;
  labelKey: string;
  type: string;
  description?: string | null;
  placeholder?: string | null;
  isRequired: boolean;
  index: string;
  updatedAt?: Date | string | null;
}

/**
 * Renders a field as respondents will see it, wrapped in editing affordances.
 * Selection is signalled with a lime edge marker plus a wash — the same
 * "current thing" language used by the nav rail.
 */
export function FieldBlock({
  field,
  position,
  selected,
  onSelect,
  onDelete,
  onDuplicate,
}: {
  field: BuilderField;
  position: number;
  selected: boolean;
  onSelect: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: field.id,
  });

  const meta = fieldTypeMeta(field.type);

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "group relative rounded-lg border bg-base transition-[border-color,background-color] duration-[160ms] ease-swift",
        selected
          ? "border-brand/40 bg-brand-wash"
          : "border-hairline hover:border-hairline-strong hover:bg-raised",
        isDragging && "z-20 opacity-90 shadow-drop",
      )}
      data-selected={selected || undefined}
    >
      {/* Selection marker */}
      <span
        aria-hidden
        className={cn(
          "absolute left-0 top-4 h-6 w-0.5 rounded-r-full bg-brand transition-opacity duration-[160ms]",
          selected ? "opacity-100" : "opacity-0",
        )}
      />

      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`Edit ${field.label}`}
        className="absolute inset-0 z-0 rounded-lg focus-visible:outline-2 focus-visible:outline-brand focus-visible:-outline-offset-2"
      />

      <div className="pointer-events-none relative z-10 p-4 pl-11">
        {/* Drag handle + position */}
        <div className="pointer-events-auto absolute left-2.5 top-4 flex flex-col items-center gap-1">
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={`Reorder ${field.label}`}
            className={cn(
              "flex size-5 cursor-grab items-center justify-center rounded-sm text-ink-4",
              "opacity-0 transition-opacity duration-[120ms] group-hover:opacity-100 focus-visible:opacity-100",
              "hover:text-ink-2 active:cursor-grabbing",
              "focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-1",
            )}
          >
            <GripVertical className="size-3.5" />
          </button>
          <span
            className={cn(
              "mono-label numeric transition-colors",
              selected ? "text-brand" : "text-ink-4",
            )}
          >
            {String(position).padStart(2, "0")}
          </span>
        </div>

        {/* Hover actions */}
        <div className="pointer-events-auto absolute right-3 top-3 flex items-center gap-0.5 opacity-0 transition-opacity duration-[120ms] group-hover:opacity-100 focus-within:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-xs" onClick={onDuplicate} aria-label={`Duplicate ${field.label}`}>
                <Copy className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Duplicate · ⌘D</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={onDelete}
                aria-label={`Delete ${field.label}`}
                className="text-ink-4 hover:bg-danger/10 hover:text-danger"
              >
                <Trash2 className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Delete</TooltipContent>
          </Tooltip>
        </div>

        {/* Field preview */}
        <div className="pr-16">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-medium text-ink">{field.label}</span>
            {field.isRequired && (
              <span className="mono-label text-brand" title="Required">
                Required
              </span>
            )}
          </div>

          {field.description && (
            <p className="mb-2.5 text-[13px] leading-relaxed text-ink-3">{field.description}</p>
          )}

          <FieldPreview field={field} />

          <div className="mt-2.5 flex items-center gap-2">
            <span className="mono-label inline-flex items-center gap-1.5 text-ink-4">
              <meta.icon className="size-3" />
              {meta.label}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Non-interactive rendering that mirrors the public form exactly. */
function FieldPreview({ field }: { field: BuilderField }) {
  if (field.type === "YES_NO") {
    return (
      <div className="flex gap-2">
        {["Yes", "No"].map((choice) => (
          <span
            key={choice}
            className="flex h-9 flex-1 items-center justify-center rounded-md border border-hairline bg-inset text-[13px] text-ink-4"
          >
            {choice}
          </span>
        ))}
      </div>
    );
  }

  const meta = fieldTypeMeta(field.type);
  return (
    <Input
      readOnly
      tabIndex={-1}
      type={meta.inputType === "password" ? "text" : meta.inputType}
      placeholder={field.placeholder || `Your ${field.label.toLowerCase()}`}
      className="pointer-events-none select-none"
    />
  );
}
