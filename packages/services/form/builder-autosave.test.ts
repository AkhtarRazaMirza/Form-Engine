import test from "node:test";
import assert from "node:assert";
import {
  AutosavePrerequisiteError,
  BuilderAutosaveController,
  classifySaveError,
  type AutosaveReorderFieldsPayload,
  type AutosaveTransport,
  type AutosaveUpdateFieldPayload,
  type AutosaveUpdateFormPayload,
  type BuilderServerField,
  type BuilderServerForm,
  type TimerAdapter,
} from "../../../apps/web/lib/builder-autosave";
import {
  buildRecoveryKey,
  loadRecoveryDraft,
  reconcileRecoveryDraft,
  saveRecoveryDraft,
  type StorageAdapter,
} from "../../../apps/web/lib/builder-recovery";

// ---------------------------------------------------------------------------
// Deterministic Test Helpers (Fake Timers, Memory Storage, Deferred Promises)
// ---------------------------------------------------------------------------

interface ScheduledTask {
  id: number;
  runAt: number;
  fn: () => void;
}

class FakeTimers implements TimerAdapter {
  public nowMs = 1_700_000_000_000;
  private nextId = 1;
  private tasks = new Map<number, ScheduledTask>();

  public setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++;
    this.tasks.set(id, { id, runAt: this.nowMs + ms, fn });
    return id;
  }

  public clearTimeout(handle: unknown): void {
    if (typeof handle === "number") {
      this.tasks.delete(handle);
    }
  }

  public pendingCount(): number {
    return this.tasks.size;
  }

  public async advanceBy(ms: number): Promise<void> {
    const target = this.nowMs + ms;
    while (true) {
      let nextTask: ScheduledTask | null = null;
      for (const task of this.tasks.values()) {
        if (task.runAt <= target && (!nextTask || task.runAt < nextTask.runAt)) {
          nextTask = task;
        }
      }
      if (!nextTask) break;
      this.nowMs = nextTask.runAt;
      this.tasks.delete(nextTask.id);
      nextTask.fn();
      await flushMicrotasks();
    }
    this.nowMs = target;
  }
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

class MemoryStorage implements StorageAdapter {
  public data = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  public removeItem(key: string): void {
    this.data.delete(key);
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(err: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const USER_ID = "11111111-1111-4111-a111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-a222-222222222222";
const FORM_ID = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const OTHER_FORM_ID = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const FIELD_1_ID = "cccccccc-cccc-4ccc-accc-cccccccccccc";
const FIELD_2_ID = "dddddddd-dddd-4ddd-addd-dddddddddddd";

function baseForm(overrides: Partial<BuilderServerForm> = {}): BuilderServerForm {
  return {
    id: FORM_ID,
    title: "Customer Feedback",
    description: "Initial description",
    status: "DRAFT",
    updatedAt: "2026-11-25T10:00:00.000Z",
    ...overrides,
  };
}

function baseFields(): BuilderServerField[] {
  return [
    {
      id: FIELD_1_ID,
      label: "Full Name",
      labelKey: "full_name",
      type: "TEXT",
      description: "Your legal name",
      placeholder: "Jane Doe",
      isRequired: true,
      index: "1.00",
      updatedAt: "2026-11-25T10:00:00.000Z",
    },
    {
      id: FIELD_2_ID,
      label: "Email",
      labelKey: "email",
      type: "EMAIL",
      description: null,
      placeholder: "jane@example.com",
      isRequired: false,
      index: "2.00",
      updatedAt: "2026-11-25T10:00:00.000Z",
    },
  ];
}

function defaultFetchFormState(
  form: BuilderServerForm = baseForm(),
  fields: BuilderServerField[] = baseFields(),
) {
  return async () => ({ form, fields });
}

// ---------------------------------------------------------------------------
// 1. Debouncing & Coalescing
// ---------------------------------------------------------------------------

test("Autosave 1: Multiple rapid edits coalesce into a single debounced request", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const fieldCalls: AutosaveUpdateFieldPayload[] = [];

  const transport: AutosaveTransport = {
    updateForm: async () => ({ id: FORM_ID, updatedAt: new Date(timers.nowMs).toISOString() }),
    updateField: async (payload) => {
      fieldCalls.push(payload);
      return { id: payload.fieldId, updatedAt: new Date(timers.nowMs).toISOString() };
    },
    reorderFields: async () => ({ ok: true }),
    fetchFormState: defaultFetchFormState(),
  };

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    transport,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
  });

  controller.initialize(baseForm(), baseFields());
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  // Rapid edits across multiple attributes within 400ms must coalesce, never drop earlier keys.
  controller.queueFieldPatch(FIELD_1_ID, { label: "Name" });
  await timers.advanceBy(150);
  controller.queueFieldPatch(FIELD_1_ID, { label: "Preferred Name" });
  await timers.advanceBy(150);
  controller.queueFieldPatch(FIELD_1_ID, { placeholder: "Alex" });
  await timers.advanceBy(150);
  controller.queueFieldPatch(FIELD_1_ID, { description: "First and last" });

  assert.strictEqual(fieldCalls.length, 0, "Must not send request while debounce timer resets");
  assert.strictEqual(controller.getSnapshot().saveState, "unsaved");

  await timers.advanceBy(399);
  assert.strictEqual(fieldCalls.length, 0, "Must wait full 400ms from last edit");

  await timers.advanceBy(1);
  assert.strictEqual(fieldCalls.length, 1, "Must send exactly one coalesced request");
  assert.deepStrictEqual(fieldCalls[0], {
    fieldId: FIELD_1_ID,
    label: "Preferred Name",
    placeholder: "Alex",
    description: "First and last",
    expectedUpdatedAt: "2026-11-25T10:00:00.000Z",
  });
  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID), null, "Recovery draft cleared once persisted");

  controller.dispose();
});

// ---------------------------------------------------------------------------
// 2 & 3 & 4. Latest State Persisted + Race Conditions + Out-of-Order Guard
// ---------------------------------------------------------------------------

test("Autosave 2: Edits arriving during an in-flight save serialize and keep state unsaved/saving until latest persists", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const calls: Array<{ payload: AutosaveUpdateFormPayload; deferred: Deferred<{ id: string; updatedAt: string }> }> = [];

  const transport: AutosaveTransport = {
    updateForm: (payload) => {
      const deferred = createDeferred<{ id: string; updatedAt: string }>();
      calls.push({ payload, deferred });
      return deferred.promise;
    },
    updateField: async () => ({ id: FIELD_1_ID }),
    reorderFields: async () => ({ ok: true }),
    fetchFormState: defaultFetchFormState(),
  };

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    transport,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
  });

  controller.initialize(baseForm(), baseFields());

  // 1. User changes title -> Request A begins immediately
  controller.queueFormPatch({ title: "Title v1" }, { immediate: true });
  await flushMicrotasks();
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0]!.payload.title, "Title v1");
  assert.strictEqual(controller.getSnapshot().saveState, "saving");

  // 2. While Request A is in flight, user changes description (and title again)
  controller.queueFormPatch({ description: "Updated desc" });
  controller.queueFormPatch({ title: "Title v2" });

  // Request B must NOT fire concurrently while A is in flight (serialized writes)
  assert.strictEqual(calls.length, 1);

  // 3. Request A resolves; because newer pending edits exist, state must NOT become "saved"
  calls[0]!.deferred.resolve({ id: FORM_ID, updatedAt: "2026-11-25T10:01:00.000Z" });
  await flushMicrotasks();
  assert.notStrictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(controller.getSnapshot().hasUnsavedChanges, true);

  // 4. Debounce expires -> Request B fires with latest state + updated expectedUpdatedAt
  await timers.advanceBy(400);
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[1]!.payload.title, "Title v2");
  assert.strictEqual(calls[1]!.payload.description, "Updated desc");
  assert.strictEqual(calls[1]!.payload.expectedUpdatedAt, "2026-11-25T10:01:00.000Z");

  calls[1]!.deferred.resolve({ id: FORM_ID, updatedAt: "2026-11-25T10:02:00.000Z" });
  await flushMicrotasks();

  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(controller.getSnapshot().form?.title, "Title v2");
  assert.strictEqual(controller.getSnapshot().form?.description, "Updated desc");

  controller.dispose();
});

