"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, ExternalLink, Inbox, Link2, Loader2, Rocket, Undo2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { StatusChip } from "~/components/primitives/chip";
import { publicFormUrl } from "~/components/forms/form-actions";
import { cn } from "~/lib/utils";

export type SaveState = "saved" | "saving" | "error";

export function BuilderTopBar({
  formId,
  title,
  status,
  saveState,
  fieldCount,
  onRename,
  onTogglePublish,
  publishPending,
}: {
  formId: string;
  title: string;
  status: "DRAFT" | "PUBLISHED";
  saveState: SaveState;
  fieldCount: number;
  onRename: (title: string) => void;
  onTogglePublish: () => void;
  publishPending: boolean;
}) {
  const isPublished = status === "PUBLISHED";

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(publicFormUrl(formId));
      toast.success("Public link copied");
    } catch {
      toast.error("Couldn't copy the link.");
    }
  };

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-hairline bg-base px-3">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" asChild>
            <Link href="/dashboard/forms" aria-label="Back to forms">
              <ArrowLeft className="size-4" />
            </Link>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">All forms</TooltipContent>
      </Tooltip>

      <div className="mx-1 hidden h-5 w-px bg-hairline sm:block" />

      <InlineTitle title={title} onRename={onRename} />

      <div className="ml-1 flex shrink-0 items-center gap-2">
        <StatusChip status={status} />
        <SaveIndicator state={saveState} />
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <span className="mono-label numeric mr-1 hidden text-ink-4 lg:block">
          {fieldCount} {fieldCount === 1 ? "field" : "fields"}
        </span>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" asChild>
              <Link href={`/dashboard/forms/${formId}/responses`} aria-label="Responses">
                <Inbox className="size-4" />
              </Link>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Responses</TooltipContent>
        </Tooltip>

        {isPublished && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={copyLink}
                aria-label="Copy public link"
              >
                <Link2 className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Copy public link</TooltipContent>
          </Tooltip>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="outline" size="sm" asChild>
              <a href={`/form/${formId}`} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="size-3.5" />
                <span className="hidden sm:inline">Preview</span>
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Open the live form · ⌘P</TooltipContent>
        </Tooltip>

        <Button
          size="sm"
          variant={isPublished ? "outline" : "default"}
          onClick={onTogglePublish}
          disabled={publishPending || (!isPublished && fieldCount === 0)}
          aria-busy={publishPending}
          title={
            !isPublished && fieldCount === 0
              ? "Add at least one field before publishing"
              : undefined
          }
        >
          {publishPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : isPublished ? (
            <Undo2 className="size-3.5" />
          ) : (
            <Rocket className="size-3.5" />
          )}
          {isPublished ? "Unpublish" : "Publish"}
        </Button>
      </div>
    </header>
  );
}

/** Click-to-edit title. Commits on blur or Enter, reverts on Escape. */
function InlineTitle({ title, onRename }: { title: string; onRename: (title: string) => void }) {
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(title);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!editing) setDraft(title);
  }, [title, editing]);

  React.useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    const next = draft.trim();
    setEditing(false);
    if (!next) {
      setDraft(title);
      return;
    }
    if (next !== title) onRename(next);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={draft}
        maxLength={55}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            setDraft(title);
            setEditing(false);
          }
        }}
        aria-label="Form title"
        className="min-w-0 flex-1 rounded-md border border-brand/50 bg-inset px-2 py-1 text-[15px] font-medium text-ink outline-none sm:max-w-xs"
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className={cn(
        "min-w-0 flex-1 truncate rounded-md border border-transparent px-2 py-1 text-left text-[15px] font-medium text-ink",
        "transition-colors duration-[120ms] hover:border-hairline hover:bg-raised",
        "focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
        "sm:max-w-xs",
      )}
      title="Rename form"
    >
      {title}
    </button>
  );
}

function SaveIndicator({ state }: { state: SaveState }) {
  if (state === "saving") {
    return (
      <span className="mono-label hidden items-center gap-1.5 text-ink-4 sm:inline-flex">
        <Loader2 className="size-3 animate-spin" />
        Saving
      </span>
    );
  }

  if (state === "error") {
    return (
      <span className="mono-label hidden items-center gap-1.5 text-danger sm:inline-flex">
        <span className="size-1.5 rounded-full bg-danger" />
        Not saved
      </span>
    );
  }

  return (
    <span className="mono-label hidden items-center gap-1.5 text-ink-4 sm:inline-flex">
      <span className="size-1.5 rounded-full bg-brand/60" />
      Saved
    </span>
  );
}
