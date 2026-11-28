import { SUBMISSION_LIMITS, SubmissionValidationError } from './model';

export interface FormFieldDefinition {
    id: string;
    label: string;
    labelKey?: string;
    type: string;
    description?: string | null;
    placeholder?: string | null;
    isRequired: boolean;
    index?: string;
}

export interface SubmittedAnswer {
    formFieldId: string;
    value: string;
    type?: string;
}

/**
 * RFC 5322 compliant email regex matching the client-side question-block.
 * Disallows whitespace, requires valid local part, '@', and domain with TLD.
 */
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Finite numeric format: optional sign (+ or -), integer part, optional decimal fraction.
 * Excludes NaN, Infinity, and non-numeric strings.
 */
export const NUMBER_REGEX = /^[+-]?(0|[1-9]\d*)(\.\d+)?$/;

/**
 * Validates a TEXT answer.
 */
export function validateTextAnswer(field: FormFieldDefinition, rawValue: string): string | null {
    if (typeof rawValue !== 'string') {
        throw new SubmissionValidationError(
            `Expected text value for field '${field.label}'`,
            'INVALID_TYPE',
            field.id
        );
    }

    if (rawValue.length > SUBMISSION_LIMITS.MAX_ANSWER_LENGTH) {
        throw new SubmissionValidationError(
            `Answer for field '${field.label}' exceeds maximum allowed length of ${SUBMISSION_LIMITS.MAX_ANSWER_LENGTH} characters`,
            'VALUE_TOO_LONG',
            field.id
        );
    }

    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
        if (field.isRequired) {
            throw new SubmissionValidationError(
                `Required field '${field.label}' cannot be empty`,
                'EMPTY_REQUIRED_FIELD',
                field.id
            );
        }
        return null;
    }

    return rawValue;
}

/**
 * Validates a NUMBER answer.
 * Finite numeric strings are accepted (including "0" and negative numbers).
 */
export function validateNumberAnswer(field: FormFieldDefinition, rawValue: string): string | null {
    if (typeof rawValue !== 'string') {
        throw new SubmissionValidationError(
            `Expected numeric value for field '${field.label}'`,
            'INVALID_TYPE',
            field.id
        );
    }

    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
        if (field.isRequired) {
            throw new SubmissionValidationError(
                `Required field '${field.label}' cannot be empty`,
                'EMPTY_REQUIRED_FIELD',
                field.id
            );
        }
        return null;
    }

    if (trimmed.length > SUBMISSION_LIMITS.MAX_NUMBER_LENGTH) {
        throw new SubmissionValidationError(
            `Numeric answer for field '${field.label}' exceeds maximum allowed length of ${SUBMISSION_LIMITS.MAX_NUMBER_LENGTH} characters`,
            'VALUE_TOO_LONG',
            field.id
        );
    }

    if (!NUMBER_REGEX.test(trimmed)) {
        throw new SubmissionValidationError(
            `Invalid numeric value for field '${field.label}'`,
            'INVALID_NUMBER',
            field.id
        );
    }

    const parsed = Number(trimmed);
    if (Number.isNaN(parsed) || !Number.isFinite(parsed)) {
        throw new SubmissionValidationError(
            `Invalid numeric value for field '${field.label}'`,
            'INVALID_NUMBER',
            field.id
        );
    }

    return trimmed;
}

/**
 * Validates an EMAIL answer.
 * Checks RFC 5321 length ceiling (254 chars) and RFC 5322 format.
 */