test("Autosave 3 & 4: Timed-out older request completing out-of-order cannot overwrite newer state", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const calls: Array<{ payload: AutosaveUpdateFieldPayload; deferred: Deferred<{ id: string; updatedAt: string }> }> = [];
  let serverLabel = "Full Name";
  let serverUpdatedAt = "2026-11-25T10:00:00.000Z";

  const transport: AutosaveTransport = {
    updateForm: async () => ({ id: FORM_ID }),
    updateField: (payload) => {
      const deferred = createDeferred<{ id: string; updatedAt: string }>();
      calls.push({ payload, deferred });
      return deferred.promise;
    },
    reorderFields: async () => ({ ok: true }),
    fetchFormState: async () => {
      const fields = baseFields();
      fields[0] = { ...fields[0]!, label: serverLabel, updatedAt: serverUpdatedAt };
      return { form: baseForm(), fields };
    },
  };

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    transport,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    requestTimeoutMs: 5000,
    retryDelaysMs: [1000, 2000],
  });

  controller.initialize(baseForm(), baseFields());

  // Request A starts for "Old Edit"
  controller.queueFieldPatch(FIELD_1_ID, { label: "Old Edit" }, { immediate: true });
  await flushMicrotasks();
  assert.strictEqual(calls.length, 1);

  // While Request A is still in flight, user updates to "Newer Edit"
  await timers.advanceBy(4500);
  controller.queueFieldPatch(FIELD_1_ID, { label: "Newer Edit" }, { immediate: true });

  // Request A times out at 5000ms; reconciliation sees T1 and Request B sends "Newer Edit"
  await timers.advanceBy(500);
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[1]!.payload.label, "Newer Edit");

  // Request B completes FIRST with newer server timestamp
  serverLabel = "Newer Edit";
  serverUpdatedAt = "2026-11-25T10:05:00.000Z";
  calls[1]!.deferred.resolve({ id: FIELD_1_ID, updatedAt: serverUpdatedAt });
  await flushMicrotasks();
  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(controller.getSnapshot().fields[0]?.label, "Newer Edit");

  // Now Request A's dangling promise resolves LATE (out-of-order)!
  calls[0]!.deferred.resolve({ id: FIELD_1_ID, updatedAt: "2026-11-25T10:01:00.000Z" });
  await flushMicrotasks();

  // Newer state must remain completely intact!
  const snap = controller.getSnapshot();
  assert.strictEqual(snap.saveState, "saved");
  assert.strictEqual(snap.fields[0]?.label, "Newer Edit");
  assert.strictEqual(snap.fields[0]?.updatedAt, "2026-11-25T10:05:00.000Z");

  controller.dispose();
});

// ---------------------------------------------------------------------------
// 5, 6, 7. Failed Saves, Retry Policy, Permanent Errors
// ---------------------------------------------------------------------------

test("Autosave 5 & 6: Failed save retains dirty state and retries transient errors with bounded backoff", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const attempts: AutosaveUpdateFieldPayload[] = [];
  let shouldFailCount = 2;

  const transport: AutosaveTransport = {
    updateForm: async () => ({ id: FORM_ID }),
    updateField: async (payload) => {
      attempts.push(payload);
      if (shouldFailCount > 0) {
        shouldFailCount--;
        throw Object.assign(new Error("Internal Server Error"), { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } });
      }
      return { id: payload.fieldId, updatedAt: "2026-11-25T10:10:00.000Z" };
    },
    reorderFields: async () => ({ ok: true }),
    fetchFormState: defaultFetchFormState(),
  };

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    transport,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    retryDelaysMs: [1000, 2000, 4000],
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Resilient Label" });

  // Trigger initial debounced attempt at 400ms (fails -> retry 1 scheduled at +1000ms)
  await timers.advanceBy(400);
  assert.strictEqual(attempts.length, 1);
  assert.strictEqual(controller.getSnapshot().saveState, "error");
  assert.strictEqual(controller.getSnapshot().hasUnsavedChanges, true, "Failed save must NOT clear dirty state");
  assert.strictEqual(controller.getSnapshot().isRetrying, true);
  assert.ok(loadRecoveryDraft(storage, USER_ID, FORM_ID), "Draft must remain in local storage on failure");

  // Retry 1 at +1000ms (fails -> retry 2 scheduled at +2000ms)
  await timers.advanceBy(1000);
  assert.strictEqual(attempts.length, 2);
  assert.strictEqual(controller.getSnapshot().saveState, "error");
  assert.strictEqual(controller.getSnapshot().hasUnsavedChanges, true);

  // Retry 2 at +2000ms (succeeds)
  await timers.advanceBy(2000);
  assert.strictEqual(attempts.length, 3);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(controller.getSnapshot().hasUnsavedChanges, false);
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID), null);

  controller.dispose();
});

test("Autosave 6b: Bounded retries stop after maxRetries and allow manual retry", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  let calls = 0;
  let errorToastCount = 0;

  const transport: AutosaveTransport = {
    updateForm: async () => ({ id: FORM_ID }),
    updateField: async () => {
      calls++;
      throw new TypeError("Failed to fetch");
    },
    reorderFields: async () => ({ ok: true }),
    fetchFormState: defaultFetchFormState(),
  };

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    transport,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    retryDelaysMs: [1000, 2000, 4000],
    onError: () => {
      errorToastCount++;
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Offline Edit" });

  // Initial + 3 retries = 4 total attempts, then stops
  await timers.advanceBy(400 + 1000 + 2000 + 4000 + 10_000);
  assert.strictEqual(calls, 4, "Must stop after initial attempt + 3 bounded retries");
  assert.strictEqual(errorToastCount, 1);
  assert.strictEqual(controller.getSnapshot().saveState, "error");
  assert.strictEqual(controller.getSnapshot().isRetrying, false);
  assert.strictEqual(controller.getSnapshot().hasUnsavedChanges, true);

  controller.dispose();
});

