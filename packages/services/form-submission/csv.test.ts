import test from "node:test";
import assert from "node:assert";
import {
  escapeCell,
  toCsv,
  generateSubmissionsCsv,
  PURE_NUMBER_REGEX,
  type CsvFieldInfo,
  type CsvSubmissionRecord,
} from "./csv";
import { escapeCell as webEscapeCell, toCsv as webToCsv } from "../../../apps/web/lib/csv";

// ---------------------------------------------------------------------------
// 1. Formula Injection Mitigation & Dangerous Characters
// ---------------------------------------------------------------------------

test("CSV Security: Neutralizes formula injection starting with '='", () => {
  const payload = "=1+1";
  const escaped = escapeCell(payload, "TEXT");
  assert.strictEqual(escaped, `"'=1+1"`, "Leading '=' must be prefixed with apostrophe");

  const webEscaped = webEscapeCell(payload, "TEXT");
  assert.strictEqual(webEscaped, `"'=1+1"`, "Web escapeCell must match server behavior");
});

test("CSV Security: Neutralizes formula injection starting with '+' in untrusted text", () => {
  const payload = "+SUM(A1:A10)";
  const escaped = escapeCell(payload, "TEXT");
  assert.strictEqual(escaped, `"'${payload}"`, "Leading '+' in text must be prefixed with apostrophe");
  assert.strictEqual(webEscapeCell(payload, "TEXT"), `"'${payload}"`);
});

test("CSV Security: Neutralizes formula injection starting with '-' in untrusted text", () => {
  const payload = "-2+3*4";
  const escaped = escapeCell(payload, "TEXT");
  assert.strictEqual(escaped, `"'${payload}"`, "Leading '-' in text must be prefixed with apostrophe");
  assert.strictEqual(webEscapeCell(payload, "TEXT"), `"'${payload}"`);
});

test("CSV Security: Neutralizes formula injection starting with '@'", () => {
  const payload = "@SUM(1,2)";
  const escaped = escapeCell(payload, "TEXT");
  assert.strictEqual(escaped, `"'${payload}"`, "Leading '@' must be prefixed with apostrophe");
  assert.strictEqual(webEscapeCell(payload, "TEXT"), `"'${payload}"`);
});

test("CSV Security: Neutralizes formula injection starting with tab '\\t'", () => {
  const payload = "\t=1+1";
  const escaped = escapeCell(payload, "TEXT");
  assert.strictEqual(escaped, `"'\t=1+1"`, "Leading tab must be prefixed with apostrophe");
  assert.strictEqual(webEscapeCell(payload, "TEXT"), `"'\t=1+1"`);
});

test("CSV Security: Neutralizes formula injection starting with carriage return '\\r'", () => {
  const payload = "\r=1+1";
  const escaped = escapeCell(payload, "TEXT");
  assert.strictEqual(escaped, `"'\r=1+1"`, "Leading carriage return must be prefixed with apostrophe");
  assert.strictEqual(webEscapeCell(payload, "TEXT"), `"'\r=1+1"`);
});

test("CSV Security: Neutralizes formula injection starting with pipe '|'", () => {
  const payload = "|' /C calc'!A0";
  const escaped = escapeCell(payload, "TEXT");
  assert.strictEqual(escaped, `"'|' /C calc'!A0"`, "Leading pipe must be prefixed with apostrophe");
  assert.strictEqual(webEscapeCell(payload, "TEXT"), `"'|' /C calc'!A0"`);
});

test("CSV Security: Neutralizes formula injection with leading whitespace", () => {
  const payloadSpaces = "   =cmd|' /C calc'!A0";
  const escapedSpaces = escapeCell(payloadSpaces, "TEXT");
  assert.strictEqual(escapedSpaces, `"'${payloadSpaces}"`, "Whitespace preceding '=' must trigger formula prefixing");

  const payloadTab = "\t\t=SUM(A1)";
  const escapedTab = escapeCell(payloadTab, "TEXT");
  assert.strictEqual(escapedTab, `"'${payloadTab}"`, "Multiple tabs preceding '=' must trigger formula prefixing");

  assert.strictEqual(webEscapeCell(payloadSpaces, "TEXT"), `"'${payloadSpaces}"`);
  assert.strictEqual(webEscapeCell(payloadTab, "TEXT"), `"'${payloadTab}"`);
});

