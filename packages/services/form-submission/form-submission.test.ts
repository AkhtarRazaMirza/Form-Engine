import test from "node:test";
import assert from "node:assert";
import {
  validateTextAnswer,
  validateNumberAnswer,
  validateEmailAnswer,
  validateYesNoAnswer,
  validatePasswordAnswer,
  validateAnswerForField,
  validateSubmissionAnswers,
  type FormFieldDefinition,
  type SubmittedAnswer,
} from "./validation";
import {
  SUBMISSION_LIMITS,
  SubmissionValidationError,
  submitFormInput,
} from "./model";
import FormSubmissionService from "./index";
import FormFieldService from "../form-field";
import { generateSubmissionsCsv } from "./csv";
import { isAnswerSafe, isAnswerSafeToExport as webIsAnswerSafeToExport } from "../../../apps/web/lib/csv";
import { db } from "@repo/database";
import { logger } from "@repo/logger";

// ---------------------------------------------------------------------------
// Mock Fixtures
// ---------------------------------------------------------------------------

const FORM_ID = "11111111-1111-4111-a111-111111111111";
const OTHER_FORM_ID = "22222222-2222-4222-a222-222222222222";

const FIELD_TEXT: FormFieldDefinition = {
  id: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  label: "Full Name",
  type: "TEXT",
  isRequired: true,
};

const FIELD_NUMBER: FormFieldDefinition = {
  id: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
  label: "Age",
  type: "NUMBER",
  isRequired: true,
};

const FIELD_EMAIL: FormFieldDefinition = {
  id: "cccccccc-cccc-4ccc-accc-cccccccccccc",
  label: "Email Address",
  type: "EMAIL",
  isRequired: true,
};

const FIELD_YES_NO: FormFieldDefinition = {
  id: "dddddddd-dddd-4ddd-addd-dddddddddddd",
  label: "Subscribe to Newsletter",
  type: "YES_NO",
  isRequired: true,
};

const FIELD_PASSWORD: FormFieldDefinition = {
  id: "eeeeeeee-eeee-4eee-aeee-eeeeeeeeeeee",
  label: "Secret Key",
  type: "PASSWORD",
  isRequired: true,
};

const FIELD_OPTIONAL_TEXT: FormFieldDefinition = {
  id: "ffffffff-ffff-4fff-afff-ffffffffffff",
  label: "Optional Bio",
  type: "TEXT",
  isRequired: false,
};

const ALL_MOCK_FIELDS: FormFieldDefinition[] = [
  FIELD_TEXT,
  FIELD_NUMBER,
  FIELD_EMAIL,
  FIELD_YES_NO,
  FIELD_PASSWORD,
  FIELD_OPTIONAL_TEXT,
];

// ---------------------------------------------------------------------------
// 1. Field Type Validation Unit Tests
// ---------------------------------------------------------------------------

test("Field Validation: TEXT - valid values", () => {
  assert.strictEqual(validateTextAnswer(FIELD_TEXT, "John Doe"), "John Doe");
  assert.strictEqual(validateTextAnswer(FIELD_TEXT, "0"), "0", "'0' is a legitimate text answer");
  assert.strictEqual(validateTextAnswer(FIELD_TEXT, "false"), "false", "'false' is a legitimate text answer");
});

test("Field Validation: TEXT - empty required string rejected", () => {
  assert.throws(
    () => validateTextAnswer(FIELD_TEXT, ""),
    (err: SubmissionValidationError) => err.code === "EMPTY_REQUIRED_FIELD" && err.message.includes("cannot be empty")
  );
  assert.throws(
    () => validateTextAnswer(FIELD_TEXT, "   \t\n  "),
    (err: SubmissionValidationError) => err.code === "EMPTY_REQUIRED_FIELD"
  );
});

test("Field Validation: TEXT - optional empty string accepted as null", () => {
  assert.strictEqual(validateTextAnswer(FIELD_OPTIONAL_TEXT, ""), null);
  assert.strictEqual(validateTextAnswer(FIELD_OPTIONAL_TEXT, "   "), null);
});

test("Field Validation: TEXT - maximum length exceeded", () => {
  const tooLong = "a".repeat(SUBMISSION_LIMITS.MAX_ANSWER_LENGTH + 1);
  assert.throws(
    () => validateTextAnswer(FIELD_TEXT, tooLong),
    (err: SubmissionValidationError) => err.code === "VALUE_TOO_LONG"
  );
});