test("Autosave 7: Permanent errors (UNAUTHORIZED, FORBIDDEN, BAD_REQUEST, CONFLICT) do not retry automatically", async () => {
  const errorCases = [
    { name: "UNAUTHORIZED", err: { data: { code: "UNAUTHORIZED", httpStatus: 401 }, message: "User is not logged in" }, expectedKind: "unauthorized" },
    { name: "FORBIDDEN", err: { data: { code: "FORBIDDEN", httpStatus: 403 }, message: "You do not have permission" }, expectedKind: "forbidden" },
    { name: "BAD_REQUEST", err: { data: { code: "BAD_REQUEST", httpStatus: 400 }, message: "Label cannot be empty" }, expectedKind: "validation" },
    { name: "CONFLICT", err: { data: { code: "CONFLICT", httpStatus: 409 }, message: "This form was modified elsewhere" }, expectedKind: "conflict" },
  ] as const;

  for (const tc of errorCases) {
    const timers = new FakeTimers();
    const storage = new MemoryStorage();
    let calls = 0;

    const controller = new BuilderAutosaveController({
      formId: FORM_ID,
      userId: USER_ID,
      storage,
      timers,
      now: () => timers.nowMs,
      debounceMs: 400,
      retryDelaysMs: [1000, 2000, 4000],
      transport: {
        updateForm: async () => ({ id: FORM_ID }),
        updateField: async () => {
          calls++;
          throw tc.err;
        },
        reorderFields: async () => ({ ok: true }),
        fetchFormState: defaultFetchFormState(),
      },
    });

    controller.initialize(baseForm(), baseFields());
    controller.queueFieldPatch(FIELD_1_ID, { label: "Changed" });

    await timers.advanceBy(15_000);
    assert.strictEqual(calls, 1, `${tc.name} must not trigger retries`);
    assert.strictEqual(controller.getSnapshot().saveState, "error");
    assert.strictEqual(controller.getSnapshot().error?.kind, tc.expectedKind);
    assert.strictEqual(controller.getSnapshot().hasUnsavedChanges, true);
    assert.ok(loadRecoveryDraft(storage, USER_ID, FORM_ID), `${tc.name} must retain local recovery draft`);

    controller.dispose();
  }
});

// ---------------------------------------------------------------------------
// 8. No-op & Uninitialized & Incomplete State Guards
// ---------------------------------------------------------------------------

test("Autosave 8: No-op updates, uninitialized edits, and empty labels do not trigger writes", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  let calls = 0;

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    transport: {
      updateForm: async () => {
        calls++;
        return { id: FORM_ID };
      },
      updateField: async () => {
        calls++;
        return { id: FIELD_1_ID };
      },
      reorderFields: async () => {
        calls++;
        return { ok: true };
      },
      fetchFormState: defaultFetchFormState(),
    },
  });

  // 1. Before initialize -> ignored
  controller.queueFieldPatch(FIELD_1_ID, { label: "Premature" });
  await timers.advanceBy(1000);
  assert.strictEqual(calls, 0);

  controller.initialize(baseForm(), baseFields());

  // 2. Identical values -> no-op
  controller.queueFieldPatch(FIELD_1_ID, { label: "Full Name" });
  controller.queueReorder([FIELD_1_ID, FIELD_2_ID]);
  await timers.advanceBy(1000);
  assert.strictEqual(calls, 0);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  // 3. Edit and revert back before debounce fires -> no write
  controller.queueFieldPatch(FIELD_1_ID, { label: "Temp" });
  assert.strictEqual(controller.getSnapshot().saveState, "unsaved");
  controller.queueFieldPatch(FIELD_1_ID, { label: "Full Name" });
  await timers.advanceBy(1000);
  assert.strictEqual(calls, 0);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  // 4. Empty label -> held locally without sending incomplete state
  controller.queueFieldPatch(FIELD_1_ID, { label: "   " });
  await timers.advanceBy(1000);
  assert.strictEqual(calls, 0);
  assert.strictEqual(controller.getSnapshot().saveState, "unsaved");
  assert.deepStrictEqual(controller.getSnapshot().invalidFieldIds, [FIELD_1_ID]);

  controller.dispose();
});

// ---------------------------------------------------------------------------
// 9 & 10. Refresh & Local Recovery + Stale Draft Protection
// ---------------------------------------------------------------------------

test("Autosave 9: Local recovery restores matching user/form pending changes and clears only after persistence", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const savedFields: AutosaveUpdateFieldPayload[] = [];

  // Seed a draft for another user and another form -> must NEVER be touched or restored
  saveRecoveryDraft(storage, {
    version: 1,
    userId: OTHER_USER_ID,
    formId: FORM_ID,
    savedAt: timers.nowMs,
    baseFormUpdatedAt: "2026-11-25T10:00:00.000Z",
    baseFieldUpdatedAts: { [FIELD_1_ID]: "2026-11-25T10:00:00.000Z" },
    formPatch: { title: "Other User Title" },
    fieldPatches: {},
    orderedFieldIds: null,
  });

  saveRecoveryDraft(storage, {
    version: 1,
    userId: USER_ID,
    formId: OTHER_FORM_ID,
    savedAt: timers.nowMs,
    baseFormUpdatedAt: "2026-11-25T10:00:00.000Z",
    baseFieldUpdatedAts: {},
    formPatch: { title: "Other Form Title" },
    fieldPatches: {},
    orderedFieldIds: null,
  });

  // Seed valid draft for (USER_ID, FORM_ID)
  saveRecoveryDraft(storage, {
    version: 1,
    userId: USER_ID,
    formId: FORM_ID,
    savedAt: timers.nowMs,
    baseFormUpdatedAt: "2026-11-25T10:00:00.000Z",
    baseFieldUpdatedAts: { [FIELD_1_ID]: "2026-11-25T10:00:00.000Z" },
    formPatch: {},
    fieldPatches: {
      [FIELD_1_ID]: { label: "Recovered Label", placeholder: "Recovered PH" },
    },
    orderedFieldIds: null,
  });

  const deferred = createDeferred<{ id: string; updatedAt: string }>();
  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: (payload) => {
        savedFields.push(payload);
        return deferred.promise;
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  const snap = controller.getSnapshot();
  assert.strictEqual(snap.recoveryRestored, true);
  assert.strictEqual(snap.fields[0]?.label, "Recovered Label");
  assert.strictEqual(snap.fields[0]?.placeholder, "Recovered PH");
  assert.strictEqual(snap.saveState, "unsaved");

  // Recovery draft must still exist until server confirms persistence
  await timers.advanceBy(400);
  assert.strictEqual(savedFields.length, 1);
  assert.ok(loadRecoveryDraft(storage, USER_ID, FORM_ID), "Draft must persist while request is in flight");

  deferred.resolve({ id: FIELD_1_ID, updatedAt: "2026-11-25T10:05:00.000Z" });
  await flushMicrotasks();

  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID), null, "Draft cleared after server confirmation");
  assert.ok(storage.getItem(buildRecoveryKey(OTHER_USER_ID, FORM_ID)), "Other user draft untouched");
  assert.ok(storage.getItem(buildRecoveryKey(USER_ID, OTHER_FORM_ID)), "Other form draft untouched");

  controller.dispose();
});

