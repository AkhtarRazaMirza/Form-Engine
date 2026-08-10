"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { useDeleteForm } from "~/hooks/api/form";
import { mapActionError } from "~/lib/errors";

export function DeleteFormDialog({
  form,
  open,
  onOpenChange,
}: {
  form: { id: string; title: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { deleteFormAsync, isPending } = useDeleteForm();

  const confirm = async () => {
    try {
      await deleteFormAsync({ formId: form.id });
      onOpenChange(false);
      toast.success(`"${form.title}" deleted`);
      if (pathname.startsWith(`/dashboard/forms/${form.id}`)) {
        router.replace("/dashboard/forms");
      }
    } catch (error) {
      toast.error(mapActionError(error, "Couldn't delete the form."));
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this form?</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="text-ink">{form.title}</span> and every response it has
            collected will be permanently removed. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={isPending}
            onClick={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            {isPending ? "Deleting…" : "Delete form"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
