"use client";

import * as React from "react";
import { use } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { PanelRight, Plus, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { Drawer, DrawerContent, DrawerTitle } from "~/components/ui/drawer";
import { Skeleton } from "~/components/ui/skeleton";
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
import { ErrorState } from "~/components/primitives/layout";
import { BuilderTopBar } from "~/components/builder/top-bar";
import { FieldPalette } from "~/components/builder/field-palette";
import { FieldBlock, type BuilderField } from "~/components/builder/field-block";
import { FieldInspector, type FieldPatch } from "~/components/builder/field-inspector";
import {
  useCreateField,
  useDeleteField,
  useGetFields,
  useGetForm,
  useUpdateForm,
} from "~/hooks/api/form";
import { useBuilderAutosave } from "~/hooks/use-builder-autosave";
import { FIELD_TYPES, FIELD_TYPE_META, type FieldType } from "~/lib/field-types";
import { mapActionError } from "~/lib/errors";

export default function FormBuilderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: formId } = use(params);
  const router = useRouter();

  const { form, isLoading: formLoading, error: formError } = useGetForm(formId);
  const { fields, isLoading: fieldsLoading } = useGetFields(formId);

  const { createFieldAsync } = useCreateField(formId);
  const { deleteFieldAsync } = useDeleteField(formId);
  const { updateFormAsync, isPending: formSaving } = useUpdateForm(formId);

  const {
    snapshot,
    queueFormPatch,
    queueFieldPatch,
    queueReorder,
    cancelFieldPending,
    flush,
    retry,
    runExclusive,
    registerCreatedField,
    registerDeletedField,
    resolveConflictKeepMine,
    resolveConflictUseServer,
    reloadFromServer,
  } = useBuilderAutosave({
    formId,
    form,
    formLoading,
    formError,
    fields,
    fieldsLoading,
  });

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = React.useState<BuilderField | null>(null);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [inspectorOpen, setInspectorOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const displayForm = snapshot.form ?? form ?? null;
  const sortedFields = snapshot.fields as BuilderField[];
  const selected = sortedFields.find((field) => field.id === selectedId) ?? null;
  const invalidFieldSet = React.useMemo(
    () => new Set(snapshot.invalidFieldIds),
    [snapshot.invalidFieldIds],
  );

  const addField = React.useCallback(
    async (type: FieldType) => {
      setBusy(true);
      try {
        const label = FIELD_TYPE_META[type].defaultLabel;
        const created = await runExclusive(() =>
          createFieldAsync({
            formId,
            label,
            type,
            isRequired: false,
          }),
        );
        if (created) {
          registerCreatedField(
            {
              id: created.id,
              label,
              labelKey: created.labelKey,
              type,
              description: null,
              placeholder: null,
              isRequired: false,
              index: created.index,
              updatedAt: created.updatedAt ?? null,
            },
            created.formUpdatedAt,
          );
          setSelectedId(created.id);
          setPaletteOpen(false);
        }
      } catch (error) {
        toast.error(mapActionError(error, "Couldn't add the field."));
      } finally {
        setBusy(false);
      }
    },
    [createFieldAsync, formId, registerCreatedField, runExclusive],
  );

  const patchField = React.useCallback(
    (fieldId: string, patch: FieldPatch, immediate = false) => {
      queueFieldPatch(fieldId, patch, { immediate });
    },
    [queueFieldPatch],
  );

  const removeField = React.useCallback(
    async (field: BuilderField) => {
      cancelFieldPending(field.id);
      try {
        const done = await runExclusive(() => deleteFieldAsync({ fieldId: field.id }));
        if (done) {
          registerDeletedField(field.id, done.formUpdatedAt);
          setSelectedId((current) => (current === field.id ? null : current));
          setInspectorOpen(false);
          toast.success(`"${field.label}" deleted`);
        }
      } catch (error) {
        toast.error(mapActionError(error, "Couldn't delete the field."));
      }
    },
    [cancelFieldPending, deleteFieldAsync, registerDeletedField, runExclusive],
  );

  const duplicateField = React.useCallback(
    async (field: BuilderField) => {
      try {
        const label = `${field.label} (copy)`.slice(0, 100);
        const type = field.type as FieldType;
        const created = await runExclusive(() =>
          createFieldAsync({
            formId,
            label,
            type,
            description: field.description ?? undefined,
            placeholder: field.placeholder ?? undefined,
            isRequired: field.isRequired,
          }),
        );
        if (created) {
          registerCreatedField(
            {
              id: created.id,
              label,
              labelKey: created.labelKey,
              type,
              description: field.description ?? null,
              placeholder: field.placeholder ?? null,
              isRequired: field.isRequired,
              index: created.index,
              updatedAt: created.updatedAt ?? null,
            },
            created.formUpdatedAt,
          );
          setSelectedId(created.id);
        }
      } catch (error) {
        toast.error(mapActionError(error, "Couldn't duplicate the field."));
      }
    },
    [createFieldAsync, formId, registerCreatedField, runExclusive],
  );

  const renameForm = React.useCallback(
    (title: string) => {
      queueFormPatch({ title }, { immediate: true });
    },
    [queueFormPatch],
  );

  const togglePublish = React.useCallback(async () => {
    if (!displayForm) return;
    const next = displayForm.status === "PUBLISHED" ? "DRAFT" : "PUBLISHED";
    try {
      const done = await runExclusive(() =>
        updateFormAsync({
          formId,
          status: next,
          expectedUpdatedAt: displayForm.updatedAt
            ? new Date(displayForm.updatedAt).toISOString()
            : null,
        }),
      );
      if (done) {
        toast.success(next === "PUBLISHED" ? "Form is live" : "Form unpublished");
      }
    } catch (error) {
      toast.error(mapActionError(error, "Couldn't change the form status."));
    }
  }, [displayForm, formId, runExclusive, updateFormAsync]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = React.useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const ids = sortedFields.map((field) => field.id);
      const from = ids.indexOf(String(active.id));
      const to = ids.indexOf(String(over.id));
      if (from < 0 || to < 0) return;

      const next = arrayMove(ids, from, to);
      queueReorder(next, { immediate: true });
    },
    [queueReorder, sortedFields],
  );

  // Keyboard workflow. Ignored while typing so shortcuts never eat input.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;

      const mod = event.metaKey || event.ctrlKey;

      if (mod && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (snapshot.hasUnsavedChanges || snapshot.saveState === "error") {
          void retry().then((result) => {
            if (result.ok) {
              toast.success("Changes saved");
            }
          });
        } else {
          toast.success("All changes are saved");
        }
        return;
      }

      if (mod && event.key.toLowerCase() === "p") {
        event.preventDefault();
        window.open(`/form/${formId}`, "_blank", "noopener,noreferrer");
        return;
      }

      if (typing) return;

      if (mod && event.key.toLowerCase() === "d" && selected) {
        event.preventDefault();
        void duplicateField(selected);
        return;
      }

      if (event.key === "Escape") {
        setSelectedId(null);
        return;
      }

      if ((event.key === "Backspace" || event.key === "Delete") && selected) {
        event.preventDefault();
        setPendingDelete(selected);
        return;
      }

      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && sortedFields.length > 0) {
        event.preventDefault();
        const ids = sortedFields.map((field) => field.id);
        const current = selectedId ? ids.indexOf(selectedId) : -1;
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIndex =
          current < 0
            ? event.key === "ArrowDown"
              ? 0
              : ids.length - 1
            : Math.min(Math.max(current + delta, 0), ids.length - 1);
        setSelectedId(ids[nextIndex] ?? null);
        return;
      }

      if (!mod && /^[1-5]$/.test(event.key)) {
        event.preventDefault();
        void addField(FIELD_TYPES[Number(event.key) - 1]!);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    addField,
    duplicateField,
    formId,
    retry,
    selected,
    selectedId,
    snapshot.hasUnsavedChanges,
    snapshot.saveState,
    sortedFields,
  ]);

  if (formError || (!formLoading && !form)) {
    return (
      <div className="flex h-dvh items-center justify-center">
        <ErrorState
          title="Form not found"
          description="It may have been deleted, or the link is wrong."
          action={
            <Button variant="outline" asChild>
              <a href="/dashboard/forms">Back to forms</a>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col">
      {displayForm ? (
        <BuilderTopBar
          formId={formId}
          title={displayForm.title}
          status={displayForm.status}
          saveState={snapshot.saveState}
          saveError={snapshot.error}
          isRetrying={snapshot.isRetrying}
          onRetry={() => void retry()}
          onReload={() => void reloadFromServer()}
          onKeepMine={() => void resolveConflictKeepMine()}
          onUseServer={() => void resolveConflictUseServer()}
          onSignIn={() => router.push("/login")}
          fieldCount={sortedFields.length}
          onRename={renameForm}
          onTogglePublish={togglePublish}
          publishPending={formSaving}
        />
      ) : (
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-hairline bg-base px-3">
          <Skeleton className="h-7 w-7" />
          <Skeleton className="h-5 w-40" />
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* ── Palette (desktop) ──────────────────────────────────── */}
        <aside className="hidden w-[228px] shrink-0 overflow-y-auto border-r border-hairline bg-base lg:block">
          <FieldPalette onInsert={addField} disabled={busy} />
        </aside>

        {/* ── Canvas ─────────────────────────────────────────────── */}
        <main
          className="canvas-grid min-w-0 flex-1 overflow-y-auto bg-inset"
          onClick={(event) => {
            if (event.target === event.currentTarget) setSelectedId(null);
          }}
        >
          <div className="mx-auto w-full max-w-[680px] px-4 py-8 md:px-6 md:py-10">
            {displayForm && (
              <div className="mb-6 border-b border-hairline pb-5">
                <h2 className="display text-[22px] leading-tight text-ink">{displayForm.title}</h2>
                {displayForm.description && (
                  <p className="mt-1.5 text-sm leading-relaxed text-ink-3">{displayForm.description}</p>
                )}
              </div>
            )}

            {fieldsLoading ? (
              <div className="space-y-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <Skeleton key={i} className="h-[104px] w-full rounded-lg" />
                ))}
              </div>
            ) : sortedFields.length === 0 ? (
              <div className="rounded-lg border border-dashed border-hairline-strong bg-base/50 px-6 py-16 text-center">
                <p className="text-[15px] font-medium text-ink">An empty canvas</p>
                <p className="mx-auto mt-1.5 max-w-xs text-sm leading-relaxed text-ink-3">
                  Add your first field from the palette, or press a number key.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-1.5">
                  {FIELD_TYPES.map((type, index) => (
                    <Button
                      key={type}
                      variant="outline"
                      size="sm"
                      onClick={() => void addField(type)}
                      disabled={busy}
                    >
                      <span className="mono-label text-ink-4">{index + 1}</span>
                      {FIELD_TYPE_META[type].label}
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                modifiers={[restrictToVerticalAxis, restrictToParentElement]}
                onDragEnd={handleDragEnd}
              >
                <SortableContext
                  items={sortedFields.map((field) => field.id)}
                  strategy={verticalListSortingStrategy}
                >
                  <div className="space-y-2.5">
                    {sortedFields.map((field, index) => (
                      <FieldBlock
                        key={field.id}
                        field={field}
                        position={index + 1}
                        selected={field.id === selectedId}
                        onSelect={() => {
                          setSelectedId(field.id);
                          setInspectorOpen(true);
                        }}
                        onDelete={() => setPendingDelete(field)}
                        onDuplicate={() => void duplicateField(field)}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            )}

            {sortedFields.length > 0 && (
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-hairline py-3.5 text-[13px] text-ink-4 transition-colors duration-[120ms] hover:border-brand/30 hover:text-ink-2 focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2 lg:hidden"
              >
                <Plus className="size-4" />
                Add a field
              </button>
            )}
          </div>
        </main>

        {/* ── Inspector (desktop) ────────────────────────────────── */}
        <aside className="hidden w-[300px] shrink-0 border-l border-hairline bg-base xl:block">
          {selected ? (
            <FieldInspector
              key={selected.id}
              field={selected}
              onPatch={(patch, immediate) => patchField(selected.id, patch, immediate)}
              onFlush={() => void flush()}
              onDelete={() => setPendingDelete(selected)}
              labelInvalid={invalidFieldSet.has(selected.id)}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <div className="mb-3 flex size-9 items-center justify-center rounded-md border border-hairline-subtle bg-raised">
                <PanelRight className="size-4 text-ink-4" />
              </div>
              <p className="text-[13px] font-medium text-ink-2">Nothing selected</p>
              <p className="mt-1 text-[12px] leading-relaxed text-ink-4">
                Pick a field on the canvas to edit it here.
              </p>
            </div>
          )}
        </aside>
      </div>

      {/* ── Mobile: palette + inspector as sheets ────────────────── */}
      <Drawer open={paletteOpen} onOpenChange={setPaletteOpen}>
        <DrawerContent className="lg:hidden">
          <DrawerTitle className="sr-only">Add a field</DrawerTitle>
          <FieldPalette onInsert={addField} disabled={busy} variant="sheet" />
        </DrawerContent>
      </Drawer>

      <Drawer
        open={inspectorOpen && !!selected}
        onOpenChange={(open) => {
          setInspectorOpen(open);
          if (!open) setSelectedId(null);
        }}
      >
        <DrawerContent className="max-h-[85dvh] xl:hidden">
          <DrawerTitle className="sr-only">Field settings</DrawerTitle>
          {selected && (
            <FieldInspector
              key={selected.id}
              field={selected}
              onPatch={(patch, immediate) => patchField(selected.id, patch, immediate)}
              onFlush={() => void flush()}
              onDelete={() => setPendingDelete(selected)}
              labelInvalid={invalidFieldSet.has(selected.id)}
              variant="sheet"
            />
          )}
        </DrawerContent>
      </Drawer>

      {/* Mobile inspector trigger */}
      {selected && !inspectorOpen && (
        <Button
          onClick={() => setInspectorOpen(true)}
          className="fixed bottom-5 right-5 z-20 shadow-drop xl:hidden"
          size="lg"
        >
          <SlidersHorizontal className="size-4" />
          Edit field
        </Button>
      )}

      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this field?</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="text-ink">{pendingDelete?.label}</span> will be removed from the
              form. Answers already collected for it stay in your responses.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={(event) => {
                event.preventDefault();
                const field = pendingDelete;
                setPendingDelete(null);
                if (field) void removeField(field);
              }}
            >
              Delete field
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
