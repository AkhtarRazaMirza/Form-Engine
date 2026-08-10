"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Inbox, LayoutGrid, Plus, Settings, SquareStack } from "lucide-react";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "~/components/ui/command";
import { StatusChip } from "~/components/primitives/chip";
import { useListForms } from "~/hooks/api/form";
import { recencyOf } from "~/lib/date";

interface CommandBarProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreateForm: () => void;
}

/**
 * Everything listed here is real: navigation targets and the user's actual
 * forms. No placeholder entries.
 */
export function CommandBar({ open, onOpenChange, onCreateForm }: CommandBarProps) {
  const router = useRouter();
  const { forms } = useListForms();

  const sortedForms = React.useMemo(
    () => [...(forms ?? [])].sort((a, b) => recencyOf(b) - recencyOf(a)),
    [forms],
  );

  const run = React.useCallback(
    (action: () => void) => {
      onOpenChange(false);
      action();
    },
    [onOpenChange],
  );

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Command menu"
      description="Search forms and jump around the workspace"
    >
      <CommandInput placeholder="Search forms, or jump to…" />
      <CommandList>
        <CommandEmpty>Nothing matched that.</CommandEmpty>

        <CommandGroup heading="Actions">
          <CommandItem onSelect={() => run(onCreateForm)}>
            <Plus />
            <span>Create a new form</span>
            <CommandShortcut>⌘N</CommandShortcut>
          </CommandItem>
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Go to">
          <CommandItem onSelect={() => run(() => router.push("/dashboard"))}>
            <LayoutGrid />
            <span>Overview</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => router.push("/dashboard/forms"))}>
            <SquareStack />
            <span>Forms</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => router.push("/dashboard/responses"))}>
            <Inbox />
            <span>Responses</span>
          </CommandItem>
          <CommandItem onSelect={() => run(() => router.push("/dashboard/settings"))}>
            <Settings />
            <span>Settings</span>
          </CommandItem>
        </CommandGroup>

        {sortedForms.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Forms">
              {sortedForms.slice(0, 8).map((form) => (
                <CommandItem
                  key={form.id}
                  value={`${form.title} ${form.description ?? ""}`}
                  onSelect={() => run(() => router.push(`/dashboard/forms/${form.id}`))}
                >
                  <SquareStack />
                  <span className="truncate">{form.title}</span>
                  <span className="ml-auto flex items-center gap-2">
                    <span className="mono-label numeric text-ink-4">
                      {form.submissionCount}
                    </span>
                    <StatusChip status={form.status} showDot={false} />
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
