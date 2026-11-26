import test from "node:test";
import assert from "node:assert";
import { TRPCError } from "@trpc/server";
import { generateOpenApiDocument } from "trpc-to-openapi";
import { db } from "@repo/database";
import { serverRouter } from "../../index";
import { formRouter } from "./route";
import { formService, formFieldService, userService } from "../../services";
import FormService, { FormServiceError } from "@repo/services/form";
import FormFieldService, { FormFieldServiceError } from "@repo/services/form-field";

const OWNER_ID = "11111111-1111-4111-a111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-a222-222222222222";
const FORM_ID = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const FIELD_ID = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";

function createContext(token?: string) {
  return {
    createCookie: () => {},
    getCookie: () => token,
    clearCookie: () => {},
  } as any;
}

// ---------------------------------------------------------------------------
// 11 & 12. Authentication and Ownership Enforcement
// ---------------------------------------------------------------------------

test("Security 11: Unauthenticated users cannot update forms or fields", async () => {
  const caller = formRouter.createCaller(createContext(undefined));

  await assert.rejects(
    () => caller.updateForm({ formId: FORM_ID, title: "Hijacked" }),
    (err: unknown) => err instanceof TRPCError && err.code === "UNAUTHORIZED",
  );

  await assert.rejects(
    () => caller.updateField({ fieldId: FIELD_ID, label: "Hijacked" }),
    (err: unknown) => err instanceof TRPCError && err.code === "UNAUTHORIZED",
  );

  await assert.rejects(
    () => caller.reorderFields({ formId: FORM_ID, orderedFieldIds: [FIELD_ID] }),
    (err: unknown) => err instanceof TRPCError && err.code === "UNAUTHORIZED",
  );
});

test("Security 12: Authenticated non-owners cannot update forms or fields", async () => {
  const originalVerifyToken = userService.verifyAndDecodeUserToken;
  const originalVerifyFormOwner = formService.verifyFormOwnership;
  const originalVerifyFieldOwner = formFieldService.verifyFieldOwnership;

  userService.verifyAndDecodeUserToken = async () => ({ id: OTHER_USER_ID }) as any;
  formService.verifyFormOwnership = async (_formId, userId) => userId === OWNER_ID;
  formFieldService.verifyFieldOwnership = async (_fieldId, userId) => userId === OWNER_ID;

  try {
    const caller = formRouter.createCaller(createContext("valid-token"));

    await assert.rejects(
      () => caller.updateForm({ formId: FORM_ID, title: "Other Edit" }),
      (err: unknown) => err instanceof TRPCError && err.code === "FORBIDDEN",
    );

    await assert.rejects(
      () => caller.updateField({ fieldId: FIELD_ID, label: "Other Edit" }),
      (err: unknown) => err instanceof TRPCError && err.code === "FORBIDDEN",
    );

    await assert.rejects(
      () => caller.reorderFields({ formId: FORM_ID, orderedFieldIds: [FIELD_ID] }),
      (err: unknown) => err instanceof TRPCError && err.code === "FORBIDDEN",
    );
  } finally {
    userService.verifyAndDecodeUserToken = originalVerifyToken;
    formService.verifyFormOwnership = originalVerifyFormOwner;
    formFieldService.verifyFieldOwnership = originalVerifyFieldOwner;
  }
});

// ---------------------------------------------------------------------------
// Backend Integrity: Partial Updates, Validation, Optimistic Concurrency
// ---------------------------------------------------------------------------

test("Backend Integrity: Partial updates do not erase omitted description/placeholder fields", async () => {
  const originalUpdate = db.update;
  let lastPatch: Record<string, unknown> | null = null;

  try {
    db.update = (() => ({
      set: (patch: Record<string, unknown>) => {
        lastPatch = patch;
        return {
          where: () => ({
            returning: async () => [{ id: FORM_ID, updatedAt: new Date("2026-11-25T10:00:00.000Z") }],
          }),
        };
      },
    })) as any;

    const fs = new FormService();
    await fs.updateForm({
      formId: FORM_ID,
      title: "Updated Title",
      description: undefined,
    });
    assert.ok(lastPatch);
    assert.strictEqual(lastPatch!.title, "Updated Title");
    assert.strictEqual(
      "description" in lastPatch!,
      false,
      "Omitted/undefined description must NOT be set to null",
    );

    const ffs = new FormFieldService();
    lastPatch = null;
    await ffs.updateField({
      fieldId: FIELD_ID,
      label: "Updated Label",
      description: undefined,
      placeholder: undefined,
    });
    assert.ok(lastPatch);
    assert.strictEqual(lastPatch!.label, "Updated Label");
    assert.strictEqual("description" in lastPatch!, false);
    assert.strictEqual("placeholder" in lastPatch!, false);

    // Explicit null still clears the column intentionally
    lastPatch = null;
    await ffs.updateField({
      fieldId: FIELD_ID,
      description: null,
      placeholder: null,
    });
    assert.ok(lastPatch);
    assert.strictEqual(lastPatch!.description, null);
    assert.strictEqual(lastPatch!.placeholder, null);
  } finally {
    db.update = originalUpdate;
  }
});