test("Field Validation: NUMBER - valid integers, decimals, negatives, signed positives and zero", () => {
  assert.strictEqual(validateNumberAnswer(FIELD_NUMBER, "42"), "42");
  assert.strictEqual(validateNumberAnswer(FIELD_NUMBER, "0"), "0", "Zero must be recognized as valid finite number");
  assert.strictEqual(validateNumberAnswer(FIELD_NUMBER, "-15"), "-15");
  assert.strictEqual(validateNumberAnswer(FIELD_NUMBER, "+123"), "+123", "Signed positive number must be accepted");
  assert.strictEqual(validateNumberAnswer(FIELD_NUMBER, "+0"), "+0");
  assert.strictEqual(validateNumberAnswer(FIELD_NUMBER, "3.14159"), "3.14159");
  assert.strictEqual(validateNumberAnswer(FIELD_NUMBER, "  100  "), "100", "Whitespace around number trimmed safely");
});

test("Field Validation: NUMBER - invalid numbers rejected", () => {
  const invalidCases = ["abc", "NaN", "Infinity", "-Infinity", "1.2.3", "42foo", "--5", "++1"];
  for (const c of invalidCases) {
    assert.throws(
      () => validateNumberAnswer(FIELD_NUMBER, c),
      (err: SubmissionValidationError) => err.code === "INVALID_NUMBER",
      `Expected "${c}" to be rejected as invalid number`
    );
  }
});

test("Field Validation: NUMBER - empty required field rejected", () => {
  assert.throws(
    () => validateNumberAnswer(FIELD_NUMBER, ""),
    (err: SubmissionValidationError) => err.code === "EMPTY_REQUIRED_FIELD"
  );
  assert.throws(
    () => validateNumberAnswer(FIELD_NUMBER, "   "),
    (err: SubmissionValidationError) => err.code === "EMPTY_REQUIRED_FIELD"
  );
});

test("Field Validation: EMAIL - valid emails accepted", () => {
  assert.strictEqual(validateEmailAnswer(FIELD_EMAIL, "user@example.com"), "user@example.com");
  assert.strictEqual(validateEmailAnswer(FIELD_EMAIL, "user.name+tag@sub.domain.co.uk"), "user.name+tag@sub.domain.co.uk");
  assert.strictEqual(validateEmailAnswer(FIELD_EMAIL, "  trimmed@example.com  "), "trimmed@example.com");
});

test("Field Validation: EMAIL - invalid email formats rejected", () => {
  const invalidEmails = [
    "plainaddress",
    "@missinglocal.com",
    "missingat.com",
    "user@.com",
    "user@domain..com",
    "user @example.com",
    "user@exam ple.com",
    "user@domain",
  ];
  for (const email of invalidEmails) {
    assert.throws(
      () => validateEmailAnswer(FIELD_EMAIL, email),
      (err: SubmissionValidationError) => err.code === "INVALID_EMAIL",
      `Expected invalid email "${email}" to be rejected`
    );
  }
});

test("Field Validation: EMAIL - length exceeding RFC 5321 (254 chars) rejected", () => {
  const longEmail = "a".repeat(245) + "@example.com"; // 257 chars
  assert.throws(
    () => validateEmailAnswer(FIELD_EMAIL, longEmail),
    (err: SubmissionValidationError) => err.code === "VALUE_TOO_LONG"
  );
});

test("Field Validation: YES_NO - accepts yes/no and true/false", () => {
  assert.strictEqual(validateYesNoAnswer(FIELD_YES_NO, "yes"), "yes");
  assert.strictEqual(validateYesNoAnswer(FIELD_YES_NO, "no"), "no", "'no' is legitimate non-empty answer");
  assert.strictEqual(validateYesNoAnswer(FIELD_YES_NO, "true"), "yes", "'true' normalized to 'yes'");
  assert.strictEqual(validateYesNoAnswer(FIELD_YES_NO, "false"), "no", "'false' normalized to 'no'");
  assert.strictEqual(validateYesNoAnswer(FIELD_YES_NO, "  YES  "), "yes");
  assert.strictEqual(validateYesNoAnswer(FIELD_YES_NO, "NO"), "no");
});

test("Field Validation: YES_NO - invalid options rejected", () => {
  const invalidChoices = ["maybe", "1", "0", "other", "null", "undefined", "yesplease", "nope"];
  for (const choice of invalidChoices) {
    assert.throws(
      () => validateYesNoAnswer(FIELD_YES_NO, choice),
      (err: SubmissionValidationError) => err.code === "INVALID_SELECTION",
      `Expected invalid YES_NO option "${choice}" to be rejected`
    );
  }
});

test("Field Validation: PASSWORD - valid password strings preserved", () => {
  const pw = "CorrectHorseBatteryStaple! 123";
  assert.strictEqual(validatePasswordAnswer(FIELD_PASSWORD, pw), pw);
});

test("Field Validation: PASSWORD - empty required password rejected", () => {
  assert.throws(
    () => validatePasswordAnswer(FIELD_PASSWORD, ""),
    (err: SubmissionValidationError) => err.code === "EMPTY_REQUIRED_FIELD"
  );
  assert.throws(
    () => validatePasswordAnswer(FIELD_PASSWORD, "    "),
    (err: SubmissionValidationError) => err.code === "EMPTY_REQUIRED_FIELD"
  );
});