test("CSV Security: Neutralizes DDE command execution formulas", () => {
  const ddePayload = "=cmd|' /C calc'!A0";
  const escaped = escapeCell(ddePayload, "TEXT");
  assert.ok(escaped.startsWith(`"'=cmd`), "DDE execution syntax must be neutralized");
});

// ---------------------------------------------------------------------------
// 2. Numeric Preservation & Disambiguation from Untrusted Formulas
// ---------------------------------------------------------------------------

test("CSV Numeric Preservation: -123 as a NUMBER answer is uncorrupted", () => {
  const escaped = escapeCell("-123", "NUMBER");
  assert.strictEqual(escaped, `"-123"`, "Negative number must NOT have apostrophe prepended");

  const webEscaped = webEscapeCell("-123", "NUMBER");
  assert.strictEqual(webEscaped, `"-123"`);
});

test("CSV Numeric Preservation: +123 as a NUMBER answer is uncorrupted", () => {
  const escaped = escapeCell("+123", "NUMBER");
  assert.strictEqual(escaped, `"+123"`, "Positive signed number must NOT have apostrophe prepended");

  const webEscaped = webEscapeCell("+123", "NUMBER");
  assert.strictEqual(webEscaped, `"+123"`);
});

test("CSV Numeric Preservation: Valid decimals, zero and integers on NUMBER fields", () => {
  assert.strictEqual(escapeCell("0", "NUMBER"), `"0"`);
  assert.strictEqual(escapeCell("+0", "NUMBER"), `"+0"`);
  assert.strictEqual(escapeCell("-42.50", "NUMBER"), `"-42.50"`);
  assert.strictEqual(escapeCell("+99.999", "NUMBER"), `"+99.999"`);
  assert.strictEqual(escapeCell("  100  ", "NUMBER"), `"100"`);
});

test("CSV Numeric Preservation: Untrusted TEXT starting with '+' or '-' is neutralized", () => {
  assert.strictEqual(escapeCell("-123", "TEXT"), `"'-123"`, "Text starting with - must be neutralized");
  assert.strictEqual(escapeCell("+123", "TEXT"), `"'+123"`, "Text starting with + must be neutralized");
  assert.strictEqual(escapeCell("-2+3*cmd", "TEXT"), `"'-2+3*cmd"`);
});

test("CSV Numeric Preservation: PURE_NUMBER_REGEX matches expected numeric literals", () => {
  assert.ok(PURE_NUMBER_REGEX.test("0"));
  assert.ok(PURE_NUMBER_REGEX.test("-123"));
  assert.ok(PURE_NUMBER_REGEX.test("+123"));
  assert.ok(PURE_NUMBER_REGEX.test("-3.14159"));
  assert.ok(PURE_NUMBER_REGEX.test("+0.05"));

  assert.ok(!PURE_NUMBER_REGEX.test("=1+1"));
  assert.ok(!PURE_NUMBER_REGEX.test("-1+1"));
  assert.ok(!PURE_NUMBER_REGEX.test("+SUM"));
  assert.ok(!PURE_NUMBER_REGEX.test("1.2.3"));
  assert.ok(!PURE_NUMBER_REGEX.test("abc"));
});

// ---------------------------------------------------------------------------
// 3. RFC 4180 Escaping (Commas, Quotes, Newlines, Alignment)
// ---------------------------------------------------------------------------

test("CSV Escaping: Standard text without special characters", () => {
  const text = "Normal submission answer";
  const escaped = escapeCell(text, "TEXT");
  assert.strictEqual(escaped, `"Normal submission answer"`);
  assert.strictEqual(webEscapeCell(text, "TEXT"), `"Normal submission answer"`);
});

test("CSV Escaping: Commas in values", () => {
  const text = "London, Paris, Berlin";
  const escaped = escapeCell(text, "TEXT");
  assert.strictEqual(escaped, `"London, Paris, Berlin"`, "Commas must be enclosed within quotes");
});