export function validateEmailAnswer(field: FormFieldDefinition, rawValue: string): string | null {
    if (typeof rawValue !== 'string') {
        throw new SubmissionValidationError(
            `Expected email address for field '${field.label}'`,
            'INVALID_TYPE',
            field.id
        );
    }

    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
        if (field.isRequired) {
            throw new SubmissionValidationError(
                `Required field '${field.label}' cannot be empty`,
                'EMPTY_REQUIRED_FIELD',
                field.id
            );
        }
        return null;
    }

    if (trimmed.length > SUBMISSION_LIMITS.MAX_EMAIL_LENGTH) {
        throw new SubmissionValidationError(
            `Email address for field '${field.label}' exceeds maximum allowed length of ${SUBMISSION_LIMITS.MAX_EMAIL_LENGTH} characters`,
            'VALUE_TOO_LONG',
            field.id
        );
    }

    if (trimmed.includes('..') || !EMAIL_REGEX.test(trimmed)) {
        throw new SubmissionValidationError(
            `Invalid email address for field '${field.label}'`,
            'INVALID_EMAIL',
            field.id
        );
    }

    return trimmed;
}

/**
 * Validates a YES_NO answer.
 * Accepts exact "yes" or "no" (or "true"/"false" normalized to "yes"/"no").
 */
export function validateYesNoAnswer(field: FormFieldDefinition, rawValue: string): string | null {
    if (typeof rawValue !== 'string') {
        throw new SubmissionValidationError(
            `Expected yes/no selection for field '${field.label}'`,
            'INVALID_TYPE',
            field.id
        );
    }

    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
        if (field.isRequired) {
            throw new SubmissionValidationError(
                `Required field '${field.label}' cannot be empty`,
                'EMPTY_REQUIRED_FIELD',
                field.id
            );
        }
        return null;
    }

    const lower = trimmed.toLowerCase();
    if (lower === 'yes' || lower === 'true') {
        return 'yes';
    }
    if (lower === 'no' || lower === 'false') {
        return 'no';
    }

    throw new SubmissionValidationError(
        `Invalid selection for field '${field.label}'. Expected 'yes' or 'no'`,
        'INVALID_SELECTION',
        field.id
    );
}

/**
 * Validates a PASSWORD answer.
 * Checks string type and length constraints.
 * NEVER echoes the submitted secret value in error messages or logs.
 */
export function validatePasswordAnswer(field: FormFieldDefinition, rawValue: string): string | null {
    if (typeof rawValue !== 'string') {
        throw new SubmissionValidationError(
            `Expected text value for field '${field.label}'`,
            'INVALID_TYPE',
            field.id
        );
    }

    if (rawValue.length > SUBMISSION_LIMITS.MAX_PASSWORD_LENGTH) {
        throw new SubmissionValidationError(
            `Password answer for field '${field.label}' exceeds maximum allowed length of ${SUBMISSION_LIMITS.MAX_PASSWORD_LENGTH} characters`,
            'VALUE_TOO_LONG',
            field.id
        );
    }

    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
        if (field.isRequired) {
            throw new SubmissionValidationError(
                `Required field '${field.label}' cannot be empty`,
                'EMPTY_REQUIRED_FIELD',
                field.id
            );
        }
        return null;
    }

    // Preserve exact characters entered (leading/trailing spaces in passphrase)
    return rawValue;
}

/**
 * Validates a single answer according to the field's declared type.
 */
export function validateAnswerForField(field: FormFieldDefinition, rawValue: string): string | null {
    switch (field.type) {
        case 'TEXT':
            return validateTextAnswer(field, rawValue);
        case 'NUMBER':
            return validateNumberAnswer(field, rawValue);
        case 'EMAIL':
            return validateEmailAnswer(field, rawValue);
        case 'YES_NO':
            return validateYesNoAnswer(field, rawValue);
        case 'PASSWORD':
            return validatePasswordAnswer(field, rawValue);
        default:
            throw new SubmissionValidationError(
                `Unsupported field type '${field.type}' for field: ${field.label}`,
                'UNSUPPORTED_FIELD_TYPE',
                field.id
            );
    }
}

