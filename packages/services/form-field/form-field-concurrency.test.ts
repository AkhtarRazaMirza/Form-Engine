import test from "node:test";
import assert from "node:assert";
import { db } from "@repo/database";
import { formsTable } from "@repo/database/models/form";
import { formFieldsTable } from "@repo/database/models/form-field";
import FormFieldService, { FormFieldServiceError } from "./index";

const FORM_ID = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const FIELD_1_ID = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const FIELD_2_ID = "cccccccc-cccc-4ccc-accc-cccccccccccc";
const NEW_FIELD_ID = "dddddddd-dddd-4ddd-addd-dddddddddddd";

interface FormRow {
  id: string;
  updatedAt: Date | null;
}

interface FieldRow {
  id: string;
  formId: string | null;
  label: string;
  labelKey: string;
  type: "TEXT" | "NUMBER" | "EMAIL" | "YES_NO" | "PASSWORD";
  description: string | null;
  placeholder: string | null;
  isRequired: boolean;
  index: string;
  updatedAt: Date | null;
}

interface ExtractedPredicates {
  filters: Map<string, unknown>;
  nullCols: Set<string>;
}

/**
 * Extracts column equality and IS NULL predicates from a Drizzle SQL AST so
 * the in-memory transactional simulator executes real service WHERE clauses.
 */
function extractPredicates(node: unknown, out: ExtractedPredicates = { filters: new Map(), nullCols: new Set() }): ExtractedPredicates {
  if (!node || typeof node !== "object") return out;
  const chunks = (node as { queryChunks?: unknown[] }).queryChunks;
  if (!Array.isArray(chunks)) return out;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i] as Record<string, unknown> | undefined;
    if (!chunk || typeof chunk !== "object") continue;

    if (Array.isArray(chunk.queryChunks)) {
      extractPredicates(chunk, out);
      continue;
    }

    // Column followed by " = " StringChunk followed by Param
    if (typeof chunk.name === "string" && chunk.table) {
      const next = chunks[i + 1] as { value?: string[] } | undefined;
      const after = chunks[i + 2] as { value?: unknown } | undefined;
      const nextText = Array.isArray(next?.value) ? next.value.join("") : "";

      if (nextText.includes("is null")) {
        out.nullCols.add(chunk.name);
      } else if (nextText.includes("=") && after && "value" in after) {
        out.filters.set(chunk.name, after.value);
      }
    }
  }
  return out;
}

function matchesForm(row: FormRow, pred: ExtractedPredicates): boolean {
  if (pred.filters.has("id") && row.id !== pred.filters.get("id")) return false;
  if (pred.nullCols.has("updated_at") && row.updatedAt !== null) return false;
  if (pred.filters.has("updated_at")) {
    const expected = pred.filters.get("updated_at") as Date;
    if (!row.updatedAt || row.updatedAt.getTime() !== expected.getTime()) return false;
  }
  return true;
}