test("Autosave 10: Stale recovery data cannot overwrite newer server data", () => {
  const storage = new MemoryStorage();
  const draft = {
    version: 1 as const,
    userId: USER_ID,
    formId: FORM_ID,
    savedAt: 1_700_000_000_000,
    baseFormUpdatedAt: "2026-11-25T10:00:00.000Z",
    baseFieldUpdatedAts: {
      [FIELD_1_ID]: "2026-11-25T10:00:00.000Z",
      [FIELD_2_ID]: "2026-11-25T10:00:00.000Z",
    },
    formPatch: { title: "Stale Local Title" },
    fieldPatches: {
      [FIELD_1_ID]: { label: "Stale Local Field 1" },
      [FIELD_2_ID]: { label: "Fresh Local Field 2" },
    },
    orderedFieldIds: null,
  };

  saveRecoveryDraft(storage, draft);

  // Server has newer updatedAt on form and field 1, while field 2 was untouched on server
  const serverForm = baseForm({ title: "Newer Server Title", updatedAt: "2026-11-25T11:00:00.000Z" });
  const serverFields = baseFields();
  serverFields[0] = { ...serverFields[0]!, label: "Newer Server Field 1", updatedAt: "2026-11-25T11:00:00.000Z" };

  const reconciled = reconcileRecoveryDraft(draft, serverForm, serverFields);
  assert.strictEqual(reconciled.discardedStale, true);
  assert.deepStrictEqual(reconciled.formPatch, {}, "Stale form patch discarded");
  assert.strictEqual(reconciled.fieldPatches[FIELD_1_ID], undefined, "Stale field 1 patch discarded");
  assert.deepStrictEqual(reconciled.fieldPatches[FIELD_2_ID], { label: "Fresh Local Field 2" });
});

test("Autosave Lifecycle: Visibility hidden flushes pending debounced edits and offline/online resumes", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const fieldCalls: AutosaveUpdateFieldPayload[] = [];

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    initialOnline: true,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async (payload) => {
        fieldCalls.push(payload);
        return { id: payload.fieldId, updatedAt: "2026-11-25T10:15:00.000Z" };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Tab Switch Save" });
  assert.strictEqual(fieldCalls.length, 0);

  // Tab hidden immediately flushes pending debounced edit instead of letting timer starve
  controller.handleVisibilityChange(true);
  await flushMicrotasks();
  assert.strictEqual(fieldCalls.length, 1);
  assert.strictEqual(fieldCalls[0]?.label, "Tab Switch Save");
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  // Offline edit pauses write, then online resumes automatically
  controller.handleOnlineStatus(false);
  controller.queueFieldPatch(FIELD_1_ID, { label: "Queued Offline" });
  await timers.advanceBy(1000);
  assert.strictEqual(fieldCalls.length, 1);
  assert.strictEqual(controller.getSnapshot().hasUnsavedChanges, true);

  controller.handleOnlineStatus(true);
  await flushMicrotasks();
  assert.strictEqual(fieldCalls.length, 2);
  assert.strictEqual(fieldCalls[1]?.label, "Queued Offline");
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  controller.dispose();
});

test("Error classification covers network, timeout, auth, conflict, and validation", () => {
  assert.strictEqual(classifySaveError(new TypeError("Failed to fetch")).kind, "transient");
  assert.strictEqual(classifySaveError({ data: { code: "UNAUTHORIZED" } }).kind, "unauthorized");
  assert.strictEqual(classifySaveError({ data: { code: "FORBIDDEN" } }).kind, "forbidden");
  assert.strictEqual(classifySaveError({ data: { code: "CONFLICT" } }).kind, "conflict");
  assert.strictEqual(classifySaveError({ data: { code: "BAD_REQUEST" } }).kind, "validation");
  assert.strictEqual(classifySaveError({ data: { code: "NOT_FOUND" } }).kind, "not_found");
});

// ---------------------------------------------------------------------------
// Correction 1: Ambiguous Timeout Recovery Tests (A-E)
// ---------------------------------------------------------------------------

test("Timeout Recovery A: Request A commits on server (T1->T2) and times out; no newer local edit -> reconciles to saved without blind retry", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const updateCalls: AutosaveUpdateFieldPayload[] = [];
  let fetchCalls = 0;

  const T1 = "2026-11-25T10:00:00.000Z";
  const T2 = "2026-11-25T10:01:00.000Z";
  const danglingA = createDeferred<{ id: string; updatedAt: string }>();

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    requestTimeoutMs: 5000,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: (payload) => {
        updateCalls.push(payload);
        return danglingA.promise;
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: async () => {
        fetchCalls++;
        const fields = baseFields();
        fields[0] = { ...fields[0]!, label: "Edit A", updatedAt: T2 };
        return { form: baseForm({ updatedAt: T1 }), fields };
      },
    },
  });

  controller.initialize(baseForm({ updatedAt: T1 }), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Edit A" }, { immediate: true });
  await flushMicrotasks();
  assert.strictEqual(updateCalls.length, 1);

  // Server committed A (T2), but client times out before response arrives.
  await timers.advanceBy(5000);

  // Reconciliation fetches server state, sees A committed (T2), marks saved, and does NOT resend A with stale T1!
  assert.strictEqual(fetchCalls, 1);
  assert.strictEqual(updateCalls.length, 1, "Must NOT blindly retry Request A with stale T1");
  const snap = controller.getSnapshot();
  assert.strictEqual(snap.saveState, "saved");
  assert.strictEqual(snap.fields[0]?.label, "Edit A");
  assert.strictEqual(snap.fields[0]?.updatedAt, T2);
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID), null);

  controller.dispose();
});

test("Timeout Recovery B & E: Request A commits (T1->T2) and times out; newer edit B exists -> reconciles baseline to T2 and persists B without losing draft", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const updateCalls: AutosaveUpdateFieldPayload[] = [];
  const T1 = "2026-11-25T10:00:00.000Z";
  const T2 = "2026-11-25T10:01:00.000Z";
  const T3 = "2026-11-25T10:02:00.000Z";

  const danglingA = createDeferred<{ id: string; updatedAt: string }>();
  const deferredB = createDeferred<{ id: string; updatedAt: string }>();

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    requestTimeoutMs: 5000,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: (payload) => {
        updateCalls.push(payload);
        return updateCalls.length === 1 ? danglingA.promise : deferredB.promise;
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: async () => {
        const fields = baseFields();
        fields[0] = { ...fields[0]!, label: "Edit A", updatedAt: T2 };
        return { form: baseForm({ updatedAt: T1 }), fields };
      },
    },
  });

  controller.initialize(baseForm({ updatedAt: T1 }), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Edit A" }, { immediate: true });
  await flushMicrotasks();
  assert.strictEqual(updateCalls[0]?.expectedUpdatedAt, T1);

  // User makes newer edit B while Request A is in flight
  controller.queueFieldPatch(FIELD_1_ID, { label: "Edit B" });

  // Request A times out at 5000ms (debounce at 400ms already passed while dispatching, so B is ready).
  await timers.advanceBy(5000);

  // Reconciliation advances baseline to T2, preserves B, and sends B with expectedUpdatedAt = T2 (NOT T1!).
  assert.strictEqual(updateCalls.length, 2);
  assert.strictEqual(updateCalls[1]?.label, "Edit B");
  assert.strictEqual(updateCalls[1]?.expectedUpdatedAt, T2);
  assert.strictEqual(controller.getSnapshot().saveState, "saving");

  // Recovery draft E: B must remain preserved in storage until B's persistence is confirmed
  const inFlightDraft = loadRecoveryDraft(storage, USER_ID, FORM_ID);
  assert.ok(inFlightDraft);
  assert.strictEqual(inFlightDraft.fieldPatches[FIELD_1_ID]?.label, "Edit B");

  deferredB.resolve({ id: FIELD_1_ID, updatedAt: T3 });
  await flushMicrotasks();

  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(controller.getSnapshot().fields[0]?.label, "Edit B");
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID), null);

  controller.dispose();
});