test("CSV Escaping: Double quotes in values are doubled", () => {
  const text = 'He said "Hello" to the team';
  const escaped = escapeCell(text, "TEXT");
  assert.strictEqual(escaped, `"He said ""Hello"" to the team"`, "Double quotes must be escaped with double quotes");
  assert.strictEqual(webEscapeCell(text, "TEXT"), `"He said ""Hello"" to the team"`);
});

test("CSV Escaping: Newlines (LF and CRLF) are safely preserved inside quoted cells", () => {
  const textLF = "First line\nSecond line";
  const escapedLF = escapeCell(textLF, "TEXT");
  assert.strictEqual(escapedLF, `"First line\nSecond line"`);

  const textCRLF = "First line\r\nSecond line";
  const escapedCRLF = escapeCell(textCRLF, "TEXT");
  assert.ok(escapedCRLF.includes("First line\r\nSecond line"));
});

test("CSV Escaping: Null and undefined values produce empty quoted cell", () => {
  assert.strictEqual(escapeCell(null), `""`);
  assert.strictEqual(escapeCell(undefined), `""`);
  assert.strictEqual(webEscapeCell(null), `""`);
  assert.strictEqual(webEscapeCell(undefined), `""`);
});

test("CSV Formatting: toCsv generates UTF-8 BOM and CRLF line breaks with field types", () => {
  const headers = ["Name", "Score"];
  const rows = [
    ["Alice", "-50"],
    ["Bob", "+100"],
  ];
  const fieldTypes = ["TEXT", "NUMBER"];
  const csv = toCsv(headers, rows, fieldTypes);

  assert.ok(csv.startsWith("\uFEFF"), "CSV output must start with UTF-8 BOM");
  assert.ok(csv.includes("\r\n"), "Lines must be joined with CRLF");

  const lines = csv.replace("\uFEFF", "").split("\r\n");
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[0], `"Name","Score"`);
  assert.strictEqual(lines[1], `"Alice","-50"`, "Score -50 must be preserved as pure number");
  assert.strictEqual(lines[2], `"Bob","+100"`, "Score +100 must be preserved as pure number");
});

// ---------------------------------------------------------------------------
// 4. Password Answer Exclusion & Data Privacy
// ---------------------------------------------------------------------------

test("Data Privacy: generateSubmissionsCsv strictly excludes PASSWORD fields from headers", () => {
  const fields: CsvFieldInfo[] = [
    { id: "f-1", label: "Full Name", type: "TEXT" },
    { id: "f-2", label: "Account Password", type: "PASSWORD" },
    { id: "f-3", label: "Age", type: "NUMBER" },
    { id: "f-4", label: "Email Address", type: "EMAIL" },
  ];

  const submissions: CsvSubmissionRecord[] = [
    {
      id: "sub-1",
      createdAt: new Date("2026-11-24T12:00:00Z"),
      values: [
        { formFieldId: "f-1", value: "John Doe", type: "TEXT" },
        { formFieldId: "f-2", value: "SuperSecret123!", type: "PASSWORD" },
        { formFieldId: "f-3", value: "-25", type: "NUMBER" },
        { formFieldId: "f-4", value: "john@example.com", type: "EMAIL" },
      ],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });

  assert.ok(!csv.includes("Account Password"), "Password column header must NOT appear in CSV");
  assert.ok(!csv.includes("SuperSecret123!"), "Password answer value must NEVER appear in CSV output");
  assert.ok(csv.includes("Full Name"), "Non-password headers must be present");
  assert.ok(csv.includes("Email Address"), "Non-password headers must be present");
  assert.ok(csv.includes("John Doe"), "Non-password answers must be present");
  assert.ok(csv.includes(`"-25"`), "Numeric -25 must be uncorrupted");
  assert.ok(csv.includes("john@example.com"), "Non-password answers must be present");
});

