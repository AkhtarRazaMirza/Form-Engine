/**
 * Authoritative CSV generation and export security utilities.
 * Implements RFC 4180 escaping, mitigates spreadsheet formula injection,
 * and preserves legitimate numeric values.
 */

// Formula injection triggers: =, +, -, @, \t (tab), \r (carriage return), | (pipe)
export const FORMULA_START_REGEX = /^[=+\-@\t\r|]/;

/**
 * Pure numeric format (positive, negative, integer, decimal).
 * Used to identify verified numbers that should not be corrupted with an apostrophe.
 */
export const PURE_NUMBER_REGEX = /^[+-]?(0|[1-9]\d*)(\.\d+)?$/;

/**
 * Known non-sensitive field types whose answers may safely be exported when accompanied
 * by an explicit submission-time snapshot.
 */
export const CONFIRMED_SAFE_TYPES = new Set(['TEXT', 'NUMBER', 'EMAIL', 'YES_NO']);

export interface CsvFieldInfo {
    id: string;
    label: string;
    type: string;
}

export interface CsvSubmissionRecord {
    id: string;
    createdAt: Date | string | null;
    values: Array<{ formFieldId: string; value: string; type?: string }> | null;
}

/**
 * Evaluates whether an answer is safe to export under the fail-closed legacy privacy policy.
 * An answer is safe IF AND ONLY IF:
 * 1. It has an explicit, valid non-sensitive submission-time snapshot (TEXT, NUMBER, EMAIL, YES_NO).
 * 2. AND neither the current field nor the snapshot is PASSWORD.
 * 3. AND the value is not a masked string.
 */
export function isAnswerSafeToExport(
    item: { value: string; type?: string },
    currentFieldType?: string
): boolean {
    if (currentFieldType === 'PASSWORD' || item.type === 'PASSWORD' || item.value === '••••••••') {
        return false;
    }
    // Fail-closed: ONLY an explicit, valid non-sensitive submission-time snapshot proves safety
    return Boolean(item.type && CONFIRMED_SAFE_TYPES.has(item.type));
}

/**
 * Escapes a single cell according to RFC 4180 and guards against formula injection.
 *
 * 1. Converts null/undefined to empty quoted string.
 * 2. If the field is explicitly a NUMBER field and matches PURE_NUMBER_REGEX,
 *    preserves the valid numeric literal (including -123 and +123) without an apostrophe.
 * 3. For untrusted text and other types, checks if the value (or trimmed value)
 *    begins with a formula trigger character (=, +, -, @, \t, \r, |).
 * 4. Prepends an apostrophe (') if formula prefix is detected.
 * 5. Doubles up internal double-quotes and encloses the result in double quotes.
 */
export function escapeCell(value: unknown, fieldType?: string): string {
    if (value === null || value === undefined) {
        return '""';
    }

    const str = String(value);

    // Legitimate numbers on NUMBER fields must remain pure numbers without an apostrophe
    if (fieldType === 'NUMBER' && PURE_NUMBER_REGEX.test(str.trim())) {
        return `"${str.trim().replace(/"/g, '""')}"`;
    }

    // For untrusted text: check both raw string and string stripped of leading whitespace/control chars
    const trimmed = str.replace(/^[\s\u0000-\u001F]+/, '');
    const needsNeutralization = FORMULA_START_REGEX.test(str) || FORMULA_START_REGEX.test(trimmed);

    const safeVal = needsNeutralization ? `'${str}` : str;

    // RFC 4180: double internal quotes and enclose in double quotes
    return `"${safeVal.replace(/"/g, '""')}"`;
}

/**
 * Serializes headers and tabular rows into an RFC 4180 compliant CSV string with UTF-8 BOM.
 */
export function toCsv(
    headers: string[],
    rows: (string | null | undefined)[][],
    fieldTypes?: (string | undefined)[]
): string {
    const headerLine = headers.map((h) => escapeCell(h, 'TEXT')).join(',');
    const dataLines = rows.map((row) =>
        row.map((cell, colIndex) => escapeCell(cell, fieldTypes?.[colIndex])).join(',')
    );
    // UTF-8 BOM (\uFEFF) ensures Excel and spreadsheet applications parse UTF-8 accurately
    return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;
}

/**
 * Generates an export-ready CSV string for a collection of form submissions.
 *
 * Privacy & Security Guarantees:
 * 1. PASSWORD-type fields are strictly excluded from exported headers and data.
 * 2. Fail-closed: Legacy answers without explicit non-sensitive snapshots are excluded.
 * 3. Column count is identical across all rows, preventing column shifting.
 * 4. Missing optional values are safely represented as empty strings.
 * 5. Legitimate negative and positive numbers are preserved without corruption.
 * 6. Formula injection characters in untrusted text are neutralized.
 */
export function generateSubmissionsCsv({
    fields,
    submissions,
}: {
    formTitle?: string;
    fields: CsvFieldInfo[];
    submissions: CsvSubmissionRecord[];
}): string {
    // PASSWORD fields must NEVER be included in CSV exports
    const exportableFields = fields.filter((field) => field.type !== 'PASSWORD');
    const fieldMap = new Map(fields.map((f) => [f.id, f]));

    const headers = ['Submitted at', ...exportableFields.map((field) => field.label)];
    const fieldTypes = ['DATETIME', ...exportableFields.map((field) => field.type)];

    const rows = submissions.map((submission) => {
        const valueMap = new Map<string, { value: string; type?: string }>();
        if (submission.values && Array.isArray(submission.values)) {
            for (const item of submission.values) {
                const field = fieldMap.get(item.formFieldId);
                // Fail-closed: only export if verified safe by submission-time snapshot
                if (!isAnswerSafeToExport(item, field?.type)) {
                    continue;
                }
                valueMap.set(item.formFieldId, item);
            }
        }

        const dateStr = submission.createdAt
            ? (submission.createdAt instanceof Date
                ? submission.createdAt.toISOString()
                : new Date(submission.createdAt).toISOString())
            : '';

        return [
            dateStr,
            ...exportableFields.map((field) => valueMap.get(field.id)?.value ?? ''),
        ];
    });

    return toCsv(headers, rows, fieldTypes);
}