test("Timeout Recovery C: Request A does NOT commit (still T1) and times out; newer edit B exists -> retries merged state with T1", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const updateCalls: AutosaveUpdateFieldPayload[] = [];
  const T1 = "2026-11-25T10:00:00.000Z";
  const T2 = "2026-11-25T10:02:00.000Z";
  const danglingA = createDeferred<{ id: string; updatedAt: string }>();

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    requestTimeoutMs: 5000,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: (payload) => {
        updateCalls.push(payload);
        if (updateCalls.length === 1) return danglingA.promise;
        return Promise.resolve({ id: payload.fieldId, updatedAt: T2 });
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: async () => ({ form: baseForm({ updatedAt: T1 }), fields: baseFields() }),
    },
  });

  controller.initialize(baseForm({ updatedAt: T1 }), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Edit A" }, { immediate: true });
  await flushMicrotasks();

  // Newer edit B modifies a second attribute while A is in flight
  controller.queueFieldPatch(FIELD_1_ID, { placeholder: "Placeholder B" });

  await timers.advanceBy(5000);

  // Server still at T1 -> retry merges A + B and succeeds with T1 -> T2
  assert.strictEqual(updateCalls.length, 2);
  assert.strictEqual(updateCalls[1]?.label, "Edit A");
  assert.strictEqual(updateCalls[1]?.placeholder, "Placeholder B");
  assert.strictEqual(updateCalls[1]?.expectedUpdatedAt, T1);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  controller.dispose();
});

test("Timeout Recovery D: Another tab changes the same field before recovery -> preserves B in conflict state without overwriting other tab", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const updateCalls: AutosaveUpdateFieldPayload[] = [];
  const T1 = "2026-11-25T10:00:00.000Z";
  const T_OTHER = "2026-11-25T10:03:00.000Z";
  const T_FINAL = "2026-11-25T10:04:00.000Z";
  const danglingA = createDeferred<{ id: string; updatedAt: string }>();

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    requestTimeoutMs: 5000,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: (payload) => {
        updateCalls.push(payload);
        if (updateCalls.length === 1) return danglingA.promise;
        return Promise.resolve({ id: payload.fieldId, updatedAt: T_FINAL });
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: async () => {
        const fields = baseFields();
        fields[0] = { ...fields[0]!, label: "Other Tab Edit", updatedAt: T_OTHER };
        return { form: baseForm({ updatedAt: T1 }), fields };
      },
    },
  });

  controller.initialize(baseForm({ updatedAt: T1 }), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Edit A" }, { immediate: true });
  await flushMicrotasks();
  controller.queueFieldPatch(FIELD_1_ID, { label: "Edit B" });

  await timers.advanceBy(5000);

  // Must NOT auto-overwrite "Other Tab Edit", and must NOT discard "Edit B"!
  assert.strictEqual(updateCalls.length, 1, "Must not auto-write over another tab's changes");
  // Background query re-initialization during an unresolved conflict must not clobber preserved draft B.
  controller.initialize(baseForm({ updatedAt: T1 }), [
    { ...baseFields()[0]!, label: "Other Tab Edit", updatedAt: T_OTHER },
    baseFields()[1]!,
  ]);
  const snap = controller.getSnapshot();
  assert.strictEqual(snap.saveState, "error");
  assert.strictEqual(snap.error?.kind, "conflict");
  assert.strictEqual(snap.hasConflict, true);
  assert.strictEqual(snap.fields[0]?.label, "Edit B");
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID)?.fieldPatches[FIELD_1_ID]?.label, "Edit B");

  // Reloading in a fresh controller must STILL preserve B in conflict state without silently discarding it or overwriting server
  const reloadedController = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async (payload) => {
        updateCalls.push(payload);
        return { id: payload.fieldId, updatedAt: T_FINAL };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: async () => {
        const fields = baseFields();
        fields[0] = { ...fields[0]!, label: "Other Tab Edit", updatedAt: T_OTHER };
        return { form: baseForm({ updatedAt: T1 }), fields };
      },
    },
  });

  const otherTabFields = baseFields();
  otherTabFields[0] = { ...otherTabFields[0]!, label: "Other Tab Edit", updatedAt: T_OTHER };
  reloadedController.initialize(baseForm({ updatedAt: T1 }), otherTabFields);

  const reloadedSnap = reloadedController.getSnapshot();
  assert.strictEqual(reloadedSnap.saveState, "error");
  assert.strictEqual(reloadedSnap.hasConflict, true);
  assert.strictEqual(reloadedSnap.fields[0]?.label, "Other Tab Edit", "Must not auto-overwrite newer server field on reload");
  assert.ok(loadRecoveryDraft(storage, USER_ID, FORM_ID), "Conflicting draft preserved for explicit user resolution");

  // Explicit Keep Mine resolves conflict and persists B cleanly on top of T_OTHER
  const res = await reloadedController.resolveConflictKeepMine();
  assert.strictEqual(res.ok, true);
  assert.strictEqual(updateCalls[1]?.label, "Edit B");
  assert.strictEqual(updateCalls[1]?.expectedUpdatedAt, T_OTHER);
  assert.strictEqual(reloadedController.getSnapshot().saveState, "saved");
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID), null);

  controller.dispose();
  reloadedController.dispose();
});

test("Timeout Recovery Page Reload: Reloading after timed-out Request A committed preserves newer edit B", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const T1 = "2026-11-25T10:00:00.000Z";
  const T2 = "2026-11-25T10:01:00.000Z";

  // Simulate persisted draft written right after Request A timed out and user edited B
  saveRecoveryDraft(storage, {
    version: 1,
    userId: USER_ID,
    formId: FORM_ID,
    savedAt: timers.nowMs,
    baseFormUpdatedAt: T1,
    baseFieldUpdatedAts: { [FIELD_1_ID]: T1 },
    formPatch: {},
    fieldPatches: { [FIELD_1_ID]: { label: "Edit B" } },
    orderedFieldIds: null,
    unconfirmedTimedOut: {
      type: "field",
      fieldId: FIELD_1_ID,
      patch: { label: "Edit A" },
      baseField: baseFields()[0]!,
      baseUpdatedAt: T1,
    },
  });

  const updateCalls: AutosaveUpdateFieldPayload[] = [];
  const serverFields = baseFields();
  serverFields[0] = { ...serverFields[0]!, label: "Edit A", updatedAt: T2 };

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async (payload) => {
        updateCalls.push(payload);
        return { id: payload.fieldId, updatedAt: "2026-11-25T10:02:00.000Z" };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: async () => ({ form: baseForm({ updatedAt: T1 }), fields: serverFields }),
    },
  });

  controller.initialize(baseForm({ updatedAt: T1 }), serverFields);
  assert.strictEqual(controller.getSnapshot().recoveryRestored, true);
  assert.strictEqual(controller.getSnapshot().fields[0]?.label, "Edit B");

  await timers.advanceBy(400);
  assert.strictEqual(updateCalls.length, 1);
  assert.strictEqual(updateCalls[0]?.label, "Edit B");
  assert.strictEqual(updateCalls[0]?.expectedUpdatedAt, T2);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  controller.dispose();
});