function matchesField(row: FieldRow, pred: ExtractedPredicates): boolean {
  if (pred.filters.has("id") && row.id !== pred.filters.get("id")) return false;
  if (pred.filters.has("form_id") && row.formId !== pred.filters.get("form_id")) return false;
  return true;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(val: T): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (val: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * In-memory PostgreSQL-like transactional harness:
 * - Snapshots state on transaction entry and rolls back on any throw.
 * - Serializes concurrent transactions per `forms(formId)` exclusive lock,
 *   allowing deterministic interleaving tests and recording lock ordering.
 */
class TransactionalMockDb {
  public forms = new Map<string, FormRow>();
  public fields = new Map<string, FieldRow>();
  public opLog: string[] = [];

  public failOnFieldInsert = false;
  public failOnFieldDelete = false;
  public afterParentLockHook?: (txId: number) => Promise<void>;

  private txSeq = 0;
  private formLocks = new Map<string, Promise<void>>();

  constructor(initialForms: FormRow[], initialFields: FieldRow[]) {
    for (const f of initialForms) this.forms.set(f.id, { ...f });
    for (const f of initialFields) this.fields.set(f.id, { ...f });
  }

  private async acquireFormLock(formId: string, heldLocks: Set<string>, txId: number): Promise<() => void> {
    if (heldLocks.has(formId)) return () => {};
    while (this.formLocks.has(formId)) {
      await this.formLocks.get(formId);
    }
    let release!: () => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    this.formLocks.set(formId, gate);
    heldLocks.add(formId);
    this.opLog.push(`tx${txId}:lock_form:${formId}`);

    return () => {
      this.formLocks.delete(formId);
      heldLocks.delete(formId);
      release();
    };
  }

  public install() {
    const originalTransaction = db.transaction;

    db.transaction = (async (fn: (tx: unknown) => Promise<unknown>) => {
      const txId = ++this.txSeq;
      const heldLocks = new Set<string>();
      const releasers: Array<() => void> = [];

      // Per-transaction staged working copy committed atomically on success.
      const stagedForms = new Map(
        Array.from(this.forms.entries()).map(([k, v]) => [k, { ...v, updatedAt: v.updatedAt ? new Date(v.updatedAt) : null }]),
      );
      const stagedFields = new Map(
        Array.from(this.fields.entries()).map(([k, v]) => [k, { ...v, updatedAt: v.updatedAt ? new Date(v.updatedAt) : null }]),
      );

      // Refresh staged parent form once the exclusive lock is acquired (READ COMMITTED semantics).
      const refreshFormFromCommitted = (formId: string) => {
        const latest = this.forms.get(formId);
        if (latest) {
          stagedForms.set(formId, { ...latest, updatedAt: latest.updatedAt ? new Date(latest.updatedAt) : null });
        } else {
          stagedForms.delete(formId);
        }
        // Also refresh committed fields for this form so post-lock reads see committed state.
        for (const [id, f] of Array.from(stagedFields.entries())) {
          if (f.formId === formId) stagedFields.delete(id);
        }
        for (const [id, f] of this.fields.entries()) {
          if (f.formId === formId) {
            stagedFields.set(id, { ...f, updatedAt: f.updatedAt ? new Date(f.updatedAt) : null });
          }
        }
      };

      const tx = {
        select: (cols?: Record<string, unknown>) => ({
          from: (table: unknown) => ({
            where: (cond: unknown) => {
              const pred = extractPredicates(cond);
              if (table === formsTable) {
                const runSelect = async (withLock: boolean) => {
                  const targetId = String(pred.filters.get("id") ?? "");
                  if (withLock && targetId) {
                    const release = await this.acquireFormLock(targetId, heldLocks, txId);
                    releasers.push(release);
                    refreshFormFromCommitted(targetId);
                    if (this.afterParentLockHook) await this.afterParentLockHook(txId);
                  }
                  return Array.from(stagedForms.values()).filter((r) => matchesForm(r, pred));
                };
                const p = runSelect(false) as Promise<FormRow[]> & { for?: (mode: string) => Promise<FormRow[]> };
                p.for = () => runSelect(true);
                return p;
              }

              // formFieldsTable select
              return (async () => {
                const rows = Array.from(stagedFields.values()).filter((r) => matchesField(r, pred));
                if (cols && "maxIndex" in cols) {
                  let maxIdx: string | null = null;
                  for (const r of rows) {
                    if (maxIdx === null || parseFloat(r.index) > parseFloat(maxIdx)) {
                      maxIdx = r.index;
                    }
                  }
                  return [{ maxIndex: maxIdx }];
                }
                return rows;
              })();
            },
          }),
        }),

        update: (table: unknown) => ({
          set: (patch: Record<string, unknown>) => ({
            where: (cond: unknown) => ({
              returning: async () => {
                const pred = extractPredicates(cond);
                if (table === formsTable) {
                  const targetId = String(pred.filters.get("id") ?? "");
                  if (targetId && !heldLocks.has(targetId)) {
                    const release = await this.acquireFormLock(targetId, heldLocks, txId);
                    releasers.push(release);
                    refreshFormFromCommitted(targetId);
                    if (this.afterParentLockHook) await this.afterParentLockHook(txId);
                  }
                  this.opLog.push(`tx${txId}:update_form`);
                  const matched: FormRow[] = [];
                  for (const row of stagedForms.values()) {
                    if (matchesForm(row, pred)) {
                      if (patch.updatedAt !== undefined) {
                        row.updatedAt = patch.updatedAt as Date | null;
                      }
                      matched.push({ ...row });
                    }
                  }
                  return matched;
                }

                // formFieldsTable update
                this.opLog.push(`tx${txId}:update_field:${String(patch.index ?? "")}`);
                const matched: FieldRow[] = [];
                for (const row of stagedFields.values()) {
                  if (matchesField(row, pred)) {
                    if (patch.index !== undefined) row.index = String(patch.index);
                    if (patch.updatedAt !== undefined) row.updatedAt = patch.updatedAt as Date | null;
                    matched.push({ ...row });
                  }
                }
                return matched;
              },
            }),
          }),
        }),

        insert: (table: unknown) => ({
          values: (vals: Record<string, unknown>) => ({
            returning: async () => {
              if (table === formFieldsTable) {
                this.opLog.push(`tx${txId}:insert_field`);
                if (this.failOnFieldInsert) {
                  throw new Error("Simulated insert failure");
                }
                const row: FieldRow = {
                  id: NEW_FIELD_ID,
                  formId: (vals.formId as string | null) ?? null,
                  label: String(vals.label),
                  labelKey: String(vals.labelKey),
                  type: vals.type as FieldRow["type"],
                  description: (vals.description as string | null) ?? null,
                  placeholder: (vals.placeholder as string | null) ?? null,
                  isRequired: Boolean(vals.isRequired),
                  index: String(vals.index),
                  updatedAt: (vals.updatedAt as Date | null) ?? null,
                };
                stagedFields.set(row.id, row);
                return [{ id: row.id, updatedAt: row.updatedAt }];
              }
              return [];
            },
          }),
        }),

        delete: (table: unknown) => ({
          where: (cond: unknown) => ({
            returning: async () => {
              if (table === formFieldsTable) {
                this.opLog.push(`tx${txId}:delete_field`);
                if (this.failOnFieldDelete) {
                  throw new Error("Simulated delete failure");
                }
                const pred = extractPredicates(cond);
                const deleted: FieldRow[] = [];
                for (const [id, row] of Array.from(stagedFields.entries())) {
                  if (matchesField(row, pred)) {
                    stagedFields.delete(id);
                    deleted.push({ ...row });
                  }
                }
                return deleted;
              }
              return [];
            },
          }),
        }),
      };

      try {
        const result = await fn(tx);
        // Commit staged changes atomically
        this.forms = stagedForms;
        this.fields = stagedFields;
        this.opLog.push(`tx${txId}:commit`);
        return result;
      } catch (err) {
        // Automatic rollback: committed `this.forms` and `this.fields` remain untouched!
        this.opLog.push(`tx${txId}:rollback`);
        throw err;
      } finally {
        for (const release of releasers.reverse()) {
          release();
        }
      }
    }) as typeof db.transaction;

    return () => {
      db.transaction = originalTransaction;
    };
  }
}

function seedFields(updatedAt: Date): FieldRow[] {
  return [
    {
      id: FIELD_1_ID,
      formId: FORM_ID,
      label: "First",
      labelKey: "first",
      type: "TEXT",
      description: null,
      placeholder: null,
      isRequired: false,
      index: "1.00",
      updatedAt,
    },
    {
      id: FIELD_2_ID,
      formId: FORM_ID,
      label: "Second",
      labelKey: "second",
      type: "TEXT",
      description: null,
      placeholder: null,
      isRequired: false,
      index: "2.00",
      updatedAt,
    },
  ];
}

// ---------------------------------------------------------------------------
// Regression Tests: Transactional Concurrency & Rollback
// ---------------------------------------------------------------------------

test("Concurrency 1: createField and reorderFields serialize via parent form lock (stale reorder gets CONFLICT)", async () => {
  const T1 = new Date("2026-11-26T10:00:00.000Z");
  const mockDb = new TransactionalMockDb([{ id: FORM_ID, updatedAt: T1 }], seedFields(T1));
  const restore = mockDb.install();

  const createPausedAfterLock = createDeferred<void>();
  const createEnteredLock = createDeferred<void>();

  mockDb.afterParentLockHook = async (txId) => {
    if (txId === 1) {
      createEnteredLock.resolve();
      await createPausedAfterLock.promise;
    }
  };

  try {
    const service = new FormFieldService();

    // Start createField (tx1): acquires parent form lock FIRST, then pauses before inserting child field.
    const createPromise = service.createField({
      formId: FORM_ID,
      label: "Third",
      type: "TEXT",
      isRequired: false,
    });

    await createEnteredLock.promise;

    // Concurrent reorderFields (tx2) with T1 starts while tx1 holds the parent form lock.
    const reorderPromise = service.reorderFields({
      formId: FORM_ID,
      orderedFieldIds: [FIELD_2_ID, FIELD_1_ID],
      expectedUpdatedAt: T1,
    });

    // Release tx1 to insert the field and commit.
    createPausedAfterLock.resolve();

    const created = await createPromise;
    assert.strictEqual(created.index, "3.00");
    assert.ok(created.formUpdatedAt.getTime() > T1.getTime());

    // tx2 must see the committed advanced parent version and reject with CONFLICT (never observing partial state).
    await assert.rejects(
      () => reorderPromise,
      (err: unknown) => err instanceof FormFieldServiceError && err.code === "CONFLICT",
    );

    assert.strictEqual(mockDb.fields.size, 3);
  } finally {
    restore();
  }
});

test("Concurrency 2: deleteField and reorderFields serialize via parent form lock (stale reorder gets CONFLICT)", async () => {
  const T1 = new Date("2026-11-26T10:00:00.000Z");
  const mockDb = new TransactionalMockDb([{ id: FORM_ID, updatedAt: T1 }], seedFields(T1));
  const restore = mockDb.install();

  const deletePausedAfterLock = createDeferred<void>();
  const deleteEnteredLock = createDeferred<void>();

  mockDb.afterParentLockHook = async (txId) => {
    if (txId === 1) {
      deleteEnteredLock.resolve();
      await deletePausedAfterLock.promise;
    }
  };

  try {
    const service = new FormFieldService();

    // Start deleteField (tx1): locks parent form BEFORE deleting child row (consistent forms -> form_fields order).
    const deletePromise = service.deleteField({ fieldId: FIELD_2_ID });
    await deleteEnteredLock.promise;

    // Concurrent reorderFields (tx2) with T1 waits on parent form lock.
    const reorderPromise = service.reorderFields({
      formId: FORM_ID,
      orderedFieldIds: [FIELD_2_ID, FIELD_1_ID],
      expectedUpdatedAt: T1,
    });

    deletePausedAfterLock.resolve();

    const deleted = await deletePromise;
    assert.strictEqual(deleted.id, FIELD_2_ID);
    assert.ok(deleted.formUpdatedAt!.getTime() > T1.getTime());

    await assert.rejects(
      () => reorderPromise,
      (err: unknown) => err instanceof FormFieldServiceError && err.code === "CONFLICT",
    );

    assert.strictEqual(mockDb.fields.has(FIELD_2_ID), false);
    assert.strictEqual(mockDb.fields.get(FIELD_1_ID)?.index, "1.00");
  } finally {
    restore();
  }
});

test("Rollback 3: createField failure rolls back both field insert and parent forms.updated_at", async () => {
  const T1 = new Date("2026-11-26T10:00:00.000Z");
  const mockDb = new TransactionalMockDb([{ id: FORM_ID, updatedAt: T1 }], seedFields(T1));
  mockDb.failOnFieldInsert = true;
  const restore = mockDb.install();

  try {
    const service = new FormFieldService();
    await assert.rejects(
      () =>
        service.createField({
          formId: FORM_ID,
          label: "Fails",
          type: "TEXT",
          isRequired: false,
        }),
      /Simulated insert failure/,
    );

    assert.strictEqual(mockDb.forms.get(FORM_ID)?.updatedAt?.getTime(), T1.getTime(), "Parent updatedAt must roll back");
    assert.strictEqual(mockDb.fields.size, 2, "No partial field row may remain");
    assert.ok(mockDb.opLog.includes("tx1:rollback"));
  } finally {
    restore();
  }
});

test("Rollback 4: deleteField failure rolls back both field delete and parent forms.updated_at", async () => {
  const T1 = new Date("2026-11-26T10:00:00.000Z");
  const mockDb = new TransactionalMockDb([{ id: FORM_ID, updatedAt: T1 }], seedFields(T1));
  mockDb.failOnFieldDelete = true;
  const restore = mockDb.install();

  try {
    const service = new FormFieldService();
    await assert.rejects(
      () => service.deleteField({ fieldId: FIELD_2_ID }),
      /Simulated delete failure/,
    );

    assert.strictEqual(mockDb.forms.get(FORM_ID)?.updatedAt?.getTime(), T1.getTime(), "Parent updatedAt must roll back");
    assert.strictEqual(mockDb.fields.size, 2, "Deleted field must be rolled back");
    assert.ok(mockDb.opLog.includes("tx1:rollback"));
  } finally {
    restore();
  }
});

test("Monotonicity 5: Sequential createField, reorderFields, and deleteField strictly advance parent updatedAt even within same ms", async () => {
  const originalNow = Date.now;
  const fixedClockMs = new Date("2026-11-26T12:00:00.000Z").getTime();
  Date.now = () => fixedClockMs;

  const T0 = new Date(fixedClockMs);
  const mockDb = new TransactionalMockDb([{ id: FORM_ID, updatedAt: T0 }], seedFields(T0));
  const restore = mockDb.install();

  try {
    const service = new FormFieldService();

    const created = await service.createField({
      formId: FORM_ID,
      label: "Third",
      type: "TEXT",
      isRequired: false,
    });
    const T1 = created.formUpdatedAt;
    assert.ok(T1.getTime() > T0.getTime(), "createField must strictly advance updatedAt");

    const reordered = await service.reorderFields({
      formId: FORM_ID,
      orderedFieldIds: [NEW_FIELD_ID, FIELD_2_ID, FIELD_1_ID],
      expectedUpdatedAt: T1,
    });
    const T2 = reordered.updatedAt!;
    assert.ok(T2.getTime() > T1.getTime(), "reorderFields must strictly advance updatedAt");

    const deleted = await service.deleteField({ fieldId: NEW_FIELD_ID });
    const T3 = deleted.formUpdatedAt!;
    assert.ok(T3.getTime() > T2.getTime(), "deleteField must strictly advance updatedAt");
  } finally {
    Date.now = originalNow;
    restore();
  }
});

test("Integrity 6 & 7: Stale reorder throws CONFLICT and invalid permutation throws BAD_REQUEST while rolling back parent updatedAt", async () => {
  const T1 = new Date("2026-11-26T10:00:00.000Z");
  const mockDb = new TransactionalMockDb([{ id: FORM_ID, updatedAt: T1 }], seedFields(T1));
  const restore = mockDb.install();

  try {
    const service = new FormFieldService();

    // 1. Stale expectedUpdatedAt -> CONFLICT
    const staleDate = new Date("2026-11-26T09:00:00.000Z");
    await assert.rejects(
      () =>
        service.reorderFields({
          formId: FORM_ID,
          orderedFieldIds: [FIELD_2_ID, FIELD_1_ID],
          expectedUpdatedAt: staleDate,
        }),
      (err: unknown) => err instanceof FormFieldServiceError && err.code === "CONFLICT",
    );
    assert.strictEqual(mockDb.forms.get(FORM_ID)?.updatedAt?.getTime(), T1.getTime());

    // 2. Incomplete permutation -> BAD_REQUEST and parent updatedAt rolled back
    await assert.rejects(
      () =>
        service.reorderFields({
          formId: FORM_ID,
          orderedFieldIds: [FIELD_1_ID],
          expectedUpdatedAt: T1,
        }),
      (err: unknown) => err instanceof FormFieldServiceError && err.code === "BAD_REQUEST",
    );
    assert.strictEqual(
      mockDb.forms.get(FORM_ID)?.updatedAt?.getTime(),
      T1.getTime(),
      "Failed permutation check must roll back parent updatedAt",
    );

    // 3. Duplicate IDs -> BAD_REQUEST and parent updatedAt rolled back
    await assert.rejects(
      () =>
        service.reorderFields({
          formId: FORM_ID,
          orderedFieldIds: [FIELD_1_ID, FIELD_1_ID],
          expectedUpdatedAt: T1,
        }),
      (err: unknown) => err instanceof FormFieldServiceError && err.code === "BAD_REQUEST",
    );
    assert.strictEqual(mockDb.forms.get(FORM_ID)?.updatedAt?.getTime(), T1.getTime());
  } finally {
    restore();
  }
});