test("Field Validation: PASSWORD - password does not leak in error message", () => {
  const secretString = "TopSecretPasswordThatMustNotLeakInErrors";
  const tooLongSecret = secretString.repeat(50); // > 1,000 chars

  try {
    validatePasswordAnswer(FIELD_PASSWORD, tooLongSecret);
    assert.fail("Should have thrown length error");
  } catch (err: any) {
    assert.strictEqual(err.code, "VALUE_TOO_LONG");
    assert.ok(
      !err.message.includes(secretString),
      "Secret answer must never be echoed in error message"
    );
  }
});

test("Field Validation: Unsupported field type rejected", () => {
  const unsupportedField: FormFieldDefinition = {
    id: "99999999-9999-4999-a999-999999999999",
    label: "Unsupported Select",
    type: "SELECT",
    isRequired: true,
  };

  assert.throws(
    () => validateAnswerForField(unsupportedField, "opt-1"),
    (err: SubmissionValidationError) =>
      err.code === "UNSUPPORTED_FIELD_TYPE" && err.message.includes("Unsupported field type 'SELECT'")
  );
});

// ---------------------------------------------------------------------------
// 2. Full Submission Validation (validateSubmissionAnswers)
// ---------------------------------------------------------------------------

test("Submission Validation: Valid submission snapshots field types", () => {
  const answers: SubmittedAnswer[] = [
    { formFieldId: FIELD_TEXT.id, value: "Jane Doe" },
    { formFieldId: FIELD_NUMBER.id, value: "+28" },
    { formFieldId: FIELD_EMAIL.id, value: "jane@example.com" },
    { formFieldId: FIELD_YES_NO.id, value: "yes" },
    { formFieldId: FIELD_PASSWORD.id, value: "MySecurePassword123!" },
    { formFieldId: FIELD_OPTIONAL_TEXT.id, value: "Software engineer" },
  ];

  const validated = validateSubmissionAnswers(ALL_MOCK_FIELDS, answers);
  assert.strictEqual(validated.length, 6);
  assert.strictEqual(validated[0]?.value, "Jane Doe");
  assert.strictEqual(validated[0]?.type, "TEXT", "Snapshot type must be attached");
  assert.strictEqual(validated[1]?.value, "+28");
  assert.strictEqual(validated[1]?.type, "NUMBER");
  assert.strictEqual(validated[2]?.value, "jane@example.com");
  assert.strictEqual(validated[3]?.value, "yes");
  assert.strictEqual(validated[4]?.value, "MySecurePassword123!");
  assert.strictEqual(validated[4]?.type, "PASSWORD");
  assert.strictEqual(validated[5]?.value, "Software engineer");
});

test("Submission Validation: Missing required field rejected", () => {
  const answers: SubmittedAnswer[] = [
    { formFieldId: FIELD_TEXT.id, value: "Jane Doe" },
    { formFieldId: FIELD_NUMBER.id, value: "28" },
    { formFieldId: FIELD_YES_NO.id, value: "yes" },
    { formFieldId: FIELD_PASSWORD.id, value: "MySecurePassword123!" },
  ];

  assert.throws(
    () => validateSubmissionAnswers(ALL_MOCK_FIELDS, answers),
    (err: SubmissionValidationError) =>
      err.code === "MISSING_REQUIRED_FIELD" && err.message.includes("Email Address")
  );
});

test("Submission Validation: Empty required field rejected", () => {
  const answers: SubmittedAnswer[] = [
    { formFieldId: FIELD_TEXT.id, value: "" },
    { formFieldId: FIELD_NUMBER.id, value: "28" },
    { formFieldId: FIELD_EMAIL.id, value: "jane@example.com" },
    { formFieldId: FIELD_YES_NO.id, value: "yes" },
    { formFieldId: FIELD_PASSWORD.id, value: "MySecurePassword123!" },
  ];

  assert.throws(
    () => validateSubmissionAnswers(ALL_MOCK_FIELDS, answers),
    (err: SubmissionValidationError) =>
      err.code === "EMPTY_REQUIRED_FIELD" && err.message.includes("Full Name")
  );
});

test("Submission Validation: Optional empty answers accepted and safely omitted", () => {
  const answers: SubmittedAnswer[] = [
    { formFieldId: FIELD_TEXT.id, value: "Jane Doe" },
    { formFieldId: FIELD_NUMBER.id, value: "28" },
    { formFieldId: FIELD_EMAIL.id, value: "jane@example.com" },
    { formFieldId: FIELD_YES_NO.id, value: "yes" },
    { formFieldId: FIELD_PASSWORD.id, value: "MySecurePassword123!" },
    { formFieldId: FIELD_OPTIONAL_TEXT.id, value: "   " },
  ];

  const validated = validateSubmissionAnswers(ALL_MOCK_FIELDS, answers);
  assert.strictEqual(validated.length, 5);
  assert.ok(!validated.some((a) => a.formFieldId === FIELD_OPTIONAL_TEXT.id));
});