// ---------------------------------------------------------------------------
// Correction 2: Reorder Optimistic Concurrency & Recovery Tests (C & D)
// ---------------------------------------------------------------------------

test("Reorder Concurrency C: Client sends expectedUpdatedAt and recovery restores reorder when baseline remains valid", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const T1 = "2026-11-25T10:00:00.000Z";
  const T2 = "2026-11-25T10:01:00.000Z";
  const reorderCalls: AutosaveReorderFieldsPayload[] = [];

  saveRecoveryDraft(storage, {
    version: 1,
    userId: USER_ID,
    formId: FORM_ID,
    savedAt: timers.nowMs,
    baseFormUpdatedAt: T1,
    baseFieldUpdatedAts: {},
    baseOrderUpdatedAt: T1,
    baseOrderBaseline: [FIELD_1_ID, FIELD_2_ID],
    formPatch: {},
    fieldPatches: {},
    orderedFieldIds: [FIELD_2_ID, FIELD_1_ID],
  });

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async () => ({ id: FIELD_1_ID }),
      reorderFields: async (payload) => {
        reorderCalls.push(payload);
        return { ok: true, updatedAt: T2 };
      },
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm({ updatedAt: T1 }), baseFields());
  assert.strictEqual(controller.getSnapshot().recoveryRestored, true);
  assert.deepStrictEqual(
    controller.getSnapshot().fields.map((f) => f.id),
    [FIELD_2_ID, FIELD_1_ID],
  );

  await timers.advanceBy(400);
  assert.strictEqual(reorderCalls.length, 1);
  assert.deepStrictEqual(reorderCalls[0], {
    formId: FORM_ID,
    orderedFieldIds: [FIELD_2_ID, FIELD_1_ID],
    expectedUpdatedAt: T1,
  });
  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(controller.getSnapshot().form?.updatedAt, T2);

  controller.dispose();
});

test("Reorder Concurrency D: Stale reorder recovery does not overwrite a newer server order", () => {
  const T1 = "2026-11-25T10:00:00.000Z";
  const T2 = "2026-11-25T10:05:00.000Z";

  const draft = {
    version: 1 as const,
    userId: USER_ID,
    formId: FORM_ID,
    savedAt: 1_700_000_000_000,
    baseFormUpdatedAt: T1,
    baseFieldUpdatedAts: {},
    baseOrderUpdatedAt: T1,
    baseOrderBaseline: [FIELD_1_ID, FIELD_2_ID],
    formPatch: {},
    fieldPatches: {},
    orderedFieldIds: [FIELD_2_ID, FIELD_1_ID],
  };

  // Server updated form/order more recently (T2 > T1)
  const newerServerForm = baseForm({ updatedAt: T2 });
  const reconciled = reconcileRecoveryDraft(draft, newerServerForm, baseFields());
  assert.strictEqual(reconciled.orderedFieldIds, null, "Stale reorder must NOT auto-apply over newer server state");
  assert.strictEqual(reconciled.discardedStale, true);
  assert.strictEqual(reconciled.hasConflicts, true);
  assert.deepStrictEqual(reconciled.conflictingDraft.orderedFieldIds, [FIELD_2_ID, FIELD_1_ID]);
});

// ---------------------------------------------------------------------------
// Correction 3: runExclusive Failure Handling Tests (A-E)
// ---------------------------------------------------------------------------

test("runExclusive A: Successful flush allows structural action to proceed", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const orderOfEvents: string[] = [];

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async () => {
        orderOfEvents.push("field_saved");
        return { id: FIELD_1_ID, updatedAt: "2026-11-25T10:01:00.000Z" };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Updated Before Structural" });

  const result = await controller.runExclusive(async () => {
    orderOfEvents.push("structural_action");
    return "created-id";
  });

  assert.strictEqual(result, "created-id");
  assert.deepStrictEqual(orderOfEvents, ["field_saved", "structural_action"]);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  controller.dispose();
});

test("runExclusive B: Permanent save failure blocks structural action and preserves draft", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  let structuralRan = false;

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async () => {
        throw { data: { code: "FORBIDDEN", httpStatus: 403 }, message: "Permission denied" };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Blocked Edit" });

  await assert.rejects(
    () =>
      controller.runExclusive(async () => {
        structuralRan = true;
        return "should-not-run";
      }),
    (err: unknown) => err instanceof AutosavePrerequisiteError && err.autosaveError?.kind === "forbidden",
  );

  assert.strictEqual(structuralRan, false);
  assert.strictEqual(controller.getSnapshot().fields[0]?.label, "Blocked Edit");
  assert.ok(loadRecoveryDraft(storage, USER_ID, FORM_ID));

  controller.dispose();
});

test("runExclusive C & D: Exhausted transient retries block structural action, then manual retry allows action", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  let shouldFail = true;
  let structuralRuns = 0;

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    retryDelaysMs: [1000, 2000],
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async () => {
        if (shouldFail) {
          throw new TypeError("Failed to fetch");
        }
        return { id: FIELD_1_ID, updatedAt: "2026-11-25T10:05:00.000Z" };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Pending Edit" });

  // Exhaust retries (initial + 2 retries = 3 attempts)
  await timers.advanceBy(400 + 1000 + 2000 + 5000);
  assert.strictEqual(controller.getSnapshot().saveState, "error");
  assert.strictEqual(controller.getSnapshot().isRetrying, false);

  await assert.rejects(
    () =>
      controller.runExclusive(async () => {
        structuralRuns++;
        return "blocked";
      }),
    (err: unknown) => err instanceof AutosavePrerequisiteError,
  );
  assert.strictEqual(structuralRuns, 0);
  assert.ok(loadRecoveryDraft(storage, USER_ID, FORM_ID), "Draft must remain preserved");

  // Network recovers -> manual retry succeeds -> structural action now proceeds
  shouldFail = false;
  const retryRes = await controller.retry();
  assert.strictEqual(retryRes.ok, true);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");

  const structuralResult = await controller.runExclusive(async () => {
    structuralRuns++;
    return "allowed";
  });
  assert.strictEqual(structuralResult, "allowed");
  assert.strictEqual(structuralRuns, 1);

  controller.dispose();
});

