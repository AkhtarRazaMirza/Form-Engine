"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Copy,
  ExternalLink,
  Inbox,
  Link2,
  MoreHorizontal,
  Pencil,
  PenLine,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { DeleteFormDialog } from "~/components/forms/delete-form-dialog";
import { RenameFormDialog } from "~/components/forms/rename-form-dialog";
import { useDuplicateForm } from "~/hooks/api/form";
import { mapActionError } from "~/lib/errors";

export interface FormSummary {
  id: string;
  title: string;
  status: "DRAFT" | "PUBLISHED";
}

export function publicFormUrl(formId: string): string {
  if (typeof window === "undefined") return `/form/${formId}`;
  return `${window.location.origin}/form/${formId}`;
}

export function FormActionsMenu({ form }: { form: FormSummary }) {
  const router = useRouter();
  const { duplicateFormAsync, isPending } = useDuplicateForm();
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [renameOpen, setRenameOpen] = React.useState(false);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(publicFormUrl(form.id));
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy the link.");
    }
  };

  const duplicate = async () => {
    try {
      const created = await duplicateFormAsync({ formId: form.id });
      toast.success("Form duplicated", {
        action: {
          label: "Open",
          onClick: () => router.push(`/dashboard/forms/${created.id}`),
        },
      });
    } catch (error) {
      toast.error(mapActionError(error, "Couldn't duplicate the form."));
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${form.title}`}
            onClick={(event) => event.stopPropagation()}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem asChild>
            <Link href={`/dashboard/forms/${form.id}`}>
              <Pencil />
              Edit
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href={`/dashboard/forms/${form.id}/responses`}>
              <Inbox />
              Responses
            </Link>
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem asChild>
            <a href={`/form/${form.id}`} target="_blank" rel="noopener noreferrer">
              <ExternalLink />
              Preview
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              void copyLink();
            }}
          >
            <Link2 />
            Copy public link
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={isPending}
            onSelect={(event) => {
              event.preventDefault();
              void duplicate();
            }}
          >
            <Copy />
            {isPending ? "Duplicating…" : "Duplicate"}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              setRenameOpen(true);
            }}
          >
            <PenLine />
            Rename
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem
            className="text-danger focus:text-danger"
            onSelect={(event) => {
              event.preventDefault();
              setDeleteOpen(true);
            }}
          >
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <RenameFormDialog form={form} open={renameOpen} onOpenChange={setRenameOpen} />
      <DeleteFormDialog form={form} open={deleteOpen} onOpenChange={setDeleteOpen} />
    </>
  );
}
