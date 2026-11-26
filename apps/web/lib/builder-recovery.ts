export type BuilderFieldType = "TEXT" | "NUMBER" | "EMAIL" | "YES_NO" | "PASSWORD";

export interface BuilderFormPatch {
  title?: string;
  description?: string | null;
}

export interface BuilderFieldPatch {
  label?: string;
  type?: BuilderFieldType;
  description?: string | null;
  placeholder?: string | null;
  isRequired?: boolean;
}

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface RecoveryServerForm {
  id: string;
  title: string;
  description?: string | null;
  status?: "DRAFT" | "PUBLISHED";
  updatedAt?: Date | string | null;
}

export interface RecoveryServerField {
  id: string;
  label: string;
  type: string;
  description?: string | null;
  placeholder?: string | null;
  isRequired: boolean;
  index: string;
  updatedAt?: Date | string | null;
}

export type UnconfirmedTimedOutOperation =
  | {
      type: "form";
      patch: BuilderFormPatch & { status?: "DRAFT" | "PUBLISHED" };
      baseForm: RecoveryServerForm;
      baseUpdatedAt: string | null;
    }
  | {
      type: "field";
      fieldId: string;
      patch: BuilderFieldPatch;
      baseField: RecoveryServerField;
      baseUpdatedAt: string | null;
    }
  | {
      type: "reorder";
      orderedFieldIds: string[];
      baseOrder: string[];
      baseForm: RecoveryServerForm;
      baseUpdatedAt: string | null;
    };

export interface RecoveryDraft {
  version: 1;
  userId: string;
  formId: string;
  savedAt: number;
  baseFormUpdatedAt: string | null;
  baseFieldUpdatedAts: Record<string, string | null>;
  baseOrderUpdatedAt?: string | null;
  baseOrderBaseline?: string[] | null;
  formPatch: BuilderFormPatch;
  fieldPatches: Record<string, BuilderFieldPatch>;
  orderedFieldIds: string[] | null;
  unconfirmedTimedOut?: UnconfirmedTimedOutOperation | null;
}

export interface ConflictingRecoveryDraft {
  formPatch?: BuilderFormPatch;
  fieldPatches: Record<string, BuilderFieldPatch>;
  orderedFieldIds: string[] | null;
}

export interface ReconciledRecovery {
  formPatch: BuilderFormPatch;
  fieldPatches: Record<string, BuilderFieldPatch>;
  orderedFieldIds: string[] | null;
  discardedStale: boolean;
  hasChanges: boolean;
  hasConflicts: boolean;
  conflictingDraft: ConflictingRecoveryDraft;
}

const STORAGE_KEY_PREFIX = "form_engine:builder_draft:v1";

export function buildRecoveryKey(userId: string, formId: string): string {
  return `${STORAGE_KEY_PREFIX}:${userId}:${formId}`;
}

