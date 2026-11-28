import {
  clearRecoveryDraft,
  doesServerFieldMatchPatch,
  doesServerFormMatchPatch,
  isServerNewer,
  loadRecoveryDraft,
  ordersEqual,
  reconcileRecoveryDraft,
  saveRecoveryDraft,
  toIsoTimestamp,
  type BuilderFieldPatch,
  type BuilderFieldType,
  type BuilderFormPatch,
  type ConflictingRecoveryDraft,
  type StorageAdapter,
  type UnconfirmedTimedOutOperation,
} from "./builder-recovery";

export type { BuilderFieldPatch, BuilderFieldType, BuilderFormPatch };

export type SaveState = "saved" | "unsaved" | "saving" | "error";

export type SaveErrorKind =
  | "transient"
  | "unauthorized"
  | "forbidden"
  | "conflict"
  | "validation"
  | "not_found";

export interface AutosaveErrorInfo {
  kind: SaveErrorKind;
  retryable: boolean;
  message: string;
  code?: string;
  retryAfterMs?: number;
}

export interface FlushResult {
  ok: boolean;
  reason: "saved" | "nothing_pending" | "offline" | "invalid_draft" | "error" | "retrying" | "disposed";
  error?: AutosaveErrorInfo | null;
}

export class AutosavePrerequisiteError extends Error {
  public readonly flushResult: FlushResult;
  public readonly autosaveError: AutosaveErrorInfo | null;

  constructor(flushResult: FlushResult) {
    super(
      flushResult.error?.message ??
        (flushResult.reason === "offline"
          ? "Cannot complete action while offline with unsaved changes."
          : flushResult.reason === "invalid_draft"
            ? "Fix invalid field edits before continuing."
            : "Pending changes must be saved before continuing."),
    );
    this.name = "AutosavePrerequisiteError";
    this.flushResult = flushResult;
    this.autosaveError = flushResult.error ?? null;
  }
}

export interface BuilderServerForm {
  id: string;
  title: string;
  description?: string | null;
  status: "DRAFT" | "PUBLISHED";
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
}

export interface BuilderServerField {
  id: string;
  label: string;
  labelKey: string;
  type: string;
  description?: string | null;
  placeholder?: string | null;
  isRequired: boolean;
  index: string;
  updatedAt?: Date | string | null;
}

export interface AutosaveUpdateFormPayload extends BuilderFormPatch {
  formId: string;
  status?: "DRAFT" | "PUBLISHED";
  expectedUpdatedAt?: string | null;
}

export interface AutosaveUpdateFieldPayload extends BuilderFieldPatch {
  fieldId: string;
  expectedUpdatedAt?: string | null;
}

export interface AutosaveReorderFieldsPayload {
  formId: string;
  orderedFieldIds: string[];
  expectedUpdatedAt?: string | null;
}

export interface AutosaveTransport {
  updateForm(payload: AutosaveUpdateFormPayload): Promise<{ id: string; updatedAt?: Date | string | null }>;
  updateField(payload: AutosaveUpdateFieldPayload): Promise<{ id: string; updatedAt?: Date | string | null }>;
  reorderFields(payload: AutosaveReorderFieldsPayload): Promise<{ ok: boolean; updatedAt?: Date | string | null }>;
  fetchFormState(formId: string): Promise<{ form: BuilderServerForm; fields: BuilderServerField[] }>;
}

export interface TimerAdapter {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AutosaveOptions {
  formId: string;
  userId?: string | null;
  transport: AutosaveTransport;
  storage?: StorageAdapter | null;
  timers?: TimerAdapter;
  now?: () => number;
  debounceMs?: number;
  requestTimeoutMs?: number;
  retryDelaysMs?: number[];
  random?: () => number;
  initialOnline?: boolean;
  onServerCommitted?: () => void;
  onError?: (error: AutosaveErrorInfo) => void;
}

export interface AutosaveSnapshot {
  initialized: boolean;
  saveState: SaveState;
  hasUnsavedChanges: boolean;
  isSaving: boolean;
  isOnline: boolean;
  retryCount: number;
  isRetrying: boolean;
  error: AutosaveErrorInfo | null;
  hasConflict: boolean;
  invalidFieldIds: string[];
  form: BuilderServerForm | null;
  fields: BuilderServerField[];
  orderedFieldIds: string[] | null;
  lastSavedAt: number | null;
  recoveryRestored: boolean;
  recoveryDiscardedStale: boolean;
  formDeleted: boolean;
}

const DEFAULT_DEBOUNCE_MS = 400;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_DELAYS_MS = [1000, 2000, 4000];
export const MAX_RETRY_DELAY_MS = 60_000;

const defaultTimers: TimerAdapter = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function readHeaderValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const maybeHeaders = headers as { get?: unknown };
  if (typeof maybeHeaders.get === "function") {
    const val = (maybeHeaders as { get: (k: string) => unknown }).get(name);
    return typeof val === "string" ? val : undefined;
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === target && typeof v === "string") {
      return v;
    }
  }
  return undefined;
}

function parseRetryAfterHeaderMs(rawHeader: string | undefined, nowMs: number): number | undefined {
  if (!rawHeader) return undefined;
  const trimmed = rawHeader.trim();
  if (!trimmed) return undefined;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.ceil(seconds * 1000);
    }
  }

  const parsedDateMs = Date.parse(trimmed);
  if (!Number.isNaN(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }
  return undefined;
}

export function extractRetryAfterMs(error: unknown, nowMs: number = Date.now()): number | undefined {
  if (!error || typeof error !== "object") return undefined;

  let bestMs: number | undefined;
  const considerMs = (candidate: number | undefined) => {
    if (candidate === undefined || !Number.isFinite(candidate) || candidate < 0) return;
    bestMs = bestMs === undefined ? candidate : Math.max(bestMs, candidate);
  };

  const errObj = error as {
    retryAfter?: unknown;
    data?: { retryAfter?: unknown };
    headers?: unknown;
    response?: { headers?: unknown };
    meta?: { response?: { headers?: unknown } };
  };

  const dataRetryAfter = errObj.data?.retryAfter;
  if (typeof dataRetryAfter === "number" && Number.isFinite(dataRetryAfter) && dataRetryAfter >= 0) {
    considerMs(Math.ceil(dataRetryAfter * 1000));
  } else if (typeof dataRetryAfter === "string") {
    considerMs(parseRetryAfterHeaderMs(dataRetryAfter, nowMs));
  }

  const topRetryAfter = errObj.retryAfter;
  if (typeof topRetryAfter === "number" && Number.isFinite(topRetryAfter) && topRetryAfter >= 0) {
    considerMs(Math.ceil(topRetryAfter * 1000));
  } else if (typeof topRetryAfter === "string") {
    considerMs(parseRetryAfterHeaderMs(topRetryAfter, nowMs));
  }

  considerMs(parseRetryAfterHeaderMs(readHeaderValue(errObj.meta?.response?.headers, "retry-after"), nowMs));
  considerMs(parseRetryAfterHeaderMs(readHeaderValue(errObj.response?.headers, "retry-after"), nowMs));
  considerMs(parseRetryAfterHeaderMs(readHeaderValue(errObj.headers, "retry-after"), nowMs));

  return bestMs;
}

function extractErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const maybeData = (error as { data?: { code?: unknown } }).data;
  if (maybeData && typeof maybeData.code === "string") return maybeData.code;
  const maybeCode = (error as { code?: unknown }).code;
  if (typeof maybeCode === "string") return maybeCode;
  return undefined;
}

function extractHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const maybeData = (error as { data?: { httpStatus?: unknown } }).data;
  if (maybeData && typeof maybeData.httpStatus === "number") return maybeData.httpStatus;
  const maybeStatus = (error as { status?: unknown }).status;
  if (typeof maybeStatus === "number") return maybeStatus;
  return undefined;
}

function extractMessage(error: unknown): string {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return "";
}

export function classifySaveError(error: unknown, nowMs: number = Date.now()): AutosaveErrorInfo {
  const code = extractErrorCode(error);
  const httpStatus = extractHttpStatus(error);
  const retryAfterMs = extractRetryAfterMs(error, nowMs);
  const raw = extractMessage(error);
  const lower = raw.toLowerCase();

  if (code === "UNAUTHORIZED" || httpStatus === 401 || lower.includes("not logged in") || lower.includes("expired session")) {
    return {
      kind: "unauthorized",
      retryable: false,
      code: code ?? "UNAUTHORIZED",
      message: "Your session has expired. Sign in again to save pending changes.",
    };
  }

  if (code === "FORBIDDEN" || httpStatus === 403 || lower.includes("permission")) {
    return {
      kind: "forbidden",
      retryable: false,
      code: code ?? "FORBIDDEN",
      message: "You don't have permission to modify this form.",
    };
  }

  if (code === "CONFLICT" || httpStatus === 409 || lower.includes("modified elsewhere")) {
    return {
      kind: "conflict",
      retryable: false,
      code: code ?? "CONFLICT",
      message: "This form was updated elsewhere. Choose Keep mine or Use server.",
    };
  }

  if (code === "NOT_FOUND" || httpStatus === 404 || lower.includes("does not exist")) {
    return {
      kind: "not_found",
      retryable: false,
      code: code ?? "NOT_FOUND",
      message: "This item no longer exists.",
    };
  }

  if (
    code === "BAD_REQUEST" ||
    code === "PARSE_ERROR" ||
    code === "UNPROCESSABLE_CONTENT" ||
    code === "PAYLOAD_TOO_LARGE" ||
    httpStatus === 400 ||
    httpStatus === 413 ||
    httpStatus === 422 ||
    lower.includes("cannot be empty") ||
    lower.includes("cannot change field type from password")
  ) {
    return {
      kind: "validation",
      retryable: false,
      code: code ?? "BAD_REQUEST",
      message: raw || "Some changes could not be validated.",
    };
  }

  if (code === "TOO_MANY_REQUESTS" || httpStatus === 429) {
    return {
      kind: "transient",
      retryable: true,
      code: code ?? "TOO_MANY_REQUESTS",
      retryAfterMs,
      message: "Too many save requests. Your changes are kept locally and will retry shortly.",
    };
  }

  if (code === "SERVICE_UNAVAILABLE" || httpStatus === 503) {
    return {
      kind: "transient",
      retryable: true,
      code: code ?? "SERVICE_UNAVAILABLE",
      retryAfterMs,
      message: "Server temporarily unavailable. Your changes are kept locally.",
    };
  }

  if (
    code === "TIMEOUT" ||
    code === "INTERNAL_SERVER_ERROR" ||
    code === "BAD_GATEWAY" ||
    code === "GATEWAY_TIMEOUT" ||
    (httpStatus !== undefined && (httpStatus >= 500 || httpStatus === 408)) ||
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("abort") ||
    lower.includes("fetch") ||
    lower.includes("network") ||
    lower.includes("offline") ||
    lower.includes("econn")
  ) {
    return {
      kind: "transient",
      retryable: true,
      code,
      retryAfterMs,
      message: "Connection issue while saving. Your changes are kept locally.",
    };
  }

  return {
    kind: "transient",
    retryable: true,
    code,
    retryAfterMs,
    message: "Couldn't save right now. Your changes are kept locally.",
  };
}

function byIndex(a: BuilderServerField, b: BuilderServerField): number {
  return parseFloat(a.index) - parseFloat(b.index);
}

function hasKeys(obj: object | null | undefined): boolean {
  return !!obj && Object.keys(obj).length > 0;
}

class SaveTimeoutError extends Error {
  public readonly code = "TIMEOUT";
  constructor(ms: number) {
    super(`Save request timed out after ${ms}ms`);
    this.name = "SaveTimeoutError";
  }
}

export class BuilderAutosaveController {
  private readonly formId: string;
  private userId: string | null;
  private readonly transport: AutosaveTransport;
  private readonly storage: StorageAdapter | null;
  private readonly timers: TimerAdapter;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly requestTimeoutMs: number;
  private readonly retryDelaysMs: number[];
  private readonly random: () => number;
  private readonly onServerCommitted?: () => void;
  private readonly onError?: (error: AutosaveErrorInfo) => void;

  private initialized = false;
  private disposed = false;
  private formDeleted = false;
  private isOnline: boolean;

  private serverForm: BuilderServerForm | null = null;
  private serverFields = new Map<string, BuilderServerField>();

  private pendingFormPatch: BuilderFormPatch & { status?: "DRAFT" | "PUBLISHED" } = {};
  private pendingFieldPatches = new Map<string, BuilderFieldPatch>();
  private pendingReorder: string[] | null = null;
  private pendingOrderBaseUpdatedAt: string | null = null;
  private pendingOrderBaseline: string[] | null = null;
  private invalidFieldDraftLabels = new Map<string, string>();

  private inFlightFormPatch: (BuilderFormPatch & { status?: "DRAFT" | "PUBLISHED" }) | null = null;
  private inFlightFieldPatch: { fieldId: string; patch: BuilderFieldPatch } | null = null;
  private inFlightReorder: string[] | null = null;

  /**
   * When a request times out, we do not know whether the server committed it.
   * Before any retry or recovery discard, we fetch authoritative server state
   * and compare against this record.
   */
  private pendingTimeoutReconciliation: UnconfirmedTimedOutOperation | null = null;
  /**
   * Holds a local draft that conflicted with newer server edits detected on
   * load/reconciliation, preserving it for explicit user resolution without
   * auto-overwriting the newer server state.
   */
  private unappliedConflictDraft: ConflictingRecoveryDraft | null = null;

  private latestRevision = 0;
  private persistedRevision = 0;
  private isDispatching = false;
  private activeAttemptToken = 0;
  private flushRequestedWhileDispatching = false;

  private debounceTimer: unknown = null;
  private retryTimer: unknown = null;
  private retryCount = 0;
  private rateLimitedUntilMs = 0;
  private lastError: AutosaveErrorInfo | null = null;
  private lastSavedAt: number | null = null;

  private recoveryChecked = false;
  private recoveryRestored = false;
  private recoveryDiscardedStale = false;

  private listeners = new Set<(snapshot: AutosaveSnapshot) => void>();
  private cachedSnapshot: AutosaveSnapshot | null = null;
  private idleWaiters: Array<() => void> = [];
  private exclusiveChain: Promise<unknown> = Promise.resolve();

  constructor(options: AutosaveOptions) {
    this.formId = options.formId;
    this.userId = options.userId ?? null;
    this.transport = options.transport;
    this.storage = options.storage ?? null;
    this.timers = options.timers ?? defaultTimers;
    this.now = options.now ?? (() => Date.now());
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.random = options.random ?? (() => Math.random());
    this.isOnline = options.initialOnline ?? true;
    this.onServerCommitted = options.onServerCommitted;
    this.onError = options.onError;
  }

  public setUserId(userId: string | null): void {
    if (this.userId === userId) return;
    this.userId = userId;
    if (this.initialized && this.serverForm && !this.recoveryChecked && userId) {
      this.tryRestoreRecovery();
      this.emit();
    }
  }