test("Backend Integrity: Stale expectedUpdatedAt rejects overwrite with CONFLICT at service and tRPC layers", async () => {
  const originalUpdate = db.update;
  const originalSelect = db.select;
  const originalVerifyToken = userService.verifyAndDecodeUserToken;
  const originalVerifyFormOwner = formService.verifyFormOwnership;
  const originalVerifyFieldOwner = formFieldService.verifyFieldOwnership;

  userService.verifyAndDecodeUserToken = async () => ({ id: OWNER_ID }) as any;
  formService.verifyFormOwnership = async () => true;
  formFieldService.verifyFieldOwnership = async () => true;

  try {
    // Simulate 0 rows matched by conditional WHERE (updated_at mismatch) + row still exists
    db.update = (() => ({
      set: () => ({
        where: () => ({
          returning: async () => [],
        }),
      }),
    })) as any;

    db.select = (() => ({
      from: () => ({
        where: async () => [{ id: FORM_ID }],
      }),
    })) as any;

    const caller = formRouter.createCaller(createContext("owner-token"));

    await assert.rejects(
      () =>
        caller.updateForm({
          formId: FORM_ID,
          title: "Stale Request A",
          expectedUpdatedAt: "2026-11-25T10:00:00.000Z",
        }),
      (err: unknown) => err instanceof TRPCError && err.code === "CONFLICT",
    );

    await assert.rejects(
      () =>
        caller.updateField({
          fieldId: FIELD_ID,
          label: "Stale Field Edit",
          expectedUpdatedAt: "2026-11-25T10:00:00.000Z",
        }),
      (err: unknown) => err instanceof TRPCError && err.code === "CONFLICT",
    );

    // Also verify missing row yields NOT_FOUND rather than CONFLICT
    db.select = (() => ({
      from: () => ({
        where: async () => [],
      }),
    })) as any;

    await assert.rejects(
      () =>
        caller.updateForm({
          formId: FORM_ID,
          title: "Deleted Form",
          expectedUpdatedAt: "2026-11-25T10:00:00.000Z",
        }),
      (err: unknown) => err instanceof TRPCError && err.code === "NOT_FOUND",
    );
  } finally {
    db.update = originalUpdate;
    db.select = originalSelect;
    userService.verifyAndDecodeUserToken = originalVerifyToken;
    formService.verifyFormOwnership = originalVerifyFormOwner;
    formFieldService.verifyFieldOwnership = originalVerifyFieldOwner;
  }
});

test("Backend Integrity: Rejects empty/whitespace form titles and field labels", async () => {
  const originalVerifyToken = userService.verifyAndDecodeUserToken;
  const originalVerifyFormOwner = formService.verifyFormOwnership;
  const originalVerifyFieldOwner = formFieldService.verifyFieldOwnership;

  userService.verifyAndDecodeUserToken = async () => ({ id: OWNER_ID }) as any;
  formService.verifyFormOwnership = async () => true;
  formFieldService.verifyFieldOwnership = async () => true;

  try {
    const caller = formRouter.createCaller(createContext("owner-token"));

    await assert.rejects(
      () => caller.updateForm({ formId: FORM_ID, title: "   " }),
      (err: unknown) => err instanceof TRPCError && err.code === "BAD_REQUEST",
    );

    await assert.rejects(
      () => caller.updateField({ fieldId: FIELD_ID, label: "   " }),
      (err: unknown) => err instanceof TRPCError && err.code === "BAD_REQUEST",
    );
  } finally {
    userService.verifyAndDecodeUserToken = originalVerifyToken;
    formService.verifyFormOwnership = originalVerifyFormOwner;
    formFieldService.verifyFieldOwnership = originalVerifyFieldOwner;
  }
});

test("Compatibility: OpenAPI document generation succeeds with updated form and field schemas", () => {
  const doc = generateOpenApiDocument(serverRouter, {
    title: "Form Engine OpenAPI",
    version: "1.0.0",
    baseUrl: "http://localhost:8000/api",
  });
  assert.ok(doc.paths["/form/updateForm"]);
  assert.ok(doc.paths["/form/updateField"]);
  assert.ok(doc.paths["/form/reorderFields"]);
  assert.ok(FormServiceError);
  assert.ok(FormFieldServiceError);
});

// ---------------------------------------------------------------------------
// Correction 2: Backend Reorder Optimistic Concurrency Tests (A, B, E)
// ---------------------------------------------------------------------------

const FIELD_2_ID = "cccccccc-cccc-4ccc-accc-cccccccccccc";