export function getBrowserStorage(): StorageAdapter | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function toIsoTimestamp(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Returns true when the server row has been updated more recently than the
 * baseline timestamp recorded when the local draft was created.
 */
export function isServerNewer(
  serverUpdatedAt: Date | string | null | undefined,
  baseUpdatedAt: Date | string | null | undefined,
): boolean {
  const serverMs = toTimestampMs(serverUpdatedAt);
  if (serverMs === null) return false;

  const baseMs = toTimestampMs(baseUpdatedAt);
  if (baseMs === null) return true;

  return serverMs > baseMs;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasAnyKeys(obj: object): boolean {
  return Object.keys(obj).length > 0;
}

export function ordersEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function doesServerFormMatchPatch(
  serverForm: RecoveryServerForm,
  baseForm: RecoveryServerForm,
  patch: BuilderFormPatch & { status?: "DRAFT" | "PUBLISHED" },
): boolean {
  const expectedTitle = patch.title !== undefined ? patch.title : baseForm.title;
  if (serverForm.title !== expectedTitle) return false;

  const expectedDesc =
    patch.description !== undefined ? (patch.description ?? null) : (baseForm.description ?? null);
  if ((serverForm.description ?? null) !== expectedDesc) return false;

  if (serverForm.status !== undefined && (patch.status !== undefined || baseForm.status !== undefined)) {
    const expectedStatus = patch.status ?? baseForm.status;
    if (serverForm.status !== expectedStatus) return false;
  }

  return true;
}

export function doesServerFieldMatchPatch(
  serverField: RecoveryServerField,
  baseField: RecoveryServerField,
  patch: BuilderFieldPatch,
): boolean {
  const expectedLabel = patch.label !== undefined ? patch.label : baseField.label;
  if (serverField.label !== expectedLabel) return false;

  const expectedType = patch.type !== undefined ? patch.type : baseField.type;
  if (serverField.type !== expectedType) return false;

  const expectedDesc =
    patch.description !== undefined ? (patch.description ?? null) : (baseField.description ?? null);
  if ((serverField.description ?? null) !== expectedDesc) return false;

  const expectedPh =
    patch.placeholder !== undefined ? (patch.placeholder ?? null) : (baseField.placeholder ?? null);
  if ((serverField.placeholder ?? null) !== expectedPh) return false;

  const expectedRequired = patch.isRequired !== undefined ? patch.isRequired : baseField.isRequired;
  if (serverField.isRequired !== expectedRequired) return false;

  return true;
}

function pruneFormPatchAgainstServer(
  patch: BuilderFormPatch,
  serverForm: RecoveryServerForm,
): BuilderFormPatch {
  const next: BuilderFormPatch = {};
  if (patch.title !== undefined && patch.title !== serverForm.title) {
    next.title = patch.title;
  }
  if (patch.description !== undefined) {
    const normalizedServerDesc = serverForm.description ?? null;
    if ((patch.description ?? null) !== normalizedServerDesc) {
      next.description = patch.description ?? null;
    }
  }
  return next;
}

function pruneFieldPatchAgainstServer(
  patch: BuilderFieldPatch,
  serverField: RecoveryServerField,
): BuilderFieldPatch {
  const next: BuilderFieldPatch = {};
  if (patch.label !== undefined && patch.label !== serverField.label) {
    next.label = patch.label;
  }
  if (patch.type !== undefined && patch.type !== serverField.type) {
    next.type = patch.type;
  }
  if (patch.description !== undefined) {
    const normalizedServerDesc = serverField.description ?? null;
    if ((patch.description ?? null) !== normalizedServerDesc) {
      next.description = patch.description ?? null;
    }
  }
  if (patch.placeholder !== undefined) {
    const normalizedServerPh = serverField.placeholder ?? null;
    if ((patch.placeholder ?? null) !== normalizedServerPh) {
      next.placeholder = patch.placeholder ?? null;
    }
  }
  if (patch.isRequired !== undefined && patch.isRequired !== serverField.isRequired) {
    next.isRequired = patch.isRequired;
  }
  return next;
}

export function loadRecoveryDraft(
  storage: StorageAdapter | null,
  userId: string,
  formId: string,
): RecoveryDraft | null {
  if (!storage || !userId || !formId) return null;
  const key = buildRecoveryKey(userId, formId);

  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      storage.removeItem(key);
      return null;
    }

    if (
      parsed.version !== 1 ||
      parsed.userId !== userId ||
      parsed.formId !== formId ||
      typeof parsed.savedAt !== "number" ||
      !isPlainObject(parsed.formPatch) ||
      !isPlainObject(parsed.fieldPatches)
    ) {
      storage.removeItem(key);
      return null;
    }

    const orderedFieldIds = Array.isArray(parsed.orderedFieldIds)
      ? parsed.orderedFieldIds.filter((id): id is string => typeof id === "string")
      : null;

    const baseOrderBaseline = Array.isArray(parsed.baseOrderBaseline)
      ? parsed.baseOrderBaseline.filter((id): id is string => typeof id === "string")
      : null;

    const baseFieldUpdatedAts: Record<string, string | null> = {};
    if (isPlainObject(parsed.baseFieldUpdatedAts)) {
      for (const [k, v] of Object.entries(parsed.baseFieldUpdatedAts)) {
        baseFieldUpdatedAts[k] = typeof v === "string" ? v : null;
      }
    }

    const unconfirmedTimedOut = isPlainObject(parsed.unconfirmedTimedOut)
      ? (parsed.unconfirmedTimedOut as unknown as UnconfirmedTimedOutOperation)
      : null;

    return {
      version: 1,
      userId,
      formId,
      savedAt: parsed.savedAt,
      baseFormUpdatedAt: typeof parsed.baseFormUpdatedAt === "string" ? parsed.baseFormUpdatedAt : null,
      baseFieldUpdatedAts,
      baseOrderUpdatedAt:
        typeof parsed.baseOrderUpdatedAt === "string"
          ? parsed.baseOrderUpdatedAt
          : parsed.baseOrderUpdatedAt === null
            ? null
            : undefined,
      baseOrderBaseline,
      formPatch: parsed.formPatch as BuilderFormPatch,
      fieldPatches: parsed.fieldPatches as Record<string, BuilderFieldPatch>,
      orderedFieldIds,
      unconfirmedTimedOut,
    };
  } catch {
    return null;
  }
}