test("Data Privacy: Password answer is not leaked through alternate headers or serialized JSON", () => {
  const fields: CsvFieldInfo[] = [
    { id: "pw-field", label: "Secret Key", type: "PASSWORD" },
  ];

  const submissions: CsvSubmissionRecord[] = [
    {
      id: "sub-1",
      createdAt: new Date("2026-11-24T12:00:00Z"),
      values: [{ formFieldId: "pw-field", value: "RawSecretPayload", type: "PASSWORD" }],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });

  assert.ok(!csv.includes("Secret Key"));
  assert.ok(!csv.includes("RawSecretPayload"));
  assert.ok(!csv.includes("values"));
  assert.ok(!csv.includes("formFieldId"));
});

test("Data Privacy: Masked or snapshot PASSWORD answers are excluded even if field is missing or modified", () => {
  const fields: CsvFieldInfo[] = [
    { id: "f-1", label: "Name", type: "TEXT" },
  ];

  const submissions: CsvSubmissionRecord[] = [
    {
      id: "sub-1",
      createdAt: new Date("2026-11-24T12:00:00Z"),
      values: [
        { formFieldId: "f-1", value: "Alice", type: "TEXT" },
        { formFieldId: "f-deleted", value: "••••••••", type: "PASSWORD" },
      ],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });
  assert.ok(csv.includes("Alice"));
  assert.ok(!csv.includes("••••••••"));
});

test("Data Privacy: Legacy submission without type snapshot is excluded from CSV even if field is currently TEXT", () => {
  const fields: CsvFieldInfo[] = [
    { id: "f-1", label: "WasPasswordNowText", type: "TEXT" },
    { id: "f-2", label: "ExplicitText", type: "TEXT" },
  ];

  const submissions: CsvSubmissionRecord[] = [
    {
      id: "sub-1",
      createdAt: new Date("2026-11-24T12:00:00Z"),
      values: [
        { formFieldId: "f-1", value: "LegacySecretValue" }, // Missing type snapshot
        { formFieldId: "f-2", value: "LegitimateUserText", type: "TEXT" },
      ],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });
  assert.ok(!csv.includes("LegacySecretValue"), "Legacy answer with missing snapshot must be excluded from CSV");
  assert.ok(csv.includes("LegitimateUserText"), "Explicit valid non-sensitive answer must be included in CSV");
});

// ---------------------------------------------------------------------------
// 5. Column Alignment and Missing Optional Values
// ---------------------------------------------------------------------------

test("Column Alignment: Missing optional values do not shift columns", () => {
  const fields: CsvFieldInfo[] = [
    { id: "f-1", label: "Question 1", type: "TEXT" },
    { id: "f-2", label: "Optional Q2", type: "TEXT" },
    { id: "f-3", label: "Question 3", type: "TEXT" },
  ];

  const submissions: CsvSubmissionRecord[] = [
    {
      id: "sub-1",
      createdAt: new Date("2026-11-24T10:00:00Z"),
      values: [
        { formFieldId: "f-1", value: "Answer 1", type: "TEXT" },
        { formFieldId: "f-3", value: "Answer 3", type: "TEXT" },
      ],
    },
    {
      id: "sub-2",
      createdAt: new Date("2026-11-24T11:00:00Z"),
      values: [
        { formFieldId: "f-1", value: "Row 2 Q1", type: "TEXT" },
        { formFieldId: "f-2", value: "Row 2 Q2", type: "TEXT" },
        { formFieldId: "f-3", value: "Row 2 Q3", type: "TEXT" },
      ],
    },
  ];

  const csv = generateSubmissionsCsv({ fields, submissions });
  const lines = csv.replace("\uFEFF", "").split("\r\n");

  const headerCols = lines[0]!.split(",");
  const row1Cols = lines[1]!.split(",");
  const row2Cols = lines[2]!.split(",");

  assert.strictEqual(headerCols.length, 4, "Submitted at + 3 fields = 4 columns");
  assert.strictEqual(row1Cols.length, 4, "Row 1 must maintain exact 4 columns without shifting");
  assert.strictEqual(row2Cols.length, 4, "Row 2 must maintain exact 4 columns");

  assert.strictEqual(row1Cols[1], `"Answer 1"`);
  assert.strictEqual(row1Cols[2], `""`, "Missing optional Q2 must be empty quotes to preserve column alignment");
  assert.strictEqual(row1Cols[3], `"Answer 3"`, "Q3 must remain in column 4");
});