test("Submission Validation: Optional field omitted entirely is valid", () => {
  const answers: SubmittedAnswer[] = [
    { formFieldId: FIELD_TEXT.id, value: "Jane Doe" },
    { formFieldId: FIELD_NUMBER.id, value: "28" },
    { formFieldId: FIELD_EMAIL.id, value: "jane@example.com" },
    { formFieldId: FIELD_YES_NO.id, value: "yes" },
    { formFieldId: FIELD_PASSWORD.id, value: "MySecurePassword123!" },
  ];

  const validated = validateSubmissionAnswers(ALL_MOCK_FIELDS, answers);
  assert.strictEqual(validated.length, 5);
});

test("Submission Validation: Legitimate falsy values (0 and false) succeed", () => {
  const answers: SubmittedAnswer[] = [
    { formFieldId: FIELD_TEXT.id, value: "0" },
    { formFieldId: FIELD_NUMBER.id, value: "0" },
    { formFieldId: FIELD_EMAIL.id, value: "zero@example.com" },
    { formFieldId: FIELD_YES_NO.id, value: "false" },
    { formFieldId: FIELD_PASSWORD.id, value: "password123" },
  ];

  const validated = validateSubmissionAnswers(ALL_MOCK_FIELDS, answers);
  assert.strictEqual(validated.length, 5);
  assert.strictEqual(validated[0]?.value, "0");
  assert.strictEqual(validated[1]?.value, "0");
  assert.strictEqual(validated[3]?.value, "no");
});

test("Submission Validation: Unknown field ID rejected", () => {
  const unknownId = "99999999-9999-4999-a999-999999999999";
  const answers: SubmittedAnswer[] = [
    { formFieldId: FIELD_TEXT.id, value: "Jane Doe" },
    { formFieldId: FIELD_NUMBER.id, value: "28" },
    { formFieldId: FIELD_EMAIL.id, value: "jane@example.com" },
    { formFieldId: FIELD_YES_NO.id, value: "yes" },
    { formFieldId: FIELD_PASSWORD.id, value: "MySecurePassword123!" },
    { formFieldId: unknownId, value: "Malicious Injection" },
  ];

  assert.throws(
    () => validateSubmissionAnswers(ALL_MOCK_FIELDS, answers),
    (err: SubmissionValidationError) =>
      err.code === "UNKNOWN_FIELD" && err.message.includes(unknownId)
  );
});

test("Submission Validation: Duplicate answers for same field rejected", () => {
  const answers: SubmittedAnswer[] = [
    { formFieldId: FIELD_TEXT.id, value: "Jane Doe" },
    { formFieldId: FIELD_TEXT.id, value: "Second Answer For Name" },
    { formFieldId: FIELD_NUMBER.id, value: "28" },
    { formFieldId: FIELD_EMAIL.id, value: "jane@example.com" },
    { formFieldId: FIELD_YES_NO.id, value: "yes" },
    { formFieldId: FIELD_PASSWORD.id, value: "MySecurePassword123!" },
  ];

  assert.throws(
    () => validateSubmissionAnswers(ALL_MOCK_FIELDS, answers),
    (err: SubmissionValidationError) =>
      err.code === "DUPLICATE_FIELD" && err.message.includes("Full Name")
  );
});

// ---------------------------------------------------------------------------
// 3. UTF-8 Payload Byte Accounting and Boundary Tests
// ---------------------------------------------------------------------------

test("Payload Safety: Excessive answer count (> 200) rejected", () => {
  const answers: SubmittedAnswer[] = Array.from({ length: 201 }, (_, i) => ({
    formFieldId: FIELD_TEXT.id,
    value: `Answer ${i}`,
  }));

  assert.throws(
    () => validateSubmissionAnswers(ALL_MOCK_FIELDS, answers),
    (err: SubmissionValidationError) => err.code === "TOO_MANY_ANSWERS"
  );
});

test("Payload Safety: UTF-8 multibyte accounting detects oversized payload", () => {
  // A string with 4-byte Unicode characters (e.g., emojis)
  // 140,000 emojis = 140,000 * 4 bytes = 560,000 bytes (> 512 KB = 524,288 bytes)
  // But in JavaScript, 140,000 surrogate pairs has .length = 280,000 (< 524,288).
  // Buffer.byteLength correctly calculates 560,000 bytes!
  const emojiStr = "🔒".repeat(140_000);
  const utf8Bytes = Buffer.byteLength(emojiStr, "utf8");
  assert.ok(utf8Bytes > SUBMISSION_LIMITS.MAX_PAYLOAD_BYTES, "UTF-8 bytes must exceed 512KB");
  assert.ok(emojiStr.length < SUBMISSION_LIMITS.MAX_PAYLOAD_BYTES, "JS length would fail to detect this without Buffer.byteLength");

  assert.throws(
    () => validateSubmissionAnswers(ALL_MOCK_FIELDS, [{ formFieldId: FIELD_TEXT.id, value: "test" }], utf8Bytes),
    (err: SubmissionValidationError) => err.code === "PAYLOAD_TOO_LARGE"
  );
});

