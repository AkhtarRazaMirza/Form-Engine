import test from "node:test";
import assert from "node:assert";
import { TRPCError } from "@trpc/server";
import { authRouter } from "./route";
import { userService } from "../../services";
import {
  ALLOWED_REGISTRATION_ERROR_MESSAGES,
  GENERIC_REGISTRATION_ERROR_MESSAGE,
  sanitizeSignupErrorMessage,
  mapSignUpError,
} from "../../../../../apps/web/lib/errors";

function createMockContext() {
  const cookies: { name: string; val: string }[] = [];
  return {
    ctx: {
      createCookie: (name: string, val: string) => {
        cookies.push({ name, val });
      },
      getCookie: () => undefined,
      clearCookie: () => {},
    } as any,
    cookies,
  };
}

// ---------------------------------------------------------------------------
// 1. Exact Email Matching & Normalization in Service Errors
// ---------------------------------------------------------------------------

test("Regression Test 1: Matching email in the service error → CONFLICT", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const registrationEmail = "user@example.com";
  const originalMethod = userService.createUserWithEmailAndPassword;
  userService.createUserWithEmailAndPassword = async () => {
    throw new Error(`user with email ${registrationEmail} already exists`);
  };

  try {
    await caller.createUserWithEmailAndPassword({
      fullName: "Matching User",
      email: registrationEmail,
      password: "ValidPassword123!",
    });
    assert.fail("Should have thrown CONFLICT");
  } catch (err: unknown) {
    assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
    assert.strictEqual(err.code, "CONFLICT", "Matching email must yield CONFLICT");
    assert.strictEqual(
      err.message,
      "An account with this email already exists.",
      "Error message must be sanitized"
    );
    assert.ok(!err.message.includes(registrationEmail), "Must not leak user email");
  } finally {
    userService.createUserWithEmailAndPassword = originalMethod;
  }
});

test("Regression Test 2: Different email in the service error → INTERNAL_SERVER_ERROR", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const registrationEmail = "victim@example.com";
  const mismatchedEmail = "completely_different_user@example.com";

  const originalMethod = userService.createUserWithEmailAndPassword;
  userService.createUserWithEmailAndPassword = async () => {
    // Service threw an error for an email completely different from the registration request
    throw new Error(`user with email ${mismatchedEmail} already exists`);
  };

  try {
    await caller.createUserWithEmailAndPassword({
      fullName: "Mismatched User",
      email: registrationEmail,
      password: "ValidPassword123!",
    });
    assert.fail("Should have thrown INTERNAL_SERVER_ERROR for mismatched email");
  } catch (err: unknown) {
    assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
    assert.strictEqual(
      err.code,
      "INTERNAL_SERVER_ERROR",
      "Mismatched email address in error must NOT be classified as CONFLICT"
    );
    assert.strictEqual(
      err.message,
      "An unexpected error occurred during registration. Please try again.",
      "Mismatched email error must be sanitized"
    );
    assert.ok(!err.message.includes(mismatchedEmail), "Must not leak mismatched email");
    assert.ok(!err.message.includes(registrationEmail), "Must not leak registration email");
  } finally {
    userService.createUserWithEmailAndPassword = originalMethod;
  }
});

test("Regression Test 3: Different email casing where normalization is expected → correct behavior", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const registrationEmail = "User.Name@Example.COM";
  const serviceErrorEmail = "user.name@example.com";

  const originalMethod = userService.createUserWithEmailAndPassword;
  userService.createUserWithEmailAndPassword = async () => {
    // Service normalized email or returned canonical lowercase
    throw new Error(`user with email ${serviceErrorEmail} already exists`);
  };

  try {
    await caller.createUserWithEmailAndPassword({
      fullName: "Casing User",
      email: registrationEmail,
      password: "ValidPassword123!",
    });
    assert.fail("Should have thrown CONFLICT after case normalization");
  } catch (err: unknown) {
    assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
    assert.strictEqual(err.code, "CONFLICT", "Normalized case matching must yield CONFLICT");
    assert.strictEqual(
      err.message,
      "An account with this email already exists.",
      "Error message must be sanitized"
    );
  } finally {
    userService.createUserWithEmailAndPassword = originalMethod;
  }
});

// ---------------------------------------------------------------------------
// 2. Strict PostgreSQL Constraint Verification
// ---------------------------------------------------------------------------

