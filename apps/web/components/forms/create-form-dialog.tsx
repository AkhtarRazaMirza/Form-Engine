"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { useCreateForm } from "~/hooks/api/form";
import { mapActionError } from "~/lib/errors";

/** Column limits from the backend schema — enforced here so the user sees the
 *  ceiling rather than a 500 from Zod. */
const TITLE_MAX = 55;
const DESCRIPTION_MAX = 300;

interface CreateFormValues {
  title: string;
  description: string;
}

export function CreateFormDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { createFormAsync } = useCreateForm();

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<CreateFormValues>({
    defaultValues: { title: "", description: "" },
  });

  const title = watch("title") ?? "";
  const description = watch("description") ?? "";

  React.useEffect(() => {
    if (!open) reset({ title: "", description: "" });
  }, [open, reset]);

  const onSubmit = handleSubmit(async (values) => {
    try {
      const created = await createFormAsync({
        title: values.title.trim(),
        description: values.description.trim() || undefined,
      });
      onOpenChange(false);
      // Straight into the builder — creating a form is never the actual goal.
      router.push(`/dashboard/forms/${created.id}`);
    } catch (error) {
      toast.error(mapActionError(error, "Couldn't create the form."));
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle className="display text-lg">New form</DialogTitle>
          <DialogDescription className="text-ink-3">
            Name it now — you can rename it any time in the builder.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={onSubmit} className="mt-2 space-y-5">
          <div className="space-y-2">
            <div className="flex items-baseline justify-between">
              <label htmlFor="form-title" className="mono-label text-ink-4">
                Title
              </label>
              <span className="mono-label numeric text-ink-4">
                {title.length}/{TITLE_MAX}
              </span>
            </div>
            <Input
              id="form-title"
              autoFocus
              placeholder="Customer feedback"
              maxLength={TITLE_MAX}
              aria-invalid={!!errors.title}
              aria-describedby={errors.title ? "form-title-error" : undefined}
              {...register("title", {
                required: "Give the form a title.",
                maxLength: { value: TITLE_MAX, message: `Keep it under ${TITLE_MAX} characters.` },
                validate: (value) => value.trim().length > 0 || "Give the form a title.",
              })}
            />
            {errors.title && (
              <p id="form-title-error" className="text-xs text-danger">
                {errors.title.message}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-baseline justify-between">
              <label htmlFor="form-description" className="mono-label text-ink-4">
                Description <span className="normal-case tracking-normal">(optional)</span>
              </label>
              <span className="mono-label numeric text-ink-4">
                {description.length}/{DESCRIPTION_MAX}
              </span>
            </div>
            <Textarea
              id="form-description"
              rows={3}
              placeholder="Shown to people filling in the form."
              maxLength={DESCRIPTION_MAX}
              {...register("description", { maxLength: DESCRIPTION_MAX })}
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting}>
              {isSubmitting && <Loader2 className="size-4 animate-spin" />}
              {isSubmitting ? "Creating…" : "Create form"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