test("runExclusive E: Concurrent callers while save is in flight do not deadlock and execute in strict order", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  const inFlightSave = createDeferred<{ id: string; updatedAt: string }>();
  const log: string[] = [];

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    debounceMs: 400,
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: () => {
        log.push("save_started");
        return inFlightSave.promise;
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "In-flight Edit" }, { immediate: true });
  await flushMicrotasks();
  assert.deepStrictEqual(log, ["save_started"]);

  const action1Deferred = createDeferred<string>();
  const p1 = controller.runExclusive(async () => {
    log.push("action_1_start");
    const v = await action1Deferred.promise;
    log.push("action_1_end");
    return v;
  });
  const p2 = controller.runExclusive(async () => {
    log.push("action_2");
    return "two";
  });

  await flushMicrotasks();
  // Neither structural action can run until in-flight save finishes
  assert.deepStrictEqual(log, ["save_started"]);

  inFlightSave.resolve({ id: FIELD_1_ID, updatedAt: "2026-11-25T10:02:00.000Z" });
  await flushMicrotasks();
  assert.deepStrictEqual(log, ["save_started", "action_1_start"]);

  action1Deferred.resolve("one");
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.strictEqual(r1, "one");
  assert.strictEqual(r2, "two");
  assert.deepStrictEqual(log, ["save_started", "action_1_start", "action_1_end", "action_2"]);

  controller.dispose();
});

// ---------------------------------------------------------------------------
// Rate-Limit (429) & Storage Failure (503) Compatibility Regression Tests
// ---------------------------------------------------------------------------

test("Autosave 429: respects data.retryAfter and HTTP Retry-After with bounded delay <= 60s and never resets retryCount", async () => {
  const { MAX_RETRY_DELAY_MS, extractRetryAfterMs } = await import("../../../apps/web/lib/builder-autosave");
  const { shouldRetryQuery, mapActionError } = await import("../../../apps/web/lib/errors");

  // Extraction from data.retryAfter, Headers, and plain header records
  assert.strictEqual(extractRetryAfterMs({ data: { retryAfter: 12 } }), 12_000);
  assert.strictEqual(
    extractRetryAfterMs({ meta: { response: { headers: new Headers({ "Retry-After": "9" }) } } }),
    9_000,
  );
  assert.strictEqual(
    extractRetryAfterMs({ data: { retryAfter: 5 }, headers: { "retry-after": "15" } }),
    15_000,
  );

  // React Query retry predicate avoids blind retries on 429 and 503
  assert.strictEqual(shouldRetryQuery(0, { data: { code: "TOO_MANY_REQUESTS", httpStatus: 429 } }), false);
  assert.strictEqual(shouldRetryQuery(0, { data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 } }), false);
  assert.strictEqual(shouldRetryQuery(0, { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } }), true);
  assert.strictEqual(shouldRetryQuery(1, { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } }), false);

  assert.strictEqual(
    mapActionError({ data: { code: "TOO_MANY_REQUESTS", httpStatus: 429 } }),
    "Too many requests. Please try again later.",
  );
  assert.strictEqual(
    mapActionError({ data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 } }),
    "Service temporarily unavailable. Please try again shortly.",
  );

  // Controller test: 429 with Retry-After=5s, then 429 with Retry-After=120s (capped at 60s), then 429 exhausting cap
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  let calls = 0;
  let errorToasts = 0;
  const scheduledOffsets: number[] = [];
  let lastAttemptAt = timers.nowMs;

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    random: () => 0.5,
    debounceMs: 400,
    retryDelaysMs: [1000, 2000, 4000],
    onError: () => {
      errorToasts++;
    },
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async () => {
        calls++;
        scheduledOffsets.push(timers.nowMs - lastAttemptAt);
        lastAttemptAt = timers.nowMs;
        if (calls === 1) {
          throw {
            data: { code: "TOO_MANY_REQUESTS", httpStatus: 429, retryAfter: 5 },
            message: "Too many requests",
          };
        }
        if (calls === 2) {
          throw {
            data: { code: "TOO_MANY_REQUESTS", httpStatus: 429 },
            meta: { response: { headers: new Headers({ "Retry-After": "120" }) } },
            message: "Too many requests",
          };
        }
        throw {
          data: { code: "TOO_MANY_REQUESTS", httpStatus: 429, retryAfter: 3 },
          message: "Too many requests",
        };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Rate Limited Edit" });

  // Initial debounced attempt at 400ms
  await timers.advanceBy(400);
  assert.strictEqual(calls, 1);
  assert.strictEqual(controller.getSnapshot().retryCount, 1);
  assert.strictEqual(controller.getSnapshot().isRetrying, true);
  assert.ok(loadRecoveryDraft(storage, USER_ID, FORM_ID), "Draft must be saved locally on 429");

  // Should NOT retry before 5000ms (Retry-After: 5)
  await timers.advanceBy(4500);
  assert.strictEqual(calls, 1, "Must honor Retry-After=5s floor");

  // Even if user edits again while in 429 cooldown, retryCount must NOT reset
  controller.queueFieldPatch(FIELD_1_ID, { label: "Rate Limited Edit 2" });
  assert.strictEqual(controller.getSnapshot().retryCount, 1, "New edit during 429 must not reset retryCount");

  // Retry 1 fires at 5500ms (5000ms + 500ms jitter), i.e. 1000ms after the 4500ms mark
  await timers.advanceBy(1000);
  assert.strictEqual(calls, 2);
  assert.strictEqual(controller.getSnapshot().retryCount, 2, "Repeated 429 must increment retryCount, never reset");

  // Attempt 2 had Retry-After: 120s -> must be capped at MAX_RETRY_DELAY_MS (60,000ms)
  await timers.advanceBy(MAX_RETRY_DELAY_MS - 1);
  assert.strictEqual(calls, 2, "Delay capped at 60s should wait full 60s for Retry-After=120s");
  await timers.advanceBy(1);
  assert.strictEqual(calls, 3, "Retry 2 must fire at <= 60s cap");
  assert.strictEqual(controller.getSnapshot().retryCount, 3);

  // Attempt 3 (retryCount=2 -> 3) had retryAfter: 3s (+500ms jitter = 3500ms), then Attempt 4 hits cap (3) and stops
  await timers.advanceBy(20_000);
  assert.strictEqual(calls, 4, "Must stop after initial attempt + 3 bounded retries");
  assert.strictEqual(controller.getSnapshot().retryCount, 3);
  assert.strictEqual(controller.getSnapshot().isRetrying, false);
  assert.strictEqual(errorToasts, 1);
  assert.ok(loadRecoveryDraft(storage, USER_ID, FORM_ID), "Draft must remain preserved after retry cap");

  controller.dispose();
});