test("Payload Safety: Boundary test around 512KB (524,288 bytes)", () => {
  const maxBytes = 512 * 1024;
  const exactly512KB = maxBytes;
  const answers: SubmittedAnswer[] = [{ formFieldId: FIELD_TEXT.id, value: "Jane" }];

  // Exactly 512KB is allowed
  assert.doesNotThrow(() => {
    validateSubmissionAnswers([FIELD_TEXT], answers, exactly512KB);
  });

  // 512KB + 1 byte is rejected
  assert.throws(
    () => validateSubmissionAnswers([FIELD_TEXT], answers, maxBytes + 1),
    (err: SubmissionValidationError) => err.code === "PAYLOAD_TOO_LARGE"
  );
});

test("Payload Safety: Zod schema rejects malformed nested input", async () => {
  await assert.rejects(
    async () => {
      await submitFormInput.parseAsync({
        formId: FORM_ID,
        values: [{ formFieldId: "not-a-uuid", value: "hello" }],
      });
    },
    /invalid/i
  );

  await assert.rejects(
    async () => {
      await submitFormInput.parseAsync({
        formId: FORM_ID,
        values: [{ formFieldId: FIELD_TEXT.id, value: { nested: "object" } as any }],
      });
    },
    /invalid/i
  );

  await assert.rejects(
    async () => {
      await submitFormInput.parseAsync({
        formId: FORM_ID,
        values: [],
      });
    },
    /At least one field value is required/i
  );
});

// ---------------------------------------------------------------------------
// 4. FormSubmissionService Integration & Password Privacy Across Changes
// ---------------------------------------------------------------------------

test("FormSubmissionService: Rejects submission if form does not exist", async () => {
  const mockFormService = {
    getFormById: async () => null,
  } as any;

  const service = new FormSubmissionService(mockFormService);

  await assert.rejects(
    async () => {
      await service.submitForm({
        formId: FORM_ID,
        values: [{ formFieldId: FIELD_TEXT.id, value: "Alice" }],
      });
    },
    (err: SubmissionValidationError) =>
      err.code === "FORM_NOT_FOUND" && err.message === "This form does not exist"
  );
});

test("FormSubmissionService: Rejects submission if form is in DRAFT status", async () => {
  const mockFormService = {
    getFormById: async () => ({
      id: FORM_ID,
      title: "Draft Form",
      status: "DRAFT",
      fields: [FIELD_TEXT],
    }),
  } as any;

  const service = new FormSubmissionService(mockFormService);

  await assert.rejects(
    async () => {
      await service.submitForm({
        formId: FORM_ID,
        values: [{ formFieldId: FIELD_TEXT.id, value: "Alice" }],
      });
    },
    (err: SubmissionValidationError) =>
      err.code === "FORM_NOT_PUBLISHED" && err.message === "This form is not accepting responses"
  );
});

test("FormSubmissionService: Successful submission persists validated values with snapshot types", async () => {
  const originalInsert = db.insert;
  let insertedPayload: any = null;

  try {
    const mockFormService = {
      getFormById: async () => ({
        id: FORM_ID,
        title: "Published Survey",
        status: "PUBLISHED",
        fields: [FIELD_TEXT, FIELD_NUMBER],
      }),
    } as any;

    db.insert = (() => ({
      values: (payload: any) => {
        insertedPayload = payload;
        return {
          returning: async () => [{ id: "sub-uuid-12345" }],
        };
      },
    })) as any;

    const service = new FormSubmissionService(mockFormService);
    const result = await service.submitForm({
      formId: FORM_ID,
      values: [
        { formFieldId: FIELD_TEXT.id, value: "Bob" },
        { formFieldId: FIELD_NUMBER.id, value: "+35" },
      ],
    });

    assert.strictEqual(result.id, "sub-uuid-12345");
    assert.strictEqual(insertedPayload.formId, FORM_ID);
    assert.strictEqual(insertedPayload.values.length, 2);
    assert.strictEqual(insertedPayload.values[0].value, "Bob");
    assert.strictEqual(insertedPayload.values[0].type, "TEXT");
    assert.strictEqual(insertedPayload.values[1].value, "+35");
    assert.strictEqual(insertedPayload.values[1].type, "NUMBER");
  } finally {
    db.insert = originalInsert;
  }
});