test("Regression Test 4: Exact users_email_unique constraint → CONFLICT", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const originalMethod = userService.createUserWithEmailAndPassword;
  userService.createUserWithEmailAndPassword = async () => {
    const pgError = new Error('duplicate key value violates unique constraint "users_email_unique"');
    (pgError as any).code = "23505";
    (pgError as any).constraint = "users_email_unique";
    (pgError as any).detail = "Key (email)=(existing@example.com) already exists.";
    throw pgError;
  };

  try {
    await caller.createUserWithEmailAndPassword({
      fullName: "Unique Constraint User",
      email: "existing@example.com",
      password: "ValidPassword123!",
    });
    assert.fail("Should have thrown CONFLICT");
  } catch (err: unknown) {
    assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
    assert.strictEqual(err.code, "CONFLICT", "Exact users_email_unique constraint must throw CONFLICT");
    assert.strictEqual(
      err.message,
      "An account with this email already exists.",
      "Error message must be sanitized"
    );
    assert.ok(!err.message.includes("users_email_unique"), "Must not leak constraint name");
    assert.ok(!err.message.includes("23505"), "Must not leak error code");
  } finally {
    userService.createUserWithEmailAndPassword = originalMethod;
  }
});

test("Regression Test 5: Unrelated unique constraint with code 23505 → INTERNAL_SERVER_ERROR", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const unrelatedConstraints = [
    "form_fields_form_id_index_unique",
    "forms_title_unique",
    "users_phone_number_unique",
    "unrelated_unique_constraint",
  ];

  for (const constraint of unrelatedConstraints) {
    const originalMethod = userService.createUserWithEmailAndPassword;
    userService.createUserWithEmailAndPassword = async () => {
      const pgError = new Error(`duplicate key value violates unique constraint "${constraint}"`);
      (pgError as any).code = "23505";
      (pgError as any).constraint = constraint;
      throw pgError;
    };

    try {
      await caller.createUserWithEmailAndPassword({
        fullName: "Unrelated Constraint User",
        email: "unrelated@example.com",
        password: "ValidPassword123!",
      });
      assert.fail(`Should have thrown INTERNAL_SERVER_ERROR for constraint: ${constraint}`);
    } catch (err: unknown) {
      assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
      assert.strictEqual(
        (err as TRPCError).code,
        "INTERNAL_SERVER_ERROR",
        `Unrelated constraint '${constraint}' with code 23505 must NOT be classified as CONFLICT`
      );
      assert.strictEqual(
        (err as TRPCError).message,
        "An unexpected error occurred during registration. Please try again.",
        "Error message must be sanitized"
      );
      assert.ok(!(err as TRPCError).message.includes(constraint), "Must not leak constraint name");
    } finally {
      userService.createUserWithEmailAndPassword = originalMethod;
    }
  }
});

test("Regression Test 6: Arbitrary detail containing Key (email)= without approved constraint → INTERNAL_SERVER_ERROR", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const originalMethod = userService.createUserWithEmailAndPassword;
  userService.createUserWithEmailAndPassword = async () => {
    // Has code 23505 and detail with Key (email)=, but lacks the approved users_email_unique constraint name
    const pgError = new Error('duplicate key value violates unique constraint');
    (pgError as any).code = "23505";
    (pgError as any).constraint = "audit_log_email_idx"; // Unapproved constraint
    (pgError as any).detail = "Key (email)=(existing@example.com) already exists in audit_log.";
    throw pgError;
  };

  try {
    await caller.createUserWithEmailAndPassword({
      fullName: "Detail Without Constraint User",
      email: "existing@example.com",
      password: "ValidPassword123!",
    });
    assert.fail("Should have thrown INTERNAL_SERVER_ERROR");
  } catch (err: unknown) {
    assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
    assert.strictEqual(
      err.code,
      "INTERNAL_SERVER_ERROR",
      "Arbitrary detail containing Key (email)= without approved constraint must throw INTERNAL_SERVER_ERROR"
    );
    assert.strictEqual(
      err.message,
      "An unexpected error occurred during registration. Please try again.",
      "Must be sanitized to generic message"
    );
    assert.ok(!err.message.includes("audit_log"), "Must not leak internal table or index details");
    assert.ok(!err.message.includes("Key (email)"), "Must not leak detail string");
  } finally {
    userService.createUserWithEmailAndPassword = originalMethod;
  }
});

// ---------------------------------------------------------------------------
// 3. Unexpected TRPCError Sanitization
// ---------------------------------------------------------------------------

test("Regression Test 7: Unexpected TRPCError with a SQL query in its message becomes sanitized INTERNAL_SERVER_ERROR", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const originalMethod = userService.createUserWithEmailAndPassword;
  userService.createUserWithEmailAndPassword = async () => {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: 'Failed query: select "id", "full_name", "email" from "users" where "users"."email" = $1',
    });
  };

  try {
    await caller.createUserWithEmailAndPassword({
      fullName: "SQL TRPCError User",
      email: "sql_trpc_error@example.com",
      password: "ValidPassword123!",
    });
    assert.fail("Should have thrown sanitized INTERNAL_SERVER_ERROR");
  } catch (err: unknown) {
    assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
    assert.strictEqual(err.code, "INTERNAL_SERVER_ERROR", "Error code must be INTERNAL_SERVER_ERROR");
    assert.strictEqual(
      err.message,
      "An unexpected error occurred during registration. Please try again.",
      "Must be sanitized to generic message"
    );
    assert.ok(!err.message.includes("Failed query:"), "Must not leak 'Failed query:'");
    assert.ok(!err.message.includes("select "), "Must not leak 'select'");
    assert.ok(!err.message.includes("from \"users\""), "Must not leak 'from users'");
    assert.ok(!err.message.includes("$1"), "Must not leak parameter marker");
  } finally {
    userService.createUserWithEmailAndPassword = originalMethod;
  }
});

