import { z } from 'zod'

/**
 * Authoritative submission payload boundaries to prevent denial-of-service
 * and memory exhaustion while safely accommodating legitimate forms.
 */
export const SUBMISSION_LIMITS = {
    /** Maximum number of answers in a single submission. */
    MAX_ANSWERS_PER_SUBMISSION: 200,
    /** Maximum character length for general text answers. */
    MAX_ANSWER_LENGTH: 10_000,
    /** Maximum character length for email answers (RFC 5321). */
    MAX_EMAIL_LENGTH: 254,
    /** Maximum character length for numeric string representations. */
    MAX_NUMBER_LENGTH: 64,
    /** Maximum character length for binary choice values. */
    MAX_YES_NO_LENGTH: 10,
    /** Maximum character length for password answers. */
    MAX_PASSWORD_LENGTH: 1_000,
    /** Maximum serialized submission payload size in bytes (512 KB). */
    MAX_PAYLOAD_BYTES: 512 * 1024,
} as const

/**
 * Structured validation error returned by the submission validation engine.
 */
export class SubmissionValidationError extends Error {
    public readonly code: string;
    public readonly fieldId?: string;

    constructor(message: string, code = 'VALIDATION_ERROR', fieldId?: string) {
        super(message);
        this.name = 'SubmissionValidationError';
        this.code = code;
        this.fieldId = fieldId;
        Object.setPrototypeOf(this, SubmissionValidationError.prototype);
    }
}

export const submitFormValueItem = z.object({
    formFieldId: z.string().uuid().describe('UUID of the form field'),
    value: z.string()
        .max(SUBMISSION_LIMITS.MAX_ANSWER_LENGTH, `Answer exceeds maximum allowed length of ${SUBMISSION_LIMITS.MAX_ANSWER_LENGTH} characters`)
        .describe('Answer value for this field'),
    type: z.string().optional().describe('Snapshot of field type at submission time'),
})

export const submitFormInput = z.object({
    formId: z.string().uuid().describe('UUID of the form being submitted'),
    values: z.array(submitFormValueItem)
        .min(1, 'At least one field value is required')
        .max(SUBMISSION_LIMITS.MAX_ANSWERS_PER_SUBMISSION, `Submission contains too many answers (maximum allowed is ${SUBMISSION_LIMITS.MAX_ANSWERS_PER_SUBMISSION})`),
})

export type SubmitFormInputType = z.infer<typeof submitFormInput>

export const getFormSubmissionsInput = z.object({
    formId: z.string().uuid().describe('UUID of the form'),
})

export type GetFormSubmissionsInputType = z.infer<typeof getFormSubmissionsInput>