export function saveRecoveryDraft(storage: StorageAdapter | null, draft: RecoveryDraft): void {
  if (!storage || !draft.userId || !draft.formId) return;

  const isEmpty =
    !hasAnyKeys(draft.formPatch) &&
    !hasAnyKeys(draft.fieldPatches) &&
    draft.orderedFieldIds === null &&
    !draft.unconfirmedTimedOut;

  if (isEmpty) {
    clearRecoveryDraft(storage, draft.userId, draft.formId);
    return;
  }

  try {
    storage.setItem(buildRecoveryKey(draft.userId, draft.formId), JSON.stringify(draft));
  } catch {
    // Ignore storage quota or private-mode failures; in-memory edits continue working.
  }
}

export function clearRecoveryDraft(
  storage: StorageAdapter | null,
  userId: string,
  formId: string,
): void {
  if (!storage || !userId || !formId) return;
  try {
    storage.removeItem(buildRecoveryKey(userId, formId));
  } catch {
    // Ignore storage access errors.
  }
}

/**
 * Validates a locally stored draft against the freshly fetched server state.
 * - If a timed-out operation committed on the server (server matches base + timedOutPatch),
 *   auto-reconciles and preserves any newer unpersisted local edits.
 * - If another tab/user modified the server state more recently, stale local edits are
 *   NOT auto-applied over newer server data; instead they are surfaced in `conflictingDraft`
 *   so the user can resolve explicitly without silent data loss.
 */
