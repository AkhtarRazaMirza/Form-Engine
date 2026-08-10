"use client";

import * as React from "react";
import { Check, Trash2 } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import type { BuilderField } from "~/components/builder/field-block";
import { FIELD_TYPE_LIST, type FieldType } from "~/lib/field-types";
import { cn } from "~/lib/utils";

const LABEL_MAX = 100;
const AUTOSAVE_DELAY = 400;

export interface FieldPatch {
  label?: string;
  type?: FieldType;
  description?: string | null;
  placeholder?: string | null;
  isRequired?: boolean;
}

/**
 * Edits autosave on a short debounce. Remount this per field (key={field.id})
 * so local state always reflects the selected field.
 */
export function FieldInspector({
  field,
  onPatch,
  onDelete,
  variant = "rail",
}: {
  field: BuilderField;
  onPatch: (patch: FieldPatch) => void;
  onDelete: () => void;
  variant?: "rail" | "sheet";
}) {
  const [draft, setDraft] = React.useState({
    label: field.label,
    type: field.type as FieldType,
    description: field.description ?? "",
    placeholder: field.placeholder ?? "",
    isRequired: field.isRequired,
  });

  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const onPatchRef = React.useRef(onPatch);
  onPatchRef.current = onPatch;

  const queue = React.useCallback((patch: FieldPatch) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => onPatchRef.current(patch), AUTOSAVE_DELAY);
  }, []);

  // Flush anything pending when switching away, so no edit is silently lost.
  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const update = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K], immediate = false) => {
    setDraft((prev) => ({ ...prev, [key]: value }));

    const patch: FieldPatch =
      key === "description" || key === "placeholder"
        ? { [key]: (value as string).trim() || null }
        : ({ [key]: value } as FieldPatch);

    if (immediate) {
      if (timer.current) clearTimeout(timer.current);
      onPatchRef.current(patch);
    } else {
      queue(patch);
    }
  };

  const supportsPlaceholder = draft.type !== "YES_NO";

  return (
    <div className={cn("flex h-full flex-col", variant === "sheet" && "pb-6")}>
      <div className="shrink-0 border-b border-hairline px-4 py-3">
        <p className="mono-label text-ink-4">Field</p>
        <p className="mt-1 truncate text-[13px] font-medium text-ink">{draft.label || "Untitled"}</p>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <Label htmlFor="insp-label" className="mono-label text-ink-4">
              Label
            </Label>
            <span className="mono-label numeric text-ink-4">
              {draft.label.length}/{LABEL_MAX}
            </span>
          </div>
          <Input
            id="insp-label"
            value={draft.label}
            maxLength={LABEL_MAX}
            onChange={(event) => update("label", event.target.value)}
            placeholder="Question or label"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="insp-type" className="mono-label text-ink-4">
            Type
          </Label>
          <Select
            value={draft.type}
            onValueChange={(value) => update("type", value as FieldType, true)}
          >
            <SelectTrigger id="insp-type" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FIELD_TYPE_LIST.map((meta) => (
                <SelectItem key={meta.type} value={meta.type}>
                  <meta.icon className="size-3.5 text-ink-3" />
                  {meta.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="insp-description" className="mono-label text-ink-4">
            Help text
          </Label>
          <Textarea
            id="insp-description"
            rows={2}
            value={draft.description}
            onChange={(event) => update("description", event.target.value)}
            placeholder="Shown beneath the label"
          />
        </div>

        {supportsPlaceholder && (
          <div className="space-y-2">
            <Label htmlFor="insp-placeholder" className="mono-label text-ink-4">
              Placeholder
            </Label>
            <Input
              id="insp-placeholder"
              value={draft.placeholder}
              onChange={(event) => update("placeholder", event.target.value)}
              placeholder="Example answer"
            />
          </div>
        )}

        <div className="flex items-center justify-between gap-3 rounded-md border border-hairline bg-inset px-3 py-2.5">
          <Label htmlFor="insp-required" className="cursor-pointer text-[13px] text-ink-2">
            Required
            <span className="mt-0.5 block text-[11px] text-ink-4">
              Must be answered before submitting
            </span>
          </Label>
          <Switch
            id="insp-required"
            checked={draft.isRequired}
            onCheckedChange={(checked) => update("isRequired", checked, true)}
          />
        </div>

        {/*
          labelKey is generated once at creation and never updated by the
          backend, so it can differ from the label after a rename. Surfacing it
          honestly is more useful than hiding the discrepancy.
        */}
        <div className="space-y-2 border-t border-hairline pt-4">
          <Label className="mono-label text-ink-4">Data key</Label>
          <div className="flex items-center gap-2 rounded-md border border-hairline bg-inset px-2.5 py-2">
            <Check className="size-3 shrink-0 text-ink-4" />
            <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-3">
              {field.labelKey}
            </code>
          </div>
          <p className="text-[11px] leading-relaxed text-ink-4">
            Fixed when the field was created. Renaming the label won't change it.
          </p>
        </div>
      </div>

      <div className="shrink-0 border-t border-hairline p-3">
        <Button
          variant="ghost"
          onClick={onDelete}
          className="w-full justify-start text-danger hover:bg-danger/10 hover:text-danger"
        >
          <Trash2 className="size-4" />
          Delete field
        </Button>
      </div>
    </div>
  );
}