test("Data Privacy Regression 1: Submit PASSWORD answer, field changed to TEXT, retrieve old submission", async () => {
  const originalSelect = db.select;

  try {
    let selectCallCount = 0;
    db.select = (() => {
      selectCallCount++;
      if (selectCallCount === 1) {
        // Query 1: formSubmissionTable returns historical submission with snapshot type: "PASSWORD"
        return {
          from: () => ({
            where: () => ({
              orderBy: async () => [
                {
                  id: "sub-pw-changed",
                  createdAt: new Date("2026-11-24T12:00:00Z"),
                  values: [
                    { formFieldId: FIELD_PASSWORD.id, value: "MySecretVault123!", type: "PASSWORD" },
                  ],
                },
              ],
            }),
          }),
        };
      }
      // Query 2: formFieldsTable returns field now modified to TEXT
      return {
        from: () => ({
          where: async () => [
            { id: FIELD_PASSWORD.id, type: "TEXT" }, // Modified to TEXT
          ],
        }),
      };
    }) as any;

    const service = new FormSubmissionService();
    const submissions = await service.getFormSubmissions({ formId: FORM_ID });

    assert.strictEqual(submissions.length, 1);
    const answer = submissions[0]!.values![0]!;
    assert.strictEqual(answer.value, "••••••••", "Historical PASSWORD answer must remain masked even if field became TEXT");
    assert.notStrictEqual(answer.value, "MySecretVault123!");
  } finally {
    db.select = originalSelect;
  }
});

test("Data Privacy Regression 2: Submit PASSWORD answer, field deleted (orphaned answer), retrieve old submission", async () => {
  const originalSelect = db.select;

  try {
    let selectCallCount = 0;
    db.select = (() => {
      selectCallCount++;
      if (selectCallCount === 1) {
        // Query 1: formSubmissionTable has an answer for deleted field
        return {
          from: () => ({
            where: () => ({
              orderBy: async () => [
                {
                  id: "sub-pw-deleted",
                  createdAt: new Date("2026-11-24T12:00:00Z"),
                  values: [
                    { formFieldId: "deleted-field-id", value: "SecretBeforeDeletion!", type: "PASSWORD" },
                  ],
                },
              ],
            }),
          }),
        };
      }
      // Query 2: formFieldsTable has no entry for deleted-field-id
      return {
        from: () => ({
          where: async () => [
            { id: FIELD_TEXT.id, type: "TEXT" },
          ],
        }),
      };
    }) as any;

    const service = new FormSubmissionService();
    const submissions = await service.getFormSubmissions({ formId: FORM_ID });

    assert.strictEqual(submissions.length, 1);
    const answer = submissions[0]!.values![0]!;
    assert.strictEqual(answer.value, "••••••••", "Orphaned PASSWORD answer must remain masked");
    assert.notStrictEqual(answer.value, "SecretBeforeDeletion!");
  } finally {
    db.select = originalSelect;
  }
});

test("Data Privacy Regression 3: Export submissions after a PASSWORD field type change", () => {
  // Field type was changed to TEXT in the form definition, but submission has snapshot type PASSWORD
  const fields = [
    { id: FIELD_TEXT.id, label: "Name", type: "TEXT" },
    { id: FIELD_PASSWORD.id, label: "WasPasswordNowText", type: "TEXT" },
  ];

  const submissions = [
    {
      id: "sub-1",
      createdAt: new Date("2026-11-24T12:00:00Z"),
      values: [
        { formFieldId: FIELD_TEXT.id, value: "Alice", type: "TEXT" },
        { formFieldId: FIELD_PASSWORD.id, value: "••••••••", type: "PASSWORD" },
      ],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });
  assert.ok(csv.includes("Alice"), "Text answers must be present");
  assert.ok(!csv.includes("••••••••"), "Password answer must not be exported");
  assert.ok(!csv.includes("MySecretVault123!"));
});

test("Data Privacy Regression 4: Export submissions after a PASSWORD field deletion", () => {
  const fields = [
    { id: FIELD_TEXT.id, label: "Name", type: "TEXT" },
  ];

  const submissions = [
    {
      id: "sub-1",
      createdAt: new Date("2026-11-24T12:00:00Z"),
      values: [
        { formFieldId: FIELD_TEXT.id, value: "Bob", type: "TEXT" },
        { formFieldId: "deleted-pw-id", value: "SecretKey123", type: "PASSWORD" },
      ],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });
  assert.ok(csv.includes("Bob"));
  assert.ok(!csv.includes("SecretKey123"), "Deleted password answer must not be exported");
});