export function reconcileRecoveryDraft(
  draft: RecoveryDraft,
  serverForm: RecoveryServerForm,
  serverFields: RecoveryServerField[],
): ReconciledRecovery {
  if (draft.formId !== serverForm.id) {
    return {
      formPatch: {},
      fieldPatches: {},
      orderedFieldIds: null,
      discardedStale: false,
      hasChanges: false,
      hasConflicts: false,
      conflictingDraft: { fieldPatches: {}, orderedFieldIds: null },
    };
  }

  let discardedStale = false;
  let formPatch: BuilderFormPatch = {};
  const conflictingDraft: ConflictingRecoveryDraft = {
    fieldPatches: {},
    orderedFieldIds: null,
  };

  if (hasAnyKeys(draft.formPatch)) {
    if (isServerNewer(serverForm.updatedAt, draft.baseFormUpdatedAt)) {
      const timedOut = draft.unconfirmedTimedOut;
      if (
        timedOut?.type === "form" &&
        doesServerFormMatchPatch(serverForm, timedOut.baseForm, timedOut.patch)
      ) {
        formPatch = pruneFormPatchAgainstServer(draft.formPatch, serverForm);
      } else {
        discardedStale = true;
        const remaining = pruneFormPatchAgainstServer(draft.formPatch, serverForm);
        if (hasAnyKeys(remaining)) {
          conflictingDraft.formPatch = remaining;
        }
      }
    } else {
      formPatch = pruneFormPatchAgainstServer(draft.formPatch, serverForm);
    }
  }

  const fieldsById = new Map(serverFields.map((field) => [field.id, field]));
  const fieldPatches: Record<string, BuilderFieldPatch> = {};

  for (const [fieldId, rawPatch] of Object.entries(draft.fieldPatches)) {
    const serverField = fieldsById.get(fieldId);
    if (!serverField) continue;

    if (isServerNewer(serverField.updatedAt, draft.baseFieldUpdatedAts[fieldId])) {
      const timedOut = draft.unconfirmedTimedOut;
      if (
        timedOut?.type === "field" &&
        timedOut.fieldId === fieldId &&
        doesServerFieldMatchPatch(serverField, timedOut.baseField, timedOut.patch)
      ) {
        const pruned = pruneFieldPatchAgainstServer(rawPatch, serverField);
        if (hasAnyKeys(pruned)) {
          fieldPatches[fieldId] = pruned;
        }
      } else {
        discardedStale = true;
        const remaining = pruneFieldPatchAgainstServer(rawPatch, serverField);
        if (hasAnyKeys(remaining)) {
          conflictingDraft.fieldPatches[fieldId] = remaining;
        }
      }
      continue;
    }

    const pruned = pruneFieldPatchAgainstServer(rawPatch, serverField);
    if (hasAnyKeys(pruned)) {
      fieldPatches[fieldId] = pruned;
    }
  }

  let orderedFieldIds: string[] | null = null;
  if (draft.orderedFieldIds && draft.orderedFieldIds.length === serverFields.length) {
    const requestedSet = new Set(draft.orderedFieldIds);
    const serverSorted = [...serverFields].sort(
      (a, b) => parseFloat(a.index) - parseFloat(b.index),
    );
    const serverIds = serverSorted.map((f) => f.id);
    const isExactPermutation =
      requestedSet.size === serverFields.length && serverIds.every((id) => requestedSet.has(id));
    const differsFromServer = !ordersEqual(draft.orderedFieldIds, serverIds);

    if (isExactPermutation && differsFromServer) {
      const orderBaseUpdatedAt =
        draft.baseOrderUpdatedAt !== undefined ? draft.baseOrderUpdatedAt : draft.baseFormUpdatedAt;
      const orderChangedOnServer =
        isServerNewer(serverForm.updatedAt, orderBaseUpdatedAt) ||
        (!!draft.baseOrderBaseline && !ordersEqual(serverIds, draft.baseOrderBaseline));

      if (orderChangedOnServer) {
        const timedOut = draft.unconfirmedTimedOut;
        const explainedByTimedOutReorder =
          timedOut?.type === "reorder" &&
          ordersEqual(serverIds, timedOut.orderedFieldIds) &&
          doesServerFormMatchPatch(serverForm, timedOut.baseForm, {});

        if (explainedByTimedOutReorder) {
          orderedFieldIds = [...draft.orderedFieldIds];
        } else {
          discardedStale = true;
          conflictingDraft.orderedFieldIds = [...draft.orderedFieldIds];
        }
      } else {
        orderedFieldIds = [...draft.orderedFieldIds];
      }
    }
  }

  const hasChanges =
    hasAnyKeys(formPatch) || hasAnyKeys(fieldPatches) || orderedFieldIds !== null;
  const hasConflicts =
    !!conflictingDraft.formPatch ||
    hasAnyKeys(conflictingDraft.fieldPatches) ||
    conflictingDraft.orderedFieldIds !== null;

  return {
    formPatch,
    fieldPatches,
    orderedFieldIds,
    discardedStale,
    hasChanges,
    hasConflicts,
    conflictingDraft,
  };
}