test("Reorder Integrity A: Normal reorder with matching expectedUpdatedAt succeeds and advances updatedAt", async () => {
  const originalTransaction = db.transaction;
  const originalVerifyToken = userService.verifyAndDecodeUserToken;
  const originalVerifyFormOwner = formService.verifyFormOwnership;

  const T1 = new Date("2026-11-25T10:00:00.000Z");
  const T2 = new Date("2026-11-25T10:01:00.000Z");

  userService.verifyAndDecodeUserToken = async () => ({ id: OWNER_ID }) as any;
  formService.verifyFormOwnership = async () => true;

  const fieldIndexWrites: Array<{ index: string }> = [];

  try {
    db.transaction = (async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        update: () => ({
          set: (patch: Record<string, unknown>) => {
            if ("index" in patch) {
              fieldIndexWrites.push({ index: String(patch.index) });
            }
            return {
              where: () => ({
                returning: async () => [{ id: FORM_ID, updatedAt: T2 }],
              }),
            };
          },
        }),
        select: () => ({
          from: () => ({
            where: async () => [{ id: FIELD_ID }, { id: FIELD_2_ID }],
          }),
        }),
      };
      return fn(tx);
    }) as any;

    const caller = formRouter.createCaller(createContext("owner-token"));
    const res = await caller.reorderFields({
      formId: FORM_ID,
      orderedFieldIds: [FIELD_2_ID, FIELD_ID],
      expectedUpdatedAt: T1.toISOString(),
    });

    assert.strictEqual(res.ok, true);
    assert.strictEqual(new Date(res.updatedAt!).toISOString(), T2.toISOString());
    // Negative parking (-1.00, -2.00) followed by final indices (1.00, 2.00)
    assert.deepStrictEqual(
      fieldIndexWrites.map((w) => w.index),
      ["-1.00", "-2.00", "1.00", "2.00"],
    );
  } finally {
    db.transaction = originalTransaction;
    userService.verifyAndDecodeUserToken = originalVerifyToken;
    formService.verifyFormOwnership = originalVerifyFormOwner;
  }
});

test("Reorder Integrity B: Stale reorder with mismatched expectedUpdatedAt is rejected with CONFLICT", async () => {
  const originalTransaction = db.transaction;
  const originalVerifyToken = userService.verifyAndDecodeUserToken;
  const originalVerifyFormOwner = formService.verifyFormOwnership;

  userService.verifyAndDecodeUserToken = async () => ({ id: OWNER_ID }) as any;
  formService.verifyFormOwnership = async () => true;

  try {
    db.transaction = (async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [],
            }),
          }),
        }),
        select: () => ({
          from: () => ({
            where: async () => [{ id: FORM_ID }],
          }),
        }),
      };
      return fn(tx);
    }) as any;

    const caller = formRouter.createCaller(createContext("owner-token"));
    await assert.rejects(
      () =>
        caller.reorderFields({
          formId: FORM_ID,
          orderedFieldIds: [FIELD_2_ID, FIELD_ID],
          expectedUpdatedAt: "2026-11-25T10:00:00.000Z",
        }),
      (err: unknown) => err instanceof TRPCError && err.code === "CONFLICT",
    );
  } finally {
    db.transaction = originalTransaction;
    userService.verifyAndDecodeUserToken = originalVerifyToken;
    formService.verifyFormOwnership = originalVerifyFormOwner;
  }
});

test("Reorder Integrity E: Invalid, duplicate, or incomplete field ID permutations are rejected with BAD_REQUEST", async () => {
  const originalTransaction = db.transaction;
  const originalVerifyToken = userService.verifyAndDecodeUserToken;
  const originalVerifyFormOwner = formService.verifyFormOwnership;

  userService.verifyAndDecodeUserToken = async () => ({ id: OWNER_ID }) as any;
  formService.verifyFormOwnership = async () => true;

  try {
    db.transaction = (async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [{ id: FORM_ID, updatedAt: new Date("2026-11-25T10:01:00.000Z") }],
            }),
          }),
        }),
        select: () => ({
          from: () => ({
            where: async () => [{ id: FIELD_ID }, { id: FIELD_2_ID }],
          }),
        }),
      };
      return fn(tx);
    }) as any;

    const caller = formRouter.createCaller(createContext("owner-token"));

    // Incomplete list (missing FIELD_2_ID)
    await assert.rejects(
      () =>
        caller.reorderFields({
          formId: FORM_ID,
          orderedFieldIds: [FIELD_ID],
          expectedUpdatedAt: "2026-11-25T10:00:00.000Z",
        }),
      (err: unknown) => err instanceof TRPCError && err.code === "BAD_REQUEST",
    );

    // Duplicate IDs
    await assert.rejects(
      () =>
        caller.reorderFields({
          formId: FORM_ID,
          orderedFieldIds: [FIELD_ID, FIELD_ID],
          expectedUpdatedAt: "2026-11-25T10:00:00.000Z",
        }),
      (err: unknown) => err instanceof TRPCError && err.code === "BAD_REQUEST",
    );
  } finally {
    db.transaction = originalTransaction;
    userService.verifyAndDecodeUserToken = originalVerifyToken;
    formService.verifyFormOwnership = originalVerifyFormOwner;
  }
});