  public subscribe(listener: (snapshot: AutosaveSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): AutosaveSnapshot {
    if (this.cachedSnapshot) return this.cachedSnapshot;

    const form = this.computeEffectiveForm();
    const fields = this.computeEffectiveFields();
    const hasUnsaved = this.hasUnsavedWork();
    const isSaving = this.isDispatching;
    const isRetrying = this.retryTimer !== null;

    let saveState: SaveState = "saved";
    if (isSaving) {
      saveState = "saving";
    } else if (this.lastError !== null) {
      saveState = "error";
    } else if (hasUnsaved) {
      saveState = "unsaved";
    }

    this.cachedSnapshot = {
      initialized: this.initialized,
      saveState,
      hasUnsavedChanges: hasUnsaved,
      isSaving,
      isOnline: this.isOnline,
      retryCount: this.retryCount,
      isRetrying,
      error: this.lastError,
      hasConflict: this.lastError?.kind === "conflict" || this.unappliedConflictDraft !== null,
      invalidFieldIds: Array.from(this.invalidFieldDraftLabels.keys()),
      form,
      fields,
      orderedFieldIds: this.pendingReorder ?? this.inFlightReorder,
      lastSavedAt: this.lastSavedAt,
      recoveryRestored: this.recoveryRestored,
      recoveryDiscardedStale: this.recoveryDiscardedStale,
      formDeleted: this.formDeleted,
    };

    return this.cachedSnapshot;
  }

  public initialize(serverForm: BuilderServerForm, serverFields: BuilderServerField[]): void {
    if (this.disposed) return;

    // Never let a background query refetch clobber baselines while a save,
    // timeout reconciliation, or unresolved conflict is active.
    if (
      this.initialized &&
      (this.isDispatching ||
        this.pendingTimeoutReconciliation !== null ||
        this.lastError?.kind === "conflict" ||
        this.unappliedConflictDraft !== null)
    ) {
      return;
    }

    this.serverForm = { ...serverForm };
    this.serverFields = new Map(serverFields.map((field) => [field.id, { ...field }]));
    this.initialized = true;
    this.formDeleted = false;

    this.prunePendingFormPatch();
    for (const fieldId of Array.from(this.pendingFieldPatches.keys())) {
      if (!this.serverFields.has(fieldId)) {
        this.pendingFieldPatches.delete(fieldId);
        this.invalidFieldDraftLabels.delete(fieldId);
      } else {
        this.prunePendingFieldPatch(fieldId);
      }
    }

    if (!this.recoveryChecked && this.userId) {
      this.tryRestoreRecovery();
    }

    this.emit();
  }

  public markFormMissing(): void {
    if (this.disposed) return;
    this.formDeleted = true;
    this.clearTimers();
    this.pendingFormPatch = {};
    this.pendingFieldPatches.clear();
    this.pendingReorder = null;
    this.pendingOrderBaseUpdatedAt = null;
    this.pendingOrderBaseline = null;
    this.pendingTimeoutReconciliation = null;
    this.unappliedConflictDraft = null;
    this.invalidFieldDraftLabels.clear();
    if (this.userId) {
      clearRecoveryDraft(this.storage, this.userId, this.formId);
    }
    this.emit();
  }

  public queueFormPatch(
    patch: BuilderFormPatch & { status?: "DRAFT" | "PUBLISHED" },
    options?: { immediate?: boolean },
  ): void {
    if (this.disposed || !this.initialized || !this.serverForm || this.formDeleted) return;

    const merged = { ...this.pendingFormPatch };
    if (patch.title !== undefined) {
      if (patch.title.trim().length === 0) {
        return;
      }
      merged.title = patch.title;
    }
    if (patch.description !== undefined) {
      merged.description = patch.description;
    }
    if (patch.status !== undefined) {
      merged.status = patch.status;
    }

    this.pendingFormPatch = merged;
    this.prunePendingFormPatch();

    if (hasKeys(this.pendingFormPatch)) {
      this.schedulePendingEdit(Boolean(options?.immediate));
    } else {
      this.persistRecoveryDraft();
      if (!this.hasUnsavedWork() && !this.isDispatching) {
        this.clearDebounceTimer();
        if (this.lastError?.kind !== "conflict") {
          this.lastError = null;
        }
      }
    }

    this.emit();
  }

  public queueFieldPatch(
    fieldId: string,
    patch: BuilderFieldPatch,
    options?: { immediate?: boolean },
  ): void {
    if (this.disposed || !this.initialized || this.formDeleted) return;
    if (!this.serverFields.has(fieldId)) return;

    const existing = this.pendingFieldPatches.get(fieldId) ?? {};
    const merged: BuilderFieldPatch = { ...existing };

    if (patch.label !== undefined) {
      if (patch.label.trim().length === 0) {
        this.invalidFieldDraftLabels.set(fieldId, patch.label);
        delete merged.label;
      } else {
        this.invalidFieldDraftLabels.delete(fieldId);
        merged.label = patch.label;
      }
    }
    if (patch.type !== undefined) merged.type = patch.type;
    if (patch.description !== undefined) merged.description = patch.description;
    if (patch.placeholder !== undefined) merged.placeholder = patch.placeholder;
    if (patch.isRequired !== undefined) merged.isRequired = patch.isRequired;

    if (hasKeys(merged)) {
      this.pendingFieldPatches.set(fieldId, merged);
    } else {
      this.pendingFieldPatches.delete(fieldId);
    }

    this.prunePendingFieldPatch(fieldId);

    if (this.pendingFieldPatches.has(fieldId)) {
      this.schedulePendingEdit(Boolean(options?.immediate));
    } else {
      this.persistRecoveryDraft();
      if (!this.hasUnsavedWork() && !this.isDispatching) {
        this.clearDebounceTimer();
        if (this.lastError?.kind !== "conflict") {
          this.lastError = null;
        }
      }
    }

    this.emit();
  }

  public queueReorder(orderedFieldIds: string[], options?: { immediate?: boolean }): void {
    if (this.disposed || !this.initialized || this.formDeleted) return;

    const currentServerOrder = Array.from(this.serverFields.values())
      .sort(byIndex)
      .map((f) => f.id);
    const baselineIds = this.inFlightReorder ?? currentServerOrder;

    if (ordersEqual(baselineIds, orderedFieldIds)) {
      this.pendingReorder = null;
      this.pendingOrderBaseUpdatedAt = null;
      this.pendingOrderBaseline = null;
      this.persistRecoveryDraft();
      this.emit();
      return;
    }

    this.pendingReorder = [...orderedFieldIds];
    if (this.pendingOrderBaseline === null) {
      this.pendingOrderBaseUpdatedAt = toIsoTimestamp(this.serverForm?.updatedAt);
      this.pendingOrderBaseline = [...currentServerOrder];
    }
    this.schedulePendingEdit(options?.immediate ?? true);

    this.emit();
  }

  private isBackoffProtectedError(error: AutosaveErrorInfo | null): boolean {
    return error?.code === "TOO_MANY_REQUESTS" || error?.code === "SERVICE_UNAVAILABLE";
  }

  private schedulePendingEdit(immediate: boolean): void {
    this.latestRevision += 1;
    const isBackoffActive =
      this.isBackoffProtectedError(this.lastError) || this.now() < this.rateLimitedUntilMs;

    if (!isBackoffActive) {
      if (this.lastError && this.lastError.kind !== "conflict") {
        this.lastError = null;
      }
      this.retryCount = 0;
      this.clearRetryTimer();
    }

    this.persistRecoveryDraft();

    if (immediate) {
      void this.flush({ forceRetry: !isBackoffActive });
    } else if (isBackoffActive && this.retryTimer !== null) {
      // Keep the active 429 / 503 retry timer rather than resetting backoff.
      return;
    } else {
      this.scheduleDebounce();
    }
  }

  public cancelFieldPending(fieldId: string): void {
    let changed = false;
    if (this.pendingFieldPatches.delete(fieldId)) changed = true;
    if (this.invalidFieldDraftLabels.delete(fieldId)) changed = true;
    if (this.pendingReorder) {
      this.pendingReorder = this.pendingReorder.filter((id) => id !== fieldId);
      if (this.pendingReorder.length === 0) {
        this.pendingReorder = null;
        this.pendingOrderBaseUpdatedAt = null;
        this.pendingOrderBaseline = null;
      }
      changed = true;
    }
    if (changed) {
      this.persistRecoveryDraft();
      this.emit();
    }
  }

  public async flush(options?: { forceRetry?: boolean }): Promise<FlushResult> {
    if (this.disposed || !this.initialized || this.formDeleted) {
      return { ok: false, reason: "disposed", error: this.lastError };
    }

    this.clearDebounceTimer();

    if (this.invalidFieldDraftLabels.size > 0) {
      const error: AutosaveErrorInfo = {
        kind: "validation",
        retryable: false,
        message: "Label cannot be empty.",
      };
      return { ok: false, reason: "invalid_draft", error };
    }

    if (this.unappliedConflictDraft !== null) {
      return { ok: false, reason: "error", error: this.lastError };
    }

    if (!this.hasPersistablePendingWork() && !this.pendingTimeoutReconciliation && !this.isDispatching) {
      if (this.lastError !== null && !options?.forceRetry) {
        return { ok: false, reason: "error", error: this.lastError };
      }
      return { ok: true, reason: "nothing_pending" };
    }

    if (!this.isOnline) {
      this.lastError = {
        kind: "transient",
        retryable: true,
        message: "You are offline. Changes are saved locally and will sync when back online.",
      };
      this.emit();
      return { ok: false, reason: "offline", error: this.lastError };
    }

    if (this.lastError && !this.lastError.retryable && !options?.forceRetry) {
      return { ok: false, reason: "error", error: this.lastError };
    }

    if (options?.forceRetry) {
      this.clearRetryTimer();
      this.retryCount = 0;
      this.rateLimitedUntilMs = 0;
      this.lastError = null;
    }

    if (this.isDispatching) {
      this.flushRequestedWhileDispatching = true;
      await this.waitForIdle();
    }

    // Drain any remaining work if not blocked by an active error/retry/offline state.
    while (
      !this.disposed &&
      !this.formDeleted &&
      this.isOnline &&
      (this.hasPersistablePendingWork() || this.pendingTimeoutReconciliation !== null) &&
      this.retryTimer === null &&
      this.lastError === null
    ) {
      await this.drainLoop();
    }

    if (this.disposed || this.formDeleted) {
      return { ok: false, reason: "disposed", error: this.lastError };
    }
    if (this.invalidFieldDraftLabels.size > 0) {
      return {
        ok: false,
        reason: "invalid_draft",
        error: { kind: "validation", retryable: false, message: "Label cannot be empty." },
      };
    }
    if (this.retryTimer !== null) {
      return { ok: false, reason: "retrying", error: this.lastError };
    }
    if (this.lastError !== null || this.unappliedConflictDraft !== null) {
      return { ok: false, reason: "error", error: this.lastError };
    }
    if (!this.isOnline && this.hasPersistablePendingWork()) {
      return { ok: false, reason: "offline", error: this.lastError };
    }
    if (this.hasPersistablePendingWork() || this.pendingTimeoutReconciliation !== null) {
      return { ok: false, reason: "error", error: this.lastError };
    }

    return { ok: true, reason: "saved" };
  }

  public retry(): Promise<FlushResult> {
    if (this.lastError?.kind === "conflict") {
      return this.resolveConflictKeepMine();
    }
    return this.flush({ forceRetry: true });
  }

  /**
   * Resolves a conflict in favor of the user's preserved local edits by
   * refreshing the authoritative server `updatedAt` baseline and retrying
   * the user's local draft on top of it.
   */
  public async resolveConflictKeepMine(): Promise<FlushResult> {
    if (this.disposed || !this.initialized || this.formDeleted) {
      return { ok: false, reason: "disposed", error: this.lastError };
    }
    if (!this.isOnline) {
      return { ok: false, reason: "offline", error: this.lastError };
    }

    if (this.isDispatching) {
      await this.waitForIdle();
    }

    try {
      const attemptToken = ++this.activeAttemptToken;
      const fresh = await this.runWithTimeout(
        () => this.transport.fetchFormState(this.formId),
        attemptToken,
      );

      this.serverForm = { ...fresh.form };
      this.serverFields = new Map(fresh.fields.map((field) => [field.id, { ...field }]));

      if (this.unappliedConflictDraft) {
        if (this.unappliedConflictDraft.formPatch) {
          this.pendingFormPatch = {
            ...this.unappliedConflictDraft.formPatch,
            ...this.pendingFormPatch,
          };
        }
        for (const [fieldId, patch] of Object.entries(this.unappliedConflictDraft.fieldPatches)) {
          if (this.serverFields.has(fieldId)) {
            this.pendingFieldPatches.set(fieldId, {
              ...patch,
              ...(this.pendingFieldPatches.get(fieldId) ?? {}),
            });
          }
        }
        if (this.unappliedConflictDraft.orderedFieldIds && !this.pendingReorder) {
          const validSet = new Set(this.unappliedConflictDraft.orderedFieldIds);
          if (
            validSet.size === this.serverFields.size &&
            Array.from(this.serverFields.keys()).every((id) => validSet.has(id))
          ) {
            this.pendingReorder = [...this.unappliedConflictDraft.orderedFieldIds];
            this.pendingOrderBaseUpdatedAt = toIsoTimestamp(fresh.form.updatedAt);
            this.pendingOrderBaseline = fresh.fields.sort(byIndex).map((f) => f.id);
          }
        }
        this.unappliedConflictDraft = null;
      }

      this.pendingTimeoutReconciliation = null;
      this.pendingOrderBaseUpdatedAt = toIsoTimestamp(fresh.form.updatedAt);
      this.pendingOrderBaseline = [...fresh.fields].sort(byIndex).map((f) => f.id);

      this.prunePendingFormPatch();
      for (const fieldId of Array.from(this.pendingFieldPatches.keys())) {
        if (!this.serverFields.has(fieldId)) {
          this.pendingFieldPatches.delete(fieldId);
        } else {
          this.prunePendingFieldPatch(fieldId);
        }
      }

      this.lastError = null;
      this.retryCount = 0;
      this.clearRetryTimer();
      this.persistRecoveryDraft();
      this.emit();

      return await this.flush({ forceRetry: true });
    } catch (err) {
      const classified = classifySaveError(err);
      this.lastError = classified;
      this.emit();
      return { ok: false, reason: "error", error: classified };
    }
  }

  /**
   * Resolves a conflict in favor of the authoritative server state, discarding
   * conflicting local pending edits and clearing recovery storage.
   */
  public async resolveConflictUseServer(): Promise<FlushResult> {
    if (this.disposed || !this.initialized || this.formDeleted) {
      return { ok: false, reason: "disposed", error: this.lastError };
    }

    if (this.isDispatching) {
      await this.waitForIdle();
    }

    try {
      const attemptToken = ++this.activeAttemptToken;
      const fresh = await this.runWithTimeout(
        () => this.transport.fetchFormState(this.formId),
        attemptToken,
      );

      this.serverForm = { ...fresh.form };
      this.serverFields = new Map(fresh.fields.map((field) => [field.id, { ...field }]));
      this.pendingFormPatch = {};
      this.pendingFieldPatches.clear();
      this.pendingReorder = null;
      this.pendingOrderBaseUpdatedAt = null;
      this.pendingOrderBaseline = null;
      this.pendingTimeoutReconciliation = null;
      this.unappliedConflictDraft = null;
      this.invalidFieldDraftLabels.clear();
      this.lastError = null;
      this.retryCount = 0;
      this.clearTimers();

      if (this.userId) {
        clearRecoveryDraft(this.storage, this.userId, this.formId);
      }

      this.onServerCommitted?.();
      this.emit();
      return { ok: true, reason: "saved" };
    } catch (err) {
      const classified = classifySaveError(err);
      this.lastError = classified;
      this.emit();
      return { ok: false, reason: "error", error: classified };
    }
  }

  public handleVisibilityChange(hidden: boolean): void {
    if (this.disposed || !this.initialized) return;
    if (hidden) {
      this.persistRecoveryDraft();
      if (this.debounceTimer !== null && this.hasPersistablePendingWork()) {
        void this.flush();
      }
    } else if (
      (this.hasPersistablePendingWork() || this.pendingTimeoutReconciliation !== null) &&
      this.isOnline &&
      !this.isDispatching &&
      (!this.lastError || this.lastError.retryable) &&
      this.debounceTimer === null &&
      this.retryTimer === null
    ) {
      void this.flush();
    }
  }

  public handleOnlineStatus(online: boolean): void {
    if (this.disposed) return;
    this.isOnline = online;

    if (!online) {
      this.clearRetryTimer();
      if (this.hasPersistablePendingWork() || this.pendingTimeoutReconciliation !== null) {
        this.lastError = {
          kind: "transient",
          retryable: true,
          message: "You are offline. Changes are saved locally and will sync when back online.",
        };
      }
      this.emit();
      return;
    }

    if (
      (this.hasPersistablePendingWork() || this.pendingTimeoutReconciliation !== null) &&
      (!this.lastError || this.lastError.retryable)
    ) {
      void this.flush({ forceRetry: true });
    } else {
      if (this.lastError?.kind === "transient" && !this.hasPersistablePendingWork()) {
        this.lastError = null;
      }
      this.emit();
    }
  }

  /**
   * Serializes discrete structural operations (field add/delete/duplicate,
   * publish/unpublish) behind pending autosaves. If prerequisite pending edits
   * cannot be persisted cleanly, throws AutosavePrerequisiteError without
   * invoking `action`.
   */
  public runExclusive<T>(action: () => Promise<T>): Promise<T> {
    const task = this.exclusiveChain.then(async () => {
      const flushResult = await this.flush();
      if (!flushResult.ok) {
        throw new AutosavePrerequisiteError(flushResult);
      }
      return action();
    });
    this.exclusiveChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  public registerCreatedField(field: BuilderServerField, formUpdatedAt?: Date | string | null): void {
    this.serverFields.set(field.id, { ...field });
    if (this.serverForm && formUpdatedAt !== undefined) {
      this.serverForm = { ...this.serverForm, updatedAt: formUpdatedAt };
    }
    this.pendingReorder = null;
    this.pendingOrderBaseUpdatedAt = null;
    this.pendingOrderBaseline = null;
    this.emit();
  }

  public registerDeletedField(fieldId: string, formUpdatedAt?: Date | string | null): void {
    this.serverFields.delete(fieldId);
    if (this.serverForm && formUpdatedAt !== undefined) {
      this.serverForm = { ...this.serverForm, updatedAt: formUpdatedAt };
    }
    this.cancelFieldPending(fieldId);
    this.emit();
  }

  public dispose(): void {
    this.disposed = true;
    this.activeAttemptToken += 1;
    this.clearTimers();
    this.listeners.clear();
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private tryRestoreRecovery(): void {
    this.recoveryChecked = true;
    if (!this.userId || !this.serverForm) return;

    const draft = loadRecoveryDraft(this.storage, this.userId, this.formId);
    if (!draft) return;

    const reconciled = reconcileRecoveryDraft(
      draft,
      this.serverForm,
      Array.from(this.serverFields.values()),
    );

    if (reconciled.discardedStale) {
      this.recoveryDiscardedStale = true;
    }

    if (reconciled.hasConflicts) {
      this.unappliedConflictDraft = reconciled.conflictingDraft;
      this.lastError = {
        kind: "conflict",
        retryable: false,
        code: "CONFLICT",
        message: "Server data changed while you had unsaved local edits. Choose Keep mine or Use server.",
      };
    }

    if (!reconciled.hasChanges && !reconciled.hasConflicts) {
      clearRecoveryDraft(this.storage, this.userId, this.formId);
      return;
    }

    if (hasKeys(reconciled.formPatch)) {
      this.pendingFormPatch = { ...reconciled.formPatch, ...this.pendingFormPatch };
      this.prunePendingFormPatch();
    }

    for (const [fieldId, patch] of Object.entries(reconciled.fieldPatches)) {
      const existing = this.pendingFieldPatches.get(fieldId) ?? {};
      this.pendingFieldPatches.set(fieldId, { ...patch, ...existing });
      this.prunePendingFieldPatch(fieldId);
    }

    if (reconciled.orderedFieldIds && !this.pendingReorder) {
      this.pendingReorder = reconciled.orderedFieldIds;
      this.pendingOrderBaseUpdatedAt = toIsoTimestamp(this.serverForm.updatedAt);
      this.pendingOrderBaseline = Array.from(this.serverFields.values())
        .sort(byIndex)
        .map((f) => f.id);
    }

    if (this.hasPersistablePendingWork() || this.unappliedConflictDraft) {
      this.latestRevision += 1;
      if (this.hasPersistablePendingWork()) {
        this.recoveryRestored = true;
      }
      this.persistRecoveryDraft();
      if (this.hasPersistablePendingWork() && !this.unappliedConflictDraft) {
        this.scheduleDebounce();
      }
    } else {
      clearRecoveryDraft(this.storage, this.userId, this.formId);
    }
  }

  private scheduleDebounce(): void {
    this.clearDebounceTimer();
    const cooldownRemainingMs = Math.max(0, this.rateLimitedUntilMs - this.now());
    const delayMs = Math.min(MAX_RETRY_DELAY_MS, Math.max(this.debounceMs, cooldownRemainingMs));
    this.debounceTimer = this.timers.setTimeout(() => {
      this.debounceTimer = null;
      if (this.isBackoffProtectedError(this.lastError)) {
        this.lastError = null;
      }
      void this.flush();
    }, delayMs);
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      this.timers.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      this.timers.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearDebounceTimer();
    this.clearRetryTimer();
  }

  private waitForIdle(): Promise<void> {
    if (!this.isDispatching) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private resolveIdleWaiters(): void {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private hasPersistablePendingWork(): boolean {
    return (
      hasKeys(this.pendingFormPatch) ||
      this.pendingFieldPatches.size > 0 ||
      this.pendingReorder !== null
    );
  }

  private hasUnsavedWork(): boolean {
    return (
      this.hasPersistablePendingWork() ||
      this.inFlightFormPatch !== null ||
      this.inFlightFieldPatch !== null ||
      this.inFlightReorder !== null ||
      this.pendingTimeoutReconciliation !== null ||
      this.unappliedConflictDraft !== null ||
      this.invalidFieldDraftLabels.size > 0
    );
  }

  private computeEffectiveForm(): BuilderServerForm | null {
    if (!this.serverForm) return null;
    return {
      ...this.serverForm,
      ...(this.inFlightFormPatch ?? {}),
      ...this.pendingFormPatch,
    };
  }

  private computeEffectiveFields(): BuilderServerField[] {
    const list = Array.from(this.serverFields.values())
      .sort(byIndex)
      .map((field) => {
        const inFlight =
          this.inFlightFieldPatch?.fieldId === field.id ? this.inFlightFieldPatch.patch : undefined;
        const pending = this.pendingFieldPatches.get(field.id);
        const invalidLabel = this.invalidFieldDraftLabels.get(field.id);
        return {
          ...field,
          ...(inFlight ?? {}),
          ...(pending ?? {}),
          ...(invalidLabel !== undefined ? { label: invalidLabel } : {}),
        };
      });

    const activeOrder = this.pendingReorder ?? this.inFlightReorder;
    if (!activeOrder) return list;

    const byId = new Map(list.map((f) => [f.id, f]));
    const arranged = activeOrder.map((id) => byId.get(id)).filter(Boolean) as BuilderServerField[];
    const extras = list.filter((f) => !activeOrder.includes(f.id));
    return [...arranged, ...extras];
  }

  private effectiveServerFormBaseline(): BuilderServerForm | null {
    if (!this.serverForm) return null;
    return {
      ...this.serverForm,
      ...(this.inFlightFormPatch ?? {}),
    };
  }

  private effectiveServerFieldBaseline(fieldId: string): BuilderServerField | null {
    const base = this.serverFields.get(fieldId);
    if (!base) return null;
    if (this.inFlightFieldPatch?.fieldId === fieldId) {
      return { ...base, ...this.inFlightFieldPatch.patch };
    }
    return base;
  }

  private prunePendingFormPatch(): void {
    const baseline = this.effectiveServerFormBaseline();
    if (!baseline) return;

    const pruned: BuilderFormPatch & { status?: "DRAFT" | "PUBLISHED" } = {};
    if (this.pendingFormPatch.title !== undefined && this.pendingFormPatch.title !== baseline.title) {
      pruned.title = this.pendingFormPatch.title;
    }
    if (this.pendingFormPatch.description !== undefined) {
      const baseDesc = baseline.description ?? null;
      if ((this.pendingFormPatch.description ?? null) !== baseDesc) {
        pruned.description = this.pendingFormPatch.description ?? null;
      }
    }
    if (this.pendingFormPatch.status !== undefined && this.pendingFormPatch.status !== baseline.status) {
      pruned.status = this.pendingFormPatch.status;
    }
    this.pendingFormPatch = pruned;
  }

  private prunePendingFieldPatch(fieldId: string): void {
    const baseline = this.effectiveServerFieldBaseline(fieldId);
    const pending = this.pendingFieldPatches.get(fieldId);
    if (!baseline || !pending) return;

    const pruned: BuilderFieldPatch = {};
    if (pending.label !== undefined && pending.label !== baseline.label) {
      pruned.label = pending.label;
    }
    if (pending.type !== undefined && pending.type !== baseline.type) {
      pruned.type = pending.type;
    }
    if (pending.description !== undefined) {
      const baseDesc = baseline.description ?? null;
      if ((pending.description ?? null) !== baseDesc) {
        pruned.description = pending.description ?? null;
      }
    }
    if (pending.placeholder !== undefined) {
      const basePh = baseline.placeholder ?? null;
      if ((pending.placeholder ?? null) !== basePh) {
        pruned.placeholder = pending.placeholder ?? null;
      }
    }
    if (pending.isRequired !== undefined && pending.isRequired !== baseline.isRequired) {
      pruned.isRequired = pending.isRequired;
    }

    if (hasKeys(pruned)) {
      this.pendingFieldPatches.set(fieldId, pruned);
    } else {
      this.pendingFieldPatches.delete(fieldId);
    }
  }

  private persistRecoveryDraft(): void {
    if (!this.userId || !this.serverForm || this.formDeleted) return;

    const formPatch: BuilderFormPatch = {};
    if (this.unappliedConflictDraft?.formPatch) {
      Object.assign(formPatch, this.unappliedConflictDraft.formPatch);
    }
    if (this.inFlightFormPatch?.title !== undefined) formPatch.title = this.inFlightFormPatch.title;
    if (this.inFlightFormPatch?.description !== undefined) {
      formPatch.description = this.inFlightFormPatch.description;
    }
    if (this.pendingFormPatch.title !== undefined) formPatch.title = this.pendingFormPatch.title;
    if (this.pendingFormPatch.description !== undefined) {
      formPatch.description = this.pendingFormPatch.description;
    }

    const fieldPatches: Record<string, BuilderFieldPatch> = {};
    const baseFieldUpdatedAts: Record<string, string | null> = {};

    if (this.unappliedConflictDraft) {
      for (const [fieldId, patch] of Object.entries(this.unappliedConflictDraft.fieldPatches)) {
        fieldPatches[fieldId] = { ...patch };
        baseFieldUpdatedAts[fieldId] = toIsoTimestamp(this.serverFields.get(fieldId)?.updatedAt);
      }
    }

    if (this.inFlightFieldPatch) {
      const { fieldId, patch } = this.inFlightFieldPatch;
      fieldPatches[fieldId] = { ...(fieldPatches[fieldId] ?? {}), ...patch };
      baseFieldUpdatedAts[fieldId] = toIsoTimestamp(this.serverFields.get(fieldId)?.updatedAt);
    }

    for (const [fieldId, patch] of this.pendingFieldPatches.entries()) {
      fieldPatches[fieldId] = { ...(fieldPatches[fieldId] ?? {}), ...patch };
      baseFieldUpdatedAts[fieldId] = toIsoTimestamp(this.serverFields.get(fieldId)?.updatedAt);
    }

    const orderedFieldIds =
      this.pendingReorder ??
      this.inFlightReorder ??
      this.unappliedConflictDraft?.orderedFieldIds ??
      null;

    saveRecoveryDraft(this.storage, {
      version: 1,
      userId: this.userId,
      formId: this.formId,
      savedAt: this.now(),
      baseFormUpdatedAt: toIsoTimestamp(this.serverForm.updatedAt),
      baseFieldUpdatedAts,
      baseOrderUpdatedAt: this.pendingOrderBaseUpdatedAt ?? toIsoTimestamp(this.serverForm.updatedAt),
      baseOrderBaseline: this.pendingOrderBaseline,
      formPatch,
      fieldPatches,
      orderedFieldIds,
      unconfirmedTimedOut: this.pendingTimeoutReconciliation,
    });
  }

  private runWithTimeout<T>(fn: () => Promise<T>, attemptToken: number): Promise<T> {
    if (this.requestTimeoutMs <= 0) return fn();

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = this.timers.setTimeout(() => {
        if (settled || this.disposed || attemptToken !== this.activeAttemptToken) return;
        settled = true;
        this.activeAttemptToken += 1;
        reject(new SaveTimeoutError(this.requestTimeoutMs));
      }, this.requestTimeoutMs);

      fn().then(
        (value) => {
          this.timers.clearTimeout(timer);
          if (settled) return;
          settled = true;
          resolve(value);
        },
        (err) => {
          this.timers.clearTimeout(timer);
          if (settled) return;
          settled = true;
          reject(err);
        },
      );
    });
  }

  /**
   * Reconciles an ambiguous timeout by fetching the authoritative server state
   * before retrying or discarding any local edits.
   */
  private async reconcileTimedOutOperation(
    sent: UnconfirmedTimedOutOperation,
    attemptToken: number,
  ): Promise<"continue" | "conflict"> {
    const fresh = await this.runWithTimeout(
      () => this.transport.fetchFormState(this.formId),
      attemptToken,
    );

    if (this.disposed || attemptToken !== this.activeAttemptToken) {
      return "continue";
    }

    if (sent.type === "form") {
      if (!isServerNewer(fresh.form.updatedAt, sent.baseUpdatedAt)) {
        this.serverForm = { ...fresh.form };
        this.pendingTimeoutReconciliation = null;
        this.prunePendingFormPatch();
        return "continue";
      }

      if (doesServerFormMatchPatch(fresh.form, sent.baseForm, sent.patch)) {
        this.serverForm = { ...fresh.form };
        this.pendingTimeoutReconciliation = null;
        this.prunePendingFormPatch();
        this.lastSavedAt = this.now();
        this.persistRecoveryDraft();
        this.onServerCommitted?.();
        return "continue";
      }

      this.pendingTimeoutReconciliation = null;
      return "conflict";
    }

    if (sent.type === "field") {
      const freshField = fresh.fields.find((f) => f.id === sent.fieldId);
      if (!freshField) {
        this.pendingTimeoutReconciliation = null;
        this.pendingFieldPatches.delete(sent.fieldId);
        this.serverFields.delete(sent.fieldId);
        this.persistRecoveryDraft();
        return "continue";
      }

      if (!isServerNewer(freshField.updatedAt, sent.baseUpdatedAt)) {
        this.serverFields.set(sent.fieldId, { ...freshField });
        this.pendingTimeoutReconciliation = null;
        this.prunePendingFieldPatch(sent.fieldId);
        return "continue";
      }

      if (doesServerFieldMatchPatch(freshField, sent.baseField, sent.patch)) {
        this.serverFields.set(sent.fieldId, { ...freshField });
        this.pendingTimeoutReconciliation = null;
        this.prunePendingFieldPatch(sent.fieldId);
        this.lastSavedAt = this.now();
        this.persistRecoveryDraft();
        this.onServerCommitted?.();
        return "continue";
      }

      this.pendingTimeoutReconciliation = null;
      return "conflict";
    }

    // Reorder timeout reconciliation
    const freshOrder = [...fresh.fields].sort(byIndex).map((f) => f.id);
    if (!isServerNewer(fresh.form.updatedAt, sent.baseUpdatedAt)) {
      this.serverForm = { ...fresh.form };
      this.serverFields = new Map(fresh.fields.map((f) => [f.id, { ...f }]));
      this.pendingTimeoutReconciliation = null;
      return "continue";
    }

    if (
      ordersEqual(freshOrder, sent.orderedFieldIds) &&
      doesServerFormMatchPatch(fresh.form, sent.baseForm, {})
    ) {
      this.serverForm = { ...fresh.form };
      this.serverFields = new Map(fresh.fields.map((f) => [f.id, { ...f }]));
      this.pendingTimeoutReconciliation = null;
      if (this.pendingReorder && ordersEqual(this.pendingReorder, freshOrder)) {
        this.pendingReorder = null;
        this.pendingOrderBaseUpdatedAt = null;
        this.pendingOrderBaseline = null;
      } else if (this.pendingReorder) {
        this.pendingOrderBaseUpdatedAt = toIsoTimestamp(fresh.form.updatedAt);
        this.pendingOrderBaseline = [...freshOrder];
      }
      this.lastSavedAt = this.now();
      this.persistRecoveryDraft();
      this.onServerCommitted?.();
      return "continue";
    }

    this.pendingTimeoutReconciliation = null;
    return "conflict";
  }

  private async drainLoop(): Promise<void> {
    if (this.isDispatching) return;
    this.isDispatching = true;
    this.flushRequestedWhileDispatching = false;
    this.emit();

    try {
      while (!this.disposed && !this.formDeleted && this.isOnline) {
        if (this.pendingTimeoutReconciliation !== null) {
          const reconAttemptToken = ++this.activeAttemptToken;
          try {
            const outcome = await this.reconcileTimedOutOperation(
              this.pendingTimeoutReconciliation,
              reconAttemptToken,
            );
            if (this.disposed || reconAttemptToken !== this.activeAttemptToken) {
              continue;
            }
            if (outcome === "conflict") {
              this.lastError = {
                kind: "conflict",
                retryable: false,
                code: "CONFLICT",
                message:
                  "Conflict detected after timeout: another session modified this item. Your local changes are preserved.",
              };
              this.persistRecoveryDraft();
              this.onError?.(this.lastError);
              break;
            }
            this.retryCount = 0;
            this.rateLimitedUntilMs = 0;
            this.lastError = null;
            this.emit();
            if (!this.hasPersistablePendingWork()) {
              break;
            }
          } catch (err) {
            const isStale = !(err instanceof SaveTimeoutError) && reconAttemptToken !== this.activeAttemptToken;
            if (this.disposed || isStale) continue;

            const classified = classifySaveError(err, this.now());
            this.persistRecoveryDraft();
            if (this.tryScheduleRetry(classified)) {
              break;
            }
            this.lastError = classified;
            this.onError?.(classified);
            break;
          }
        }

        if (this.debounceTimer !== null && !this.flushRequestedWhileDispatching) {
          break;
        }
        if (this.flushRequestedWhileDispatching) {
          this.clearDebounceTimer();
          this.flushRequestedWhileDispatching = false;
        }

        const nextKind = this.pickNextWorkUnit();
        if (!nextKind) break;

        const attemptToken = ++this.activeAttemptToken;
        const attemptRevision = this.latestRevision;
        let sentRecord: UnconfirmedTimedOutOperation | null = null;

        try {
          if (nextKind.type === "form") {
            const payload = nextKind.patch;
            const baseFormSnapshot: BuilderServerForm = { ...this.serverForm! };
            const expectedUpdatedAt = toIsoTimestamp(baseFormSnapshot.updatedAt);
            sentRecord = {
              type: "form",
              patch: { ...payload },
              baseForm: baseFormSnapshot,
              baseUpdatedAt: expectedUpdatedAt,
            };

            this.inFlightFormPatch = payload;
            this.pendingFormPatch = {};
            this.emit();

            const result = await this.runWithTimeout(
              () =>
                this.transport.updateForm({
                  formId: this.formId,
                  ...payload,
                  expectedUpdatedAt,
                }),
              attemptToken,
            );

            if (this.disposed || attemptToken !== this.activeAttemptToken) {
              continue;
            }

            if (this.serverForm) {
              this.serverForm = {
                ...this.serverForm,
                ...payload,
                updatedAt: result.updatedAt ?? this.serverForm.updatedAt ?? null,
              };
            }
            this.inFlightFormPatch = null;
          } else if (nextKind.type === "field") {
            const { fieldId, patch } = nextKind;
            const serverField = this.serverFields.get(fieldId);
            const expectedUpdatedAt = toIsoTimestamp(serverField?.updatedAt);
            if (serverField) {
              sentRecord = {
                type: "field",
                fieldId,
                patch: { ...patch },
                baseField: { ...serverField },
                baseUpdatedAt: expectedUpdatedAt,
              };
            }

            this.inFlightFieldPatch = { fieldId, patch };
            this.pendingFieldPatches.delete(fieldId);
            this.emit();

            const result = await this.runWithTimeout(
              () =>
                this.transport.updateField({
                  fieldId,
                  ...patch,
                  expectedUpdatedAt,
                }),
              attemptToken,
            );

            if (this.disposed || attemptToken !== this.activeAttemptToken) {
              continue;
            }

            if (serverField) {
              this.serverFields.set(fieldId, {
                ...serverField,
                ...patch,
                updatedAt: result.updatedAt ?? serverField.updatedAt ?? null,
              });
            }
            this.inFlightFieldPatch = null;
          } else if (nextKind.type === "reorder") {
            const orderedFieldIds = nextKind.orderedFieldIds;
            const baseFormSnapshot: BuilderServerForm = { ...this.serverForm! };
            const baseOrderSnapshot = Array.from(this.serverFields.values())
              .sort(byIndex)
              .map((f) => f.id);
            const expectedUpdatedAt =
              this.pendingOrderBaseUpdatedAt ?? toIsoTimestamp(baseFormSnapshot.updatedAt);

            sentRecord = {
              type: "reorder",
              orderedFieldIds: [...orderedFieldIds],
              baseOrder: baseOrderSnapshot,
              baseForm: baseFormSnapshot,
              baseUpdatedAt: expectedUpdatedAt,
            };

            this.inFlightReorder = orderedFieldIds;
            this.pendingReorder = null;
            this.emit();

            const result = await this.runWithTimeout(
              () =>
                this.transport.reorderFields({
                  formId: this.formId,
                  orderedFieldIds,
                  expectedUpdatedAt,
                }),
              attemptToken,
            );

            if (this.disposed || attemptToken !== this.activeAttemptToken) {
              continue;
            }

            orderedFieldIds.forEach((id, idx) => {
              const existing = this.serverFields.get(id);
              if (existing) {
                this.serverFields.set(id, {
                  ...existing,
                  index: (idx + 1).toFixed(2),
                  updatedAt: result.updatedAt ?? existing.updatedAt ?? null,
                });
              }
            });
            if (this.serverForm && result.updatedAt !== undefined) {
              this.serverForm = { ...this.serverForm, updatedAt: result.updatedAt };
            }
            this.inFlightReorder = null;
            if (!this.pendingReorder) {
              this.pendingOrderBaseUpdatedAt = null;
              this.pendingOrderBaseline = null;
            }
          }

          if (!this.hasPersistablePendingWork()) {
            this.persistedRevision = Math.max(this.persistedRevision, attemptRevision);
          }
          this.retryCount = 0;
          this.rateLimitedUntilMs = 0;
          this.lastError = null;
          this.lastSavedAt = this.now();
          this.persistRecoveryDraft();
          this.onServerCommitted?.();
          this.emit();
        } catch (err) {
          this.restoreInFlightToPending();

          const isStaleAttempt = !(err instanceof SaveTimeoutError) && attemptToken !== this.activeAttemptToken;
          if (this.disposed || isStaleAttempt) {
            continue;
          }

          if (err instanceof SaveTimeoutError && sentRecord) {
            // Ambiguous timeout: reconcile against authoritative server state before retrying.
            this.pendingTimeoutReconciliation = sentRecord;
            this.persistRecoveryDraft();
            this.lastError = {
              kind: "transient",
              retryable: true,
              code: "TIMEOUT",
              message: "Save timed out. Checking server state before retrying…",
            };
            this.emit();
            continue;
          }

          const classified = classifySaveError(err, this.now());

          if (classified.kind === "not_found" && nextKind.type === "field") {
            this.pendingFieldPatches.delete(nextKind.fieldId);
            this.serverFields.delete(nextKind.fieldId);
          }

          this.persistRecoveryDraft();

          if (this.tryScheduleRetry(classified)) {
            break;
          }

          this.lastError = classified;
          this.onError?.(classified);
          break;
        }
      }
    } finally {
      this.isDispatching = false;
      this.emit();
      this.resolveIdleWaiters();
    }
  }

  private computeRetryDelayMs(classified: AutosaveErrorInfo): number {
    const stepBackoffMs =
      this.retryDelaysMs[this.retryCount] ??
      this.retryDelaysMs[this.retryDelaysMs.length - 1] ??
      1000;

    if (
      classified.code === "TOO_MANY_REQUESTS" ||
      classified.code === "SERVICE_UNAVAILABLE" ||
      classified.retryAfterMs !== undefined
    ) {
      const baseMs = Math.max(stepBackoffMs, classified.retryAfterMs ?? 0);
      const maxJitterMs = Math.min(1000, Math.round(baseMs * 0.2));
      const jitterMs = Math.floor(this.random() * (maxJitterMs + 1));
      return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, baseMs + jitterMs));
    }

    const maxJitterMs = Math.min(150, Math.round(stepBackoffMs * 0.15));
    const jitterMs = Math.floor(this.random() * (maxJitterMs + 1));
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, stepBackoffMs - jitterMs));
  }

  private tryScheduleRetry(classified: AutosaveErrorInfo): boolean {
    if (!classified.retryable || !this.isOnline || this.retryCount >= this.retryDelaysMs.length) {
      return false;
    }

    const delayMs = this.computeRetryDelayMs(classified);
    if (this.isBackoffProtectedError(classified)) {
      this.rateLimitedUntilMs = Math.max(this.rateLimitedUntilMs, this.now() + delayMs);
    }

    this.retryCount += 1;
    this.lastError = classified;
    this.clearRetryTimer();
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      if (
        !this.disposed &&
        this.isOnline &&
        (this.hasPersistablePendingWork() || this.pendingTimeoutReconciliation !== null)
      ) {
        void this.drainLoop();
      }
    }, delayMs);
    return true;
  }

  private pickNextWorkUnit():
    | { type: "form"; patch: BuilderFormPatch & { status?: "DRAFT" | "PUBLISHED" } }
    | { type: "field"; fieldId: string; patch: BuilderFieldPatch }
    | { type: "reorder"; orderedFieldIds: string[] }
    | null {
    if (hasKeys(this.pendingFormPatch)) {
      return { type: "form", patch: { ...this.pendingFormPatch } };
    }
    const firstField = this.pendingFieldPatches.entries().next();
    if (!firstField.done) {
      const [fieldId, patch] = firstField.value;
      return { type: "field", fieldId, patch: { ...patch } };
    }
    if (this.pendingReorder) {
      return { type: "reorder", orderedFieldIds: [...this.pendingReorder] };
    }
    return null;
  }

  private restoreInFlightToPending(): void {
    if (this.inFlightFormPatch) {
      this.pendingFormPatch = { ...this.inFlightFormPatch, ...this.pendingFormPatch };
      this.inFlightFormPatch = null;
      this.prunePendingFormPatch();
    }
    if (this.inFlightFieldPatch) {
      const { fieldId, patch } = this.inFlightFieldPatch;
      this.inFlightFieldPatch = null;
      if (this.serverFields.has(fieldId)) {
        const newer = this.pendingFieldPatches.get(fieldId) ?? {};
        this.pendingFieldPatches.set(fieldId, { ...patch, ...newer });
        this.prunePendingFieldPatch(fieldId);
      }
    }
    if (this.inFlightReorder) {
      if (!this.pendingReorder) {
        this.pendingReorder = this.inFlightReorder;
      }
      this.inFlightReorder = null;
    }
  }

  private emit(): void {
    this.cachedSnapshot = null;
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
