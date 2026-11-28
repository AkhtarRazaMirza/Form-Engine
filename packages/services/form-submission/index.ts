import { db, eq, desc } from '@repo/database';
import { formSubmissionTable } from '@repo/database/models/form-submission';
import { formFieldsTable } from '@repo/database/models/form-field';
import { logger } from '@repo/logger';
import {
    type SubmitFormInputType,
    submitFormInput,
    type GetFormSubmissionsInputType,
    getFormSubmissionsInput,
    SUBMISSION_LIMITS,
    SubmissionValidationError,
} from './model';
import { validateSubmissionAnswers } from './validation';
import FormService from '../form';

class FormSubmissionService {
    private formService: FormService;

    constructor(formService: FormService = new FormService()) {
        this.formService = formService;
    }

    /**
     * Submits and validates form answers with authoritative server-side validation.
     *
     * Validates:
     * - Form existence and published status.
     * - Maximum answer count and maximum payload size.
     * - Field ownership (every field ID belongs to this form).
     * - Required field completeness.
     * - Type-specific rules (text length, numeric validity, email format, yes/no values, password constraints).
     * - Duplicate answer rejection.
     * - Zero sensitive data logged.
     */
    public async submitForm(payload: SubmitFormInputType, rawPayloadString?: string) {
        // 1. Zod schema validation for basic types and boundaries
        const { formId, values } = await submitFormInput.parseAsync(payload);

        // 2. Authoritative payload size check using exact UTF-8 byte accounting
        const serializedPayload = rawPayloadString ?? JSON.stringify(payload);
        const payloadBytes = Buffer.byteLength(serializedPayload, 'utf8');

        if (payloadBytes > SUBMISSION_LIMITS.MAX_PAYLOAD_BYTES) {
            throw new SubmissionValidationError(
                `Submission payload exceeds size limit of ${Math.round(SUBMISSION_LIMITS.MAX_PAYLOAD_BYTES / 1024)}KB`,
                'PAYLOAD_TOO_LARGE'
            );
        }

        // 3. Form existence and status check
        const form = await this.formService.getFormById({ formId });
        if (!form) {
            throw new SubmissionValidationError('This form does not exist', 'FORM_NOT_FOUND');
        }

        if (form.status !== 'PUBLISHED') {
            throw new SubmissionValidationError('This form is not accepting responses', 'FORM_NOT_PUBLISHED');
        }

        // 4. Authoritative answer validation against form schema
        const sanitizedValues = validateSubmissionAnswers(form.fields, values, payloadBytes);

        // 5. Database persistence
        const result = await db
            .insert(formSubmissionTable)
            .values({ formId, values: sanitizedValues })
            .returning({ id: formSubmissionTable.id });

        if (!result || result.length === 0 || !result[0]?.id) {
            throw new Error('Something went wrong while saving your submission');
        }

        // 6. Security-conscious diagnostic logging (NEVER logs sensitive answer contents)
        logger.info('Form submission successfully recorded', {
            formId,
            submissionId: result[0].id,
            answerCount: sanitizedValues.length,
        });

        return { id: result[0].id };
    }

    /**
     * Retrieves form submissions for authenticated form owners.
     *
     * Data Privacy:
     * PASSWORD-type answers are strictly masked before returning over the network,
     * ensuring sensitive secrets are never leaked in API responses.
     */
    public async getFormSubmissions(payload: GetFormSubmissionsInputType) {
        const { formId } = await getFormSubmissionsInput.parseAsync(payload);

        // Fetch submissions
        const submissions = await db
            .select({
                id: formSubmissionTable.id,
                values: formSubmissionTable.values,
                createdAt: formSubmissionTable.createdAt,
            })
            .from(formSubmissionTable)
            .where(eq(formSubmissionTable.formId, formId))
            .orderBy(desc(formSubmissionTable.createdAt));

        // Fetch form fields to identify current field types
        const fields = await db
            .select({
                id: formFieldsTable.id,
                type: formFieldsTable.type,
            })
            .from(formFieldsTable)
            .where(eq(formFieldsTable.formId, formId));

        const fieldMap = new Map(fields.map((f) => [f.id, f]));
        const confirmedSafeTypes = new Set(['TEXT', 'NUMBER', 'EMAIL', 'YES_NO']);

        // Fail-closed policy for legacy and sensitive answers:
        // An answer is safe to display IF AND ONLY IF:
        // 1. It has an explicit, valid non-sensitive submission-time snapshot (TEXT, NUMBER, EMAIL, YES_NO).
        // 2. AND the current field (if present) is NOT PASSWORD.
        // If a snapshot is missing, invalid, or PASSWORD, or the field is PASSWORD, mask it.
        return submissions.map((submission) => ({
            id: submission.id,
            createdAt: submission.createdAt,
            values: (submission.values ?? []).map((item) => {
                const field = fieldMap.get(item.formFieldId);
                const isSafe =
                    Boolean(item.type && confirmedSafeTypes.has(item.type)) &&
                    field?.type !== 'PASSWORD';

                if (!isSafe) {
                    return {
                        formFieldId: item.formFieldId,
                        value: '••••••••',
                        type: item.type ?? 'PASSWORD',
                    };
                }
                return {
                    formFieldId: item.formFieldId,
                    value: item.value,
                    type: item.type,
                };
            }),
        }));
    }
}

export default FormSubmissionService;
export { SubmissionValidationError };
