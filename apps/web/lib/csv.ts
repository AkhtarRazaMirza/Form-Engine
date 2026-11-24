/**
 * Client-side CSV export with formula injection mitigation, RFC 4180 escaping,
 * and preservation of legitimate numeric values.
 */

// Formula injection triggers: =, +, -, @, \t, \r, |
export const FORMULA_START_REGEX = /^[=+\-@\t\r|]/;

/**
 * Pure numeric format (positive, negative, integer, decimal).
 */
export const PURE_NUMBER_REGEX = /^[+-]?(0|[1-9]\d*)(\.\d+)?$/;

/**
 * Confirmed non-sensitive types allowed to be displayed/exported when accompanied
 * by an explicit submission-time snapshot.
 */
export const CONFIRMED_SAFE_TYPES = new Set(["TEXT", "NUMBER", "EMAIL", "YES_NO"]);

/**
 * Fail-closed policy for all response processing:
 * An answer is safe to display/search/export IF AND ONLY IF:
 * 1. It has an explicit, valid non-sensitive submission-time snapshot (TEXT, NUMBER, EMAIL, YES_NO).
 * 2. AND neither the current field nor the snapshot is PASSWORD.
 * 3. AND the value is not already masked.
 */
export function isAnswerSafe(
  item: { value: string; type?: string },
  currentFieldType?: string
): boolean {
  if (currentFieldType === "PASSWORD" || item.type === "PASSWORD" || item.value === "••••••••") {
    return false;
  }
  // Fail-closed: ONLY an explicit, valid non-sensitive submission-time snapshot proves safety
  return Boolean(item.type && CONFIRMED_SAFE_TYPES.has(item.type));
}

export const isAnswerSafeToExport = isAnswerSafe;

export function escapeCell(value: unknown, fieldType?: string): string {
  if (value === null || value === undefined) {
    return '""';
  }

  const str = String(value);

  // Legitimate numbers on NUMBER fields must remain pure numbers without an apostrophe
  if (fieldType === "NUMBER" && PURE_NUMBER_REGEX.test(str.trim())) {
    return `"${str.trim().replace(/"/g, '""')}"`;
  }

  // Check both raw string and whitespace/control-character trimmed string for formula triggers
  const trimmed = str.replace(/^[\s\u0000-\u001F]+/, "");
  const needsNeutralization = FORMULA_START_REGEX.test(str) || FORMULA_START_REGEX.test(trimmed);

  const safeVal = needsNeutralization ? `'${str}` : str;

  // RFC 4180: double internal quotes and enclose in double quotes
  return `"${safeVal.replace(/"/g, '""')}"`;
}

export function toCsv(
  headers: string[],
  rows: (string | null | undefined)[][],
  fieldTypes?: (string | undefined)[]
): string {
  const headerLine = headers.map((h) => escapeCell(h, "TEXT")).join(",");
  const dataLines = rows.map((row) =>
    row.map((cell, colIndex) => escapeCell(cell, fieldTypes?.[colIndex])).join(",")
  );
  // BOM (\uFEFF) so Excel reads UTF-8 correctly.
  return `\uFEFF${[headerLine, ...dataLines].join("\r\n")}`;
}

export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function safeFilename(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "responses"
  );
}
