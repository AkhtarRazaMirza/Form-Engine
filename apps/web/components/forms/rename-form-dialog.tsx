"use client";

import * as React from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { useUpdateForm } from "~/hooks/api/form";
import { mapActionError } from "~/lib/errors";

export function RenameFormDialog({
  form,
  open,
  onOpenChange,
}: {
  form: { id: string; title: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [title, setTitle] = React.useState(form.title);
  const [validationError, setValidationError] = React.useState<string | null>(null);
  const { updateFormAsync, isPending } = useUpdateForm(form.id);

  React.useEffect(() => {
    if (open) {
      setTitle(form.title);
      setValidationError(null);
    }
  }, [open, form.title]);

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setValidationError("Form title cannot be empty");
      return;
    }
    if (trimmed.length > 55) {
      setValidationError("Title must be 55 characters or less");
      return;
    }

    setValidationError(null);

    try {
      await updateFormAsync({ formId: form.id, title: trimmed });
      toast.success("Form renamed");
      onOpenChange(false);
    } catch (error) {
      toast.error(mapActionError(error, "Couldn't rename the form."));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(val) => !isPending && onOpenChange(val)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rename form</DialogTitle>
          <DialogDescription>
            Enter a new title for this form. Changes update immediately across your workspace.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSave} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <label htmlFor={`rename-title-${form.id}`} className="mono-label text-ink-3">
              Title
            </label>
            <Input
              id={`rename-title-${form.id}`}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder="Form title"
              maxLength={55}
              disabled={isPending}
              autoFocus
              className="w-full"
            />
            {validationError && (
              <p className="text-[12px] text-danger">{validationError}</p>
            )}
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isPending || !title.trim()}>
              {isPending ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