test("Regression Test 8: Unexpected TRPCError with a database connection hostname becomes sanitized INTERNAL_SERVER_ERROR", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const originalMethod = userService.createUserWithEmailAndPassword;
  userService.createUserWithEmailAndPassword = async () => {
    throw new TRPCError({
      code: "BAD_GATEWAY",
      message: "connect ECONNREFUSED ep-orange-night-bd84jnh4-pooler.c-8.us-east-2.aws.neon.tech:5432",
    });
  };

  try {
    await caller.createUserWithEmailAndPassword({
      fullName: "Host Leak User",
      email: "host_leak@example.com",
      password: "ValidPassword123!",
    });
    assert.fail("Should have thrown sanitized INTERNAL_SERVER_ERROR");
  } catch (err: unknown) {
    assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
    assert.strictEqual(err.code, "INTERNAL_SERVER_ERROR", "Unexpected TRPCError code must be sanitized to INTERNAL_SERVER_ERROR");
    assert.strictEqual(
      err.message,
      "An unexpected error occurred during registration. Please try again.",
      "Must be sanitized to generic message"
    );
    assert.ok(!err.message.includes("neon.tech"), "Must not leak database hostname");
    assert.ok(!err.message.includes("ECONNREFUSED"), "Must not leak connection syscall error");
    assert.ok(!err.message.includes("5432"), "Must not leak database port");
  } finally {
    userService.createUserWithEmailAndPassword = originalMethod;
  }
});

// ---------------------------------------------------------------------------
// 4. Rejecting False Duplicate Conflicts
// ---------------------------------------------------------------------------