test("Data Privacy Regression 5: Ordinary TEXT answers remain visible across submissions", async () => {
  const originalSelect = db.select;

  try {
    let selectCallCount = 0;
    db.select = (() => {
      selectCallCount++;
      if (selectCallCount === 1) {
        return {
          from: () => ({
            where: () => ({
              orderBy: async () => [
                {
                  id: "sub-ordinary",
                  createdAt: new Date("2026-11-24T12:00:00Z"),
                  values: [
                    { formFieldId: FIELD_TEXT.id, value: "Regular Text Answer", type: "TEXT" },
                    { formFieldId: FIELD_NUMBER.id, value: "-123", type: "NUMBER" },
                  ],
                },
              ],
            }),
          }),
        };
      }
      return {
        from: () => ({
          where: async () => [
            { id: FIELD_TEXT.id, type: "TEXT" },
            { id: FIELD_NUMBER.id, type: "NUMBER" },
          ],
        }),
      };
    }) as any;

    const service = new FormSubmissionService();
    const submissions = await service.getFormSubmissions({ formId: FORM_ID });

    assert.strictEqual(submissions.length, 1);
    const textVal = submissions[0]!.values!.find((v) => v.formFieldId === FIELD_TEXT.id);
    const numVal = submissions[0]!.values!.find((v) => v.formFieldId === FIELD_NUMBER.id);

    assert.strictEqual(textVal?.value, "Regular Text Answer", "Ordinary text must remain unmasked");
    assert.strictEqual(numVal?.value, "-123", "Ordinary number must remain unmasked");
  } finally {
    db.select = originalSelect;
  }
});

test("Field Service: updateField blocks changing type from PASSWORD to TEXT when submissions exist", async () => {
  const originalSelect = db.select;
  const originalUpdate = db.update;

  try {
    let selectCount = 0;
    db.select = (() => {
      selectCount++;
      if (selectCount === 1) {
        // Form field lookup: currently PASSWORD
        return {
          from: () => ({
            where: async () => [{ type: "PASSWORD", formId: FORM_ID }],
          }),
        };
      }
      // Submissions lookup: 1 submission exists
      return {
        from: () => ({
          where: () => ({
            limit: async () => [{ id: "existing-sub-id" }],
          }),
        }),
      };
    }) as any;

    const fieldService = new FormFieldService();
    await assert.rejects(
      async () => {
        await fieldService.updateField({
          fieldId: FIELD_PASSWORD.id,
          type: "TEXT" as any,
        });
      },
      /Cannot change field type from PASSWORD to another type when submissions exist/
    );
  } finally {
    db.select = originalSelect;
    db.update = originalUpdate;
  }
});

test("Data Privacy: Logging never records submitted answer values", async () => {
  const originalInsert = db.insert;
  const originalInfo = logger.info;
  let loggedMetadata: any = null;

  try {
    const mockFormService = {
      getFormById: async () => ({
        id: FORM_ID,
        title: "Published Survey",
        status: "PUBLISHED",
        fields: [FIELD_PASSWORD],
      }),
    } as any;

    db.insert = (() => ({
      values: () => ({
        returning: async () => [{ id: "sub-uuid-safe-log" }],
      }),
    })) as any;

    logger.info = ((msg: string, meta: any) => {
      loggedMetadata = meta;
    }) as any;

    const sensitivePassword = "ExtremelySensitiveSecretPassword999!";
    const service = new FormSubmissionService(mockFormService);
    await service.submitForm({
      formId: FORM_ID,
      values: [{ formFieldId: FIELD_PASSWORD.id, value: sensitivePassword }],
    });

    assert.ok(loggedMetadata, "Diagnostic log should be recorded");
    assert.strictEqual(loggedMetadata.formId, FORM_ID);
    assert.strictEqual(loggedMetadata.submissionId, "sub-uuid-safe-log");
    assert.strictEqual(loggedMetadata.answerCount, 1);

    const serializedLog = JSON.stringify(loggedMetadata);
    assert.ok(
      !serializedLog.includes(sensitivePassword),
      "Sensitive password must NEVER be logged"
    );
  } finally {
    db.insert = originalInsert;
    logger.info = originalInfo;
  }
});

// ---------------------------------------------------------------------------
// 5. Fail-Closed Legacy Data Privacy Tests (Tests A - G)
// ---------------------------------------------------------------------------

test("Legacy Data Privacy Test A: API retrieval masks answer when type snapshot is missing even if current field is TEXT", async () => {
  const originalSelect = db.select;

  try {
    let selectCallCount = 0;
    db.select = (() => {
      selectCallCount++;
      if (selectCallCount === 1) {
        // Query 1: formSubmissionTable has legacy record with NO type snapshot
        return {
          from: () => ({
            where: () => ({
              orderBy: async () => [
                {
                  id: "sub-legacy-no-type",
                  createdAt: new Date("2026-11-24T12:00:00Z"),
                  values: [
                    { formFieldId: FIELD_TEXT.id, value: "LegacySecretPassword123!" },
                  ],
                },
              ],
            }),
          }),
        };
      }
      // Query 2: formFieldsTable returns field with current type TEXT
      return {
        from: () => ({
          where: async () => [
            { id: FIELD_TEXT.id, type: "TEXT" },
          ],
        }),
      };
    }) as any;

    const service = new FormSubmissionService();
    const submissions = await service.getFormSubmissions({ formId: FORM_ID });

    assert.strictEqual(submissions.length, 1);
    const answer = submissions[0]!.values![0]!;
    assert.strictEqual(answer.value, "••••••••", "Legacy answer without snapshot MUST be masked in API retrieval");
    assert.notStrictEqual(answer.value, "LegacySecretPassword123!", "Plaintext secret must never be returned");
  } finally {
    db.select = originalSelect;
  }
});