/**
 * Authoritative server-side submission validation.
 *
 * Verifies:
 * 1. Payload size does not exceed limits.
 * 2. Total answer count does not exceed limits.
 * 3. No duplicate answers for any field ID.
 * 4. Every submitted answer belongs to an active field on the form.
 * 5. Every required field on the form has a non-empty answer provided.
 * 6. Every submitted answer satisfies its field type's specific validation rules.
 * 7. Optional empty answers are accepted and safely normalized.
 */
export function validateSubmissionAnswers(
    formFields: FormFieldDefinition[],
    submittedAnswers: SubmittedAnswer[],
    payloadSizeBytes?: number
): SubmittedAnswer[] {
    // 1. Payload size check
    if (payloadSizeBytes !== undefined && payloadSizeBytes > SUBMISSION_LIMITS.MAX_PAYLOAD_BYTES) {
        throw new SubmissionValidationError(
            `Submission payload exceeds size limit of ${Math.round(SUBMISSION_LIMITS.MAX_PAYLOAD_BYTES / 1024)}KB`,
            'PAYLOAD_TOO_LARGE'
        );
    }

    // 2. Answer count check
    if (submittedAnswers.length > SUBMISSION_LIMITS.MAX_ANSWERS_PER_SUBMISSION) {
        throw new SubmissionValidationError(
            `Submission contains too many answers (maximum allowed is ${SUBMISSION_LIMITS.MAX_ANSWERS_PER_SUBMISSION})`,
            'TOO_MANY_ANSWERS'
        );
    }

    // Index form fields by ID
    const fieldMap = new Map<string, FormFieldDefinition>();
    for (const field of formFields) {
        fieldMap.set(field.id, field);
    }

    // 3. Duplicate check & Unknown field check
    const seenFieldIds = new Set<string>();
    for (const answer of submittedAnswers) {
        if (seenFieldIds.has(answer.formFieldId)) {
            const field = fieldMap.get(answer.formFieldId);
            const label = field ? field.label : answer.formFieldId;
            throw new SubmissionValidationError(
                `Duplicate answer submitted for field: ${label}`,
                'DUPLICATE_FIELD',
                answer.formFieldId
            );
        }
        seenFieldIds.add(answer.formFieldId);

        if (!fieldMap.has(answer.formFieldId)) {
            throw new SubmissionValidationError(
                `Field '${answer.formFieldId}' does not belong to this form`,
                'UNKNOWN_FIELD',
                answer.formFieldId
            );
        }
    }

    // 4. Required fields check
    const answerMap = new Map<string, string>();
    for (const answer of submittedAnswers) {
        answerMap.set(answer.formFieldId, answer.value);
    }

    for (const field of formFields) {
        if (field.isRequired) {
            const rawVal = answerMap.get(field.id);
            if (rawVal === undefined || rawVal === null) {
                throw new SubmissionValidationError(
                    `Missing required answer for field: ${field.label}`,
                    'MISSING_REQUIRED_FIELD',
                    field.id
                );
            }
            if (typeof rawVal === 'string' && rawVal.trim().length === 0) {
                throw new SubmissionValidationError(
                    `Required field '${field.label}' cannot be empty`,
                    'EMPTY_REQUIRED_FIELD',
                    field.id
                );
            }
        }
    }

    // 5. Type-specific validation and normalization
    const validatedAnswers: SubmittedAnswer[] = [];
    for (const answer of submittedAnswers) {
        const field = fieldMap.get(answer.formFieldId)!;
        const validatedValue = validateAnswerForField(field, answer.value);

        // If an optional answer is non-empty, persist it; empty optional answers are safely omitted
        // Attach snapshot of field type to preserve privacy across future field modifications or deletions
        if (validatedValue !== null) {
            validatedAnswers.push({
                formFieldId: field.id,
                value: validatedValue,
                type: field.type,
            });
        }
    }

    // 6. Ensure at least one valid answer remains
    if (validatedAnswers.length === 0) {
        throw new SubmissionValidationError(
            'At least one non-empty answer is required to submit this form',
            'EMPTY_SUBMISSION'
        );
    }

    return validatedAnswers;
}