test("Autosave 503 & 429 exhaustion: stops at retry cap, keeps local draft intact, and recovers on manual retry", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  let calls = 0;
  let failMode: "503" | "429" | "ok" = "503";
  let onErrorCount = 0;

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    random: () => 0,
    debounceMs: 400,
    retryDelaysMs: [1000, 2000, 4000],
    onError: () => {
      onErrorCount++;
    },
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async () => {
        calls++;
        if (failMode === "503") {
          throw {
            data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 },
            message: "Service temporarily unavailable. Please try again shortly.",
          };
        }
        if (failMode === "429") {
          throw {
            data: { code: "TOO_MANY_REQUESTS", httpStatus: 429, retryAfter: 2 },
            message: "Too many requests. Please try again later.",
          };
        }
        return { id: FIELD_1_ID, updatedAt: "2026-11-25T10:15:00.000Z" };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Preserved Across 503" });

  // Initial + 3 retries = 4 total attempts, then stops
  await timers.advanceBy(400 + 1000 + 2000 + 4000 + 5000);
  assert.strictEqual(calls, 4);
  assert.strictEqual(onErrorCount, 1);
  assert.strictEqual(controller.getSnapshot().saveState, "error");
  assert.strictEqual(controller.getSnapshot().isRetrying, false);
  assert.strictEqual(controller.getSnapshot().hasUnsavedChanges, true);
  assert.strictEqual(controller.getSnapshot().fields[0]?.label, "Preserved Across 503");

  const draft = loadRecoveryDraft(storage, USER_ID, FORM_ID);
  assert.ok(draft, "Recovery draft must remain in localStorage after 503 exhaustion");
  assert.strictEqual(draft.fieldPatches[FIELD_1_ID]?.label, "Preserved Across 503");

  // Manual retry succeeds when backend recovers
  failMode = "ok";
  const res = await controller.retry();
  assert.strictEqual(res.ok, true);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(controller.getSnapshot().retryCount, 0);
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID), null);

  controller.dispose();
});

test("Autosave 503 backoff preservation: user edits during active 503 timer keep retryCount, backoff deadline, recovery draft, and manual retry", async () => {
  const timers = new FakeTimers();
  const storage = new MemoryStorage();
  let calls = 0;
  let fail503 = true;
  const savedLabels = new Map<string, string>();
  const callTimestamps: number[] = [];

  const controller = new BuilderAutosaveController({
    formId: FORM_ID,
    userId: USER_ID,
    storage,
    timers,
    now: () => timers.nowMs,
    random: () => 0.5,
    debounceMs: 400,
    retryDelaysMs: [1000, 2000, 4000],
    transport: {
      updateForm: async () => ({ id: FORM_ID }),
      updateField: async (payload) => {
        calls++;
        callTimestamps.push(timers.nowMs);
        if (fail503) {
          throw {
            data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 },
            message: "Service temporarily unavailable. Please try again shortly.",
          };
        }
        if (payload.label !== undefined) {
          savedLabels.set(payload.fieldId, payload.label);
        }
        return { id: payload.fieldId, updatedAt: "2026-11-27T15:30:00.000Z" };
      },
      reorderFields: async () => ({ ok: true }),
      fetchFormState: defaultFetchFormState(),
    },
  });

  controller.initialize(baseForm(), baseFields());
  controller.queueFieldPatch(FIELD_1_ID, { label: "Field 1 Initial" });

  // First attempt fires after 400ms debounce -> 503; retry 1 scheduled at 1000ms + 100ms jitter = 1100ms
  await timers.advanceBy(400);
  assert.strictEqual(calls, 1);
  assert.strictEqual(controller.getSnapshot().retryCount, 1);
  assert.strictEqual(controller.getSnapshot().isRetrying, true);

  // User edits a second field 300ms later while retry timer is active
  await timers.advanceBy(300);
  controller.queueFieldPatch(FIELD_2_ID, { label: "Field 2 Added During 503" });
  assert.strictEqual(controller.getSnapshot().retryCount, 1, "Edit during active 503 backoff must not reset retryCount");
  assert.strictEqual(controller.getSnapshot().isRetrying, true);
  assert.strictEqual(controller.getSnapshot().fields[1]?.label, "Field 2 Added During 503");

  // Draft contains both edits immediately
  const midDraft = loadRecoveryDraft(storage, USER_ID, FORM_ID);
  assert.strictEqual(midDraft?.fieldPatches[FIELD_1_ID]?.label, "Field 1 Initial");
  assert.strictEqual(midDraft?.fieldPatches[FIELD_2_ID]?.label, "Field 2 Added During 503");

  // Past normal 400ms debounce and 1ms before 1100ms retry deadline -> no early attempt
  await timers.advanceBy(799);
  assert.strictEqual(calls, 1, "New edit must not trigger an early retry before scheduled 503 backoff");

  // Advance final 1ms -> retry 1 fires at 1100ms -> 503; retry 2 scheduled at 2000ms + 100ms jitter = 2100ms
  await timers.advanceBy(1);
  assert.strictEqual(calls, 2);
  assert.strictEqual(controller.getSnapshot().retryCount, 2);

  // Multiple further edits during active retry 2 (non-immediate and immediate) still respect active timer & budget
  await timers.advanceBy(500);
  controller.queueFieldPatch(FIELD_1_ID, { label: "Field 1 Revised During Backoff" });
  await timers.advanceBy(500);
  controller.queueFieldPatch(FIELD_2_ID, { label: "Field 2 Revised During Backoff" }, { immediate: true });
  assert.strictEqual(controller.getSnapshot().retryCount, 2);
  assert.strictEqual(calls, 2, "Repeated edits during 503 retry timer must not fire extra requests early");

  // With baseMs=2000 and random=0.5, maxJitter=400 -> jitter=200 -> scheduled delay=2200ms.
  // 1ms before 2200ms -> still no attempt; final 1ms -> retry 2 fires -> 503; retry 3 at 4400ms.
  await timers.advanceBy(1199);
  assert.strictEqual(calls, 2, "Must wait full 2200ms backoff before retry 2");
  await timers.advanceBy(1);
  assert.strictEqual(calls, 3);
  assert.strictEqual(controller.getSnapshot().retryCount, 3);

  // Advance well past final retry -> retry 3 fires at 4100ms -> 503 -> bounded retry budget exhausted (4 total calls)
  await timers.advanceBy(10_000);
  assert.strictEqual(calls, 4, "Automatic retries must stay bounded at initial + 3 retries despite multiple user edits");
  assert.strictEqual(controller.getSnapshot().isRetrying, false);
  assert.strictEqual(controller.getSnapshot().saveState, "error");
  assert.strictEqual(controller.getSnapshot().retryCount, 3);

  const finalDraft = loadRecoveryDraft(storage, USER_ID, FORM_ID);
  assert.strictEqual(finalDraft?.fieldPatches[FIELD_1_ID]?.label, "Field 1 Revised During Backoff");
  assert.strictEqual(finalDraft?.fieldPatches[FIELD_2_ID]?.label, "Field 2 Revised During Backoff");

  // Server recovers and manual retry succeeds cleanly for both latest edits
  fail503 = false;
  const retryResult = await controller.retry();
  assert.strictEqual(retryResult.ok, true);
  assert.strictEqual(controller.getSnapshot().saveState, "saved");
  assert.strictEqual(controller.getSnapshot().retryCount, 0);
  assert.strictEqual(savedLabels.get(FIELD_1_ID), "Field 1 Revised During Backoff");
  assert.strictEqual(savedLabels.get(FIELD_2_ID), "Field 2 Revised During Backoff");
  assert.strictEqual(loadRecoveryDraft(storage, USER_ID, FORM_ID), null);

  controller.dispose();
});