test("Legacy Data Privacy Test B: Response detail masks answer when type snapshot is missing", () => {
  const legacyRecord = { formFieldId: FIELD_TEXT.id, value: "LegacySecretPassword123!" };
  const isSafe = isAnswerSafe(legacyRecord, "TEXT");
  assert.strictEqual(isSafe, false, "Response detail must identify legacy answer with missing snapshot as unsafe");
});

test("Legacy Data Privacy Test C: Search does not match secret when type snapshot is missing", () => {
  const legacyRecord = { formFieldId: FIELD_TEXT.id, value: "LegacySecretPassword123!" };
  const isSafe = isAnswerSafe(legacyRecord, "TEXT");
  assert.strictEqual(isSafe, false, "Search filter must exclude legacy answer with missing snapshot");
});

test("Legacy Data Privacy Test D: Client CSV export excludes answer when type snapshot is missing", () => {
  const legacyRecord = { formFieldId: FIELD_TEXT.id, value: "LegacySecretPassword123!" };
  const isSafe = webIsAnswerSafeToExport(legacyRecord, "TEXT");
  assert.strictEqual(isSafe, false, "Client CSV export must exclude legacy answer with missing snapshot");
});

test("Legacy Data Privacy Test E: Server CSV generation does not contain secret when type snapshot is missing", () => {
  const fields = [{ id: FIELD_TEXT.id, label: "Full Name", type: "TEXT" }];
  const submissions = [
    {
      id: "sub-legacy-csv",
      createdAt: new Date("2026-11-24T12:00:00Z"),
      values: [{ formFieldId: FIELD_TEXT.id, value: "LegacySecretPassword123!" }],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });
  assert.ok(!csv.includes("LegacySecretPassword123!"), "Server CSV must NOT contain secret from missing snapshot");
});

test("Legacy Data Privacy Test F: New submission with explicit type: TEXT remains visible and searchable", async () => {
  const newRecord = { formFieldId: FIELD_TEXT.id, value: "Alice In Wonderland", type: "TEXT" };
  assert.strictEqual(isAnswerSafe(newRecord, "TEXT"), true, "Valid TEXT answer must be safe");
  assert.strictEqual(webIsAnswerSafeToExport(newRecord, "TEXT"), true, "Valid TEXT answer must be exportable");

  const originalSelect = db.select;
  try {
    let selectCallCount = 0;
    db.select = (() => {
      selectCallCount++;
      if (selectCallCount === 1) {
        return {
          from: () => ({
            where: () => ({
              orderBy: async () => [
                {
                  id: "sub-new-text",
                  createdAt: new Date("2026-11-24T12:00:00Z"),
                  values: [newRecord],
                },
              ],
            }),
          }),
        };
      }
      return {
        from: () => ({
          where: async () => [{ id: FIELD_TEXT.id, type: "TEXT" }],
        }),
      };
    }) as any;

    const service = new FormSubmissionService();
    const submissions = await service.getFormSubmissions({ formId: FORM_ID });

    assert.strictEqual(submissions.length, 1);
    assert.strictEqual(submissions[0]!.values![0]!.value, "Alice In Wonderland");
  } finally {
    db.select = originalSelect;
  }
});

test("Legacy Data Privacy Test G: New submission with explicit type: PASSWORD remains masked and excluded", async () => {
  const newPwRecord = { formFieldId: FIELD_PASSWORD.id, value: "NewSuperSecret!", type: "PASSWORD" };
  assert.strictEqual(isAnswerSafe(newPwRecord, "PASSWORD"), false, "PASSWORD answer must not be safe");
  assert.strictEqual(webIsAnswerSafeToExport(newPwRecord, "PASSWORD"), false, "PASSWORD answer must not be exportable");

  const fields = [{ id: FIELD_PASSWORD.id, label: "Secret", type: "PASSWORD" }];
  const submissions = [
    {
      id: "sub-new-pw",
      createdAt: new Date("2026-11-24T12:00:00Z"),
      values: [newPwRecord],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });
  assert.ok(!csv.includes("NewSuperSecret!"), "CSV must not contain new password secret");
});
