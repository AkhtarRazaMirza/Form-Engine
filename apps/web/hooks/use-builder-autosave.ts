"use client";

import * as React from "react";
import { toast } from "sonner";

import { useUser } from "~/hooks/api/auth";
import { useReorderFields, useUpdateField, useUpdateForm } from "~/hooks/api/form";
import {
  BuilderAutosaveController,
  type AutosaveSnapshot,
  type BuilderFieldPatch,
  type BuilderFormPatch,
  type BuilderServerField,
  type BuilderServerForm,
} from "~/lib/builder-autosave";
import { getBrowserStorage } from "~/lib/builder-recovery";
import { trpc } from "~/trpc/client";

const EMPTY_SNAPSHOT: AutosaveSnapshot = {
  initialized: false,
  saveState: "saved",
  hasUnsavedChanges: false,
  isSaving: false,
  isOnline: true,
  retryCount: 0,
  isRetrying: false,
  error: null,
  hasConflict: false,
  invalidFieldIds: [],
  form: null,
  fields: [],
  orderedFieldIds: null,
  lastSavedAt: null,
  recoveryRestored: false,
  recoveryDiscardedStale: false,
  formDeleted: false,
};

export function useBuilderAutosave({
  formId,
  form,
  formLoading,
  formError,
  fields,
  fieldsLoading,
}: {
  formId: string;
  form: BuilderServerForm | null | undefined;
  formLoading: boolean;
  formError: unknown;
  fields: BuilderServerField[] | undefined;
  fieldsLoading: boolean;
}) {
  const { user } = useUser();
  const utils = trpc.useUtils();

  const { updateFormAsync } = useUpdateForm(formId);
  const { updateFieldAsync } = useUpdateField(formId);
  const { reorderFieldsAsync } = useReorderFields(formId);

  const transportRef = React.useRef({
    updateForm: updateFormAsync,
    updateField: updateFieldAsync,
    reorderFields: reorderFieldsAsync,
  });
  transportRef.current = {
    updateForm: updateFormAsync,
    updateField: updateFieldAsync,
    reorderFields: reorderFieldsAsync,
  };

  const controller = React.useMemo(() => {
    return new BuilderAutosaveController({
      formId,
      userId: user?.id ?? null,
      storage: getBrowserStorage(),
      initialOnline: typeof navigator !== "undefined" ? navigator.onLine : true,
      transport: {
        updateForm: (payload) => transportRef.current.updateForm(payload),
        updateField: (payload) => transportRef.current.updateField(payload),
        reorderFields: (payload) => transportRef.current.reorderFields(payload),
        fetchFormState: async (id) => {
          const [freshForm, freshFields] = await Promise.all([
            utils.form.getForm.fetch({ formId: id }),
            utils.form.getFields.fetch({ formId: id }),
          ]);
          if (!freshForm) {
            throw {
              data: { code: "NOT_FOUND", httpStatus: 404 },
              message: "Form does not exist",
            };
          }
          return { form: freshForm, fields: freshFields };
        },
      },
      onError: (err) => {
        toast.error(err.message);
      },
    });
    // Recreate controller only when navigating to a different form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formId]);

  React.useEffect(() => {
    controller.setUserId(user?.id ?? null);
  }, [controller, user?.id]);

  React.useEffect(() => {
    return () => {
      controller.dispose();
    };
  }, [controller]);

  React.useEffect(() => {
    if (formError || (!formLoading && !form)) {
      controller.markFormMissing();
      return;
    }
    if (!formLoading && form && !fieldsLoading && fields !== undefined) {
      controller.initialize(form, fields);
    }
  }, [controller, form, formLoading, formError, fields, fieldsLoading]);

  const snapshot = React.useSyncExternalStore(
    React.useCallback((listener) => controller.subscribe(listener), [controller]),
    () => controller.getSnapshot(),
    () => EMPTY_SNAPSHOT,
  );

  const notifiedRecoveryRef = React.useRef({ restored: false, stale: false });

  React.useEffect(() => {
    if (snapshot.recoveryRestored && !notifiedRecoveryRef.current.restored) {
      notifiedRecoveryRef.current.restored = true;
      toast.info("Restored unsaved local changes");
    }
    if (snapshot.recoveryDiscardedStale && !notifiedRecoveryRef.current.stale) {
      notifiedRecoveryRef.current.stale = true;
      toast.warning("Loaded newer server version; older local edits were discarded.");
    }
  }, [snapshot.recoveryRestored, snapshot.recoveryDiscardedStale]);

  React.useEffect(() => {
    const onOnline = () => controller.handleOnlineStatus(true);
    const onOffline = () => controller.handleOnlineStatus(false);
    const onVisibility = () => {
      controller.handleVisibilityChange(document.visibilityState === "hidden");
    };
    const onPageHide = () => {
      controller.handleVisibilityChange(true);
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const current = controller.getSnapshot();
      if (current.hasUnsavedChanges || current.isSaving) {
        controller.handleVisibilityChange(true);
        event.preventDefault();
        event.returnValue = "";
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [controller]);

  const queueFormPatch = React.useCallback(
    (patch: BuilderFormPatch & { status?: "DRAFT" | "PUBLISHED" }, options?: { immediate?: boolean }) => {
      controller.queueFormPatch(patch, options);
    },
    [controller],
  );

  const queueFieldPatch = React.useCallback(
    (fieldId: string, patch: BuilderFieldPatch, options?: { immediate?: boolean }) => {
      controller.queueFieldPatch(fieldId, patch, options);
    },
    [controller],
  );

  const queueReorder = React.useCallback(
    (orderedFieldIds: string[], options?: { immediate?: boolean }) => {
      controller.queueReorder(orderedFieldIds, options);
    },
    [controller],
  );

  const cancelFieldPending = React.useCallback(
    (fieldId: string) => {
      controller.cancelFieldPending(fieldId);
    },
    [controller],
  );

  const flush = React.useCallback(
    (options?: { forceRetry?: boolean }) => controller.flush(options),
    [controller],
  );

  const retry = React.useCallback(() => controller.retry(), [controller]);

  const runExclusive = React.useCallback(
    <T,>(action: () => Promise<T>) => controller.runExclusive(action),
    [controller],
  );

  const registerCreatedField = React.useCallback(
    (field: BuilderServerField, formUpdatedAt?: Date | string | null) => {
      controller.registerCreatedField(field, formUpdatedAt);
    },
    [controller],
  );

  const registerDeletedField = React.useCallback(
    (fieldId: string, formUpdatedAt?: Date | string | null) => {
      controller.registerDeletedField(fieldId, formUpdatedAt);
    },
    [controller],
  );

  const resolveConflictKeepMine = React.useCallback(
    () => controller.resolveConflictKeepMine(),
    [controller],
  );

  const resolveConflictUseServer = React.useCallback(
    () => controller.resolveConflictUseServer(),
    [controller],
  );

  const reloadFromServer = React.useCallback(async () => {
    await Promise.all([
      utils.form.getForm.invalidate({ formId }),
      utils.form.getFields.invalidate({ formId }),
    ]);
  }, [formId, utils]);

  return {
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
  };
}