test("Regression Test 9: Arbitrary error containing 'already exists' does not automatically become a duplicate-email conflict", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const nonAccountErrors = [
    new Error('table "users" already exists in schema "public"'),
    new Error('relation "forms" already exists'),
    new Error('role "admin" already exists'),
    new Error('type "field_type_enum" already exists'),
    new Error('directory /tmp/uploads already exists'),
    new Error('file already exists: /var/data/export.csv'),
  ];

  for (const nonAccountError of nonAccountErrors) {
    const originalMethod = userService.createUserWithEmailAndPassword;
    userService.createUserWithEmailAndPassword = async () => {
      throw nonAccountError;
    };

    try {
      await caller.createUserWithEmailAndPassword({
        fullName: "False Conflict User",
        email: "false_conflict@example.com",
        password: "ValidPassword123!",
      });
      assert.fail(`Should have thrown error for: ${nonAccountError.message}`);
    } catch (err: unknown) {
      assert.ok(err instanceof TRPCError, "Error must be instance of TRPCError");
      assert.notStrictEqual(
        (err as TRPCError).code,
        "CONFLICT",
        `Arbitrary error '${nonAccountError.message}' MUST NOT be classified as CONFLICT`
      );
      assert.strictEqual(
        (err as TRPCError).code,
        "INTERNAL_SERVER_ERROR",
        `Arbitrary error '${nonAccountError.message}' must be mapped to INTERNAL_SERVER_ERROR`
      );
      assert.strictEqual(
        (err as TRPCError).message,
        "An unexpected error occurred during registration. Please try again.",
        "Error message must be sanitized"
      );
      assert.ok(
        !(err as TRPCError).message.includes(nonAccountError.message),
        "Must not leak internal error message"
      );
    } finally {
      userService.createUserWithEmailAndPassword = originalMethod;
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Frontend Error Allowlist Enforcement
// ---------------------------------------------------------------------------

test("Regression Test 10: Frontend allowlist preserves approved safe messages", () => {
  const approvedMessages = [
    "An account with this email already exists.",
    "Passwords do not match.",
    "Must be at least 8 characters long.",
    "An unexpected error occurred during registration. Please try again.",
  ];

  for (const approvedMsg of approvedMessages) {
    // Test string input
    assert.strictEqual(
      sanitizeSignupErrorMessage(approvedMsg),
      approvedMsg,
      `Allowlist must preserve approved string: ${approvedMsg}`
    );

    // Test Error object input
    assert.strictEqual(
      sanitizeSignupErrorMessage(new Error(approvedMsg)),
      approvedMsg,
      `Allowlist must preserve approved Error object: ${approvedMsg}`
    );
  }

  assert.strictEqual(ALLOWED_REGISTRATION_ERROR_MESSAGES.size, 4);
});

test("Regression Test 11: Frontend rejects unknown messages, SQL errors, connection errors and differently capitalized SQL messages", () => {
  const rejectedErrors: unknown[] = [
    // Standard SQL queries
    new Error('Failed query: select "id", "full_name" from "users" where "users"."email" = $1'),
    new Error('select * from users'),
    new Error('insert into users (id) values (1)'),
    // Differently capitalized SQL queries
    new Error('FAILED QUERY: SELECT "ID", "FULL_NAME" FROM "USERS"'),
    new Error('sElEcT * fRoM uSeRs wHeRe EmAiL = $1'),
    new Error('SeLeCt id FrOm users'),
    // Database connection and host errors
    new Error("connect ECONNREFUSED ep-orange-night-bd84jnh4-pooler.c-8.us-east-2.aws.neon.tech:5432"),
    new Error("getaddrinfo ENOTFOUND ep-orange-night.neon.tech"),
    new Error("timeout expired contacting PostgreSQL server"),
    // Internal ORM / driver errors
    new Error('error: relation "users" does not exist at character 42'),
    new Error("DrizzleQueryError: database error"),
    new Error("syntax error at or near 'WHERE'"),
    // Unknown or arbitrary application errors
    new Error("table 'users' already exists"),
    new Error("Unexpected token < in JSON at position 0"),
    new Error("Internal Server Error (500)"),
    new Error("Cannot read property 'password' of null"),
    "Raw unhandled string exception from server",
    "",
    null,
    undefined,
    {},
    { message: "SQL syntax error" },
  ];

  for (const rejected of rejectedErrors) {
    const result = sanitizeSignupErrorMessage(rejected);
    assert.strictEqual(
      result,
      GENERIC_REGISTRATION_ERROR_MESSAGE,
      `Frontend must sanitize rejected error to generic fallback: ${String(rejected)}`
    );
  }
});

test("Regression Test 12: mapSignUpError helper enforces allowlist and never leaks unknown errors or broad exists matches", () => {
  // Duplicate email maps to friendly message with field attribution
  const duplicateResult = mapSignUpError(new Error("An account with this email already exists."));
  assert.strictEqual(duplicateResult.message, "An account with this email already exists.");
  assert.strictEqual(duplicateResult.field, "email");

  // Network error maps to friendly network message
  const networkResult = mapSignUpError(new Error("Failed to fetch"));
  assert.strictEqual(networkResult.message, "Cannot reach the server. Check your connection and try again.");

  // Raw SQL error does NOT leak and falls back to generic message
  const sqlResult = mapSignUpError(new Error('Failed query: select * from "users"'));
  assert.strictEqual(sqlResult.message, GENERIC_REGISTRATION_ERROR_MESSAGE);
  assert.strictEqual(sqlResult.field, undefined);

  // Broad "already exists" (e.g. table already exists) does NOT attribute email and falls back to generic
  const tableResult = mapSignUpError(new Error('table "users" already exists'));
  assert.strictEqual(tableResult.message, GENERIC_REGISTRATION_ERROR_MESSAGE);
  assert.strictEqual(tableResult.field, undefined);
});

// ---------------------------------------------------------------------------
// 6. Registration Input Validation & Success
// ---------------------------------------------------------------------------

test("Registration Validation: Rejects invalid email format with BAD_REQUEST", async () => {
  const { ctx } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  try {
    await caller.createUserWithEmailAndPassword({
      fullName: "Invalid Email User",
      email: "not-an-email",
      password: "ValidPassword123!",
    });
    assert.fail("Should have rejected invalid email format");
  } catch (err: unknown) {
    assert.ok(err instanceof TRPCError);
    assert.strictEqual(err.code, "BAD_REQUEST");
  }
});

test("Registration Success: Happy path sets authentication cookie and returns id", async () => {
  const { ctx, cookies } = createMockContext();
  const caller = authRouter.createCaller(ctx);

  const originalMethod = userService.createUserWithEmailAndPassword;
  userService.createUserWithEmailAndPassword = async () => {
    return {
      id: "mock-user-uuid-12345",
      token: "mock-jwt-auth-token-67890",
    };
  };

  try {
    const result = await caller.createUserWithEmailAndPassword({
      fullName: "Success User",
      email: "success_user@example.com",
      password: "StrongPassword123!",
    });

    assert.strictEqual(result.id, "mock-user-uuid-12345");
    assert.strictEqual(cookies.length, 1);
    assert.strictEqual(cookies[0].name, "authentication-token");
    assert.strictEqual(cookies[0].val, "mock-jwt-auth-token-67890");
  } finally {
    userService.createUserWithEmailAndPassword = originalMethod;
  }
});
