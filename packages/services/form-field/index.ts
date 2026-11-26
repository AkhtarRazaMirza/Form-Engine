import { db, eq, max, asc, and, isNull } from '@repo/database'
import { formFieldsTable } from '@repo/database/models/form-field'
import { formsTable } from '@repo/database/models/form'
import { formSubmissionTable } from '@repo/database/models/form-submission'
import {
    type CreateFieldInputType, createFieldInput,
    type UpdateFieldInputType, updateFieldInput,
    type DeleteFieldInputType, deleteFieldInput,
    type GetFieldsInputType, getFieldsInput,
    type ReorderFieldsInputType, reorderFieldsInput,
} from './model'

export type FormFieldServiceErrorCode = 'BAD_REQUEST' | 'NOT_FOUND' | 'CONFLICT'

export class FormFieldServiceError extends Error {
    public readonly code: FormFieldServiceErrorCode

    constructor(code: FormFieldServiceErrorCode, message: string) {
        super(message)
        this.name = 'FormFieldServiceError'
        this.code = code
    }
}

function parseExpectedTimestamp(value: Date | string | null): Date | null {
    if (value === null) return null
    return value instanceof Date ? value : new Date(value)
}

function toLabelKey(label: string): string {
    return label
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '')
}

class FormFieldService {

    public async verifyFieldOwnership(fieldId: string, userId: string): Promise<boolean> {
        const result = await db
            .select({ id: formFieldsTable.id })
            .from(formFieldsTable)
            .innerJoin(formsTable, eq(formsTable.id, formFieldsTable.formId))
            .where(and(eq(formFieldsTable.id, fieldId), eq(formsTable.createdBy, userId)))
        return result.length > 0
    }

    private async advanceParentFormVersion(
        tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
        formId: string,
        expectedDate?: Date | null
    ): Promise<Date> {
        let nextFormUpdatedAt: Date
        let whereFormClause

        if (expectedDate !== undefined) {
            nextFormUpdatedAt = new Date(
                Math.max(Date.now(), expectedDate ? expectedDate.getTime() + 1 : 0)
            )
            whereFormClause = expectedDate === null
                ? and(eq(formsTable.id, formId), isNull(formsTable.updatedAt))
                : and(eq(formsTable.id, formId), eq(formsTable.updatedAt, expectedDate))
        } else {
            const baseQuery = tx
                .select({ updatedAt: formsTable.updatedAt })
                .from(formsTable)
                .where(eq(formsTable.id, formId)) as unknown as {
                    for?: (mode: 'update') => Promise<Array<{ updatedAt: Date | null }>>
                } & Promise<Array<{ updatedAt: Date | null }>>

            const existingForm = typeof baseQuery.for === 'function'
                ? await baseQuery.for('update')
                : await baseQuery

            if (existingForm.length === 0) {
                throw new FormFieldServiceError('NOT_FOUND', `Form with ID ${formId} does not exist`)
            }
            const prevMs = existingForm[0]?.updatedAt ? existingForm[0].updatedAt.getTime() : 0
            nextFormUpdatedAt = new Date(Math.max(Date.now(), prevMs + 1))
            whereFormClause = eq(formsTable.id, formId)
        }

        const formUpdate = await tx
            .update(formsTable)
            .set({ updatedAt: nextFormUpdatedAt })
            .where(whereFormClause)
            .returning({ id: formsTable.id, updatedAt: formsTable.updatedAt })

        if (!formUpdate || formUpdate.length === 0) {
            const exists = await tx
                .select({ id: formsTable.id })
                .from(formsTable)
                .where(eq(formsTable.id, formId))
            if (exists.length > 0) {
                throw new FormFieldServiceError(
                    'CONFLICT',
                    'Field order or form state was modified elsewhere. Refresh to load the latest version.'
                )
            }
            throw new FormFieldServiceError('NOT_FOUND', `Form with ID ${formId} does not exist`)
        }

        return formUpdate[0]!.updatedAt ?? nextFormUpdatedAt
    }

    private async getNextIndex(
        formId: string,
        executor: Pick<typeof db, 'select'> = db
    ): Promise<string> {
        const result = await executor
            .select({ maxIndex: max(formFieldsTable.index) })
            .from(formFieldsTable)
            .where(eq(formFieldsTable.formId, formId))

        const current = result[0]?.maxIndex
        const next = current ? parseFloat(current) + 1 : 1
        return next.toFixed(2)
    }

    public async createField(payload: CreateFieldInputType) {
        const { label, type, formId, description, placeholder, isRequired } =
            await createFieldInput.parseAsync(payload)

        const labelKey = toLabelKey(label)

        // Consistent lock ordering (forms -> form_fields) inside a single
        // transaction prevents partial visibility and deadlocks against reorderFields.
        return await db.transaction(async (tx) => {
            const formUpdatedAt = await this.advanceParentFormVersion(tx, formId)
            const index = await this.getNextIndex(formId, tx)

            const result = await tx
                .insert(formFieldsTable)
                .values({
                    label,
                    labelKey,
                    type,
                    formId,
                    description,
                    placeholder,
                    isRequired,
                    index,
                    updatedAt: formUpdatedAt,
                })
                .returning({ id: formFieldsTable.id, updatedAt: formFieldsTable.updatedAt })

            if (!result || result.length === 0 || !result[0]?.id)
                throw new Error(`Something went wrong while creating the field`)

            return {
                id: result[0].id,
                labelKey,
                index,
                updatedAt: result[0].updatedAt,
                formUpdatedAt,
            }
        })
    }

    public async updateField(payload: UpdateFieldInputType) {
        const { fieldId, expectedUpdatedAt, ...updates } = await updateFieldInput.parseAsync(payload)

        // Prevent unsafe PASSWORD to non-PASSWORD mutation if historical submissions exist
        if (updates.type !== undefined && updates.type !== 'PASSWORD') {
            const existing = await db
                .select({ type: formFieldsTable.type, formId: formFieldsTable.formId })
                .from(formFieldsTable)
                .where(eq(formFieldsTable.id, fieldId))

            if (existing.length > 0 && existing[0]?.type === 'PASSWORD' && existing[0]?.formId) {
                const subCount = await db
                    .select({ id: formSubmissionTable.id })
                    .from(formSubmissionTable)
                    .where(eq(formSubmissionTable.formId, existing[0].formId))
                    .limit(1)

                if (subCount.length > 0) {
                    throw new FormFieldServiceError(
                        'BAD_REQUEST',
                        'Cannot change field type from PASSWORD to another type when submissions exist'
                    )
                }
            }
        }

        const patch: Partial<typeof formFieldsTable.$inferInsert> = {}
        if (updates.label !== undefined) patch.label = updates.label
        if (updates.type !== undefined) patch.type = updates.type
        if (updates.description !== undefined) patch.description = updates.description
        if (updates.placeholder !== undefined) patch.placeholder = updates.placeholder
        if (updates.isRequired !== undefined) patch.isRequired = updates.isRequired

        if (Object.keys(patch).length === 0) {
            throw new FormFieldServiceError('BAD_REQUEST', 'No fields provided to update')
        }

        const expectedDate = expectedUpdatedAt !== undefined
            ? parseExpectedTimestamp(expectedUpdatedAt)
            : undefined

        patch.updatedAt = new Date(
            Math.max(Date.now(), expectedDate ? expectedDate.getTime() + 1 : 0)
        )

        const whereClause = expectedDate === undefined
            ? eq(formFieldsTable.id, fieldId)
            : expectedDate === null
                ? and(eq(formFieldsTable.id, fieldId), isNull(formFieldsTable.updatedAt))
                : and(eq(formFieldsTable.id, fieldId), eq(formFieldsTable.updatedAt, expectedDate))

        const result = await db
            .update(formFieldsTable)
            .set(patch)
            .where(whereClause)
            .returning({ id: formFieldsTable.id, updatedAt: formFieldsTable.updatedAt })

        if (!result || result.length === 0) {
            if (expectedDate !== undefined) {
                const exists = await db
                    .select({ id: formFieldsTable.id })
                    .from(formFieldsTable)
                    .where(eq(formFieldsTable.id, fieldId))
                if (exists.length > 0) {
                    throw new FormFieldServiceError(
                        'CONFLICT',
                        'This field was modified elsewhere. Refresh to load the latest version.'
                    )
                }
            }
            throw new FormFieldServiceError('NOT_FOUND', `Field with ID ${fieldId} does not exist`)
        }

        return { id: result[0]!.id, updatedAt: result[0]!.updatedAt }
    }

    public async getFields(payload: GetFieldsInputType) {
        const { formId } = await getFieldsInput.parseAsync(payload)

        return db
            .select({
                id: formFieldsTable.id,
                label: formFieldsTable.label,
                labelKey: formFieldsTable.labelKey,
                type: formFieldsTable.type,
                description: formFieldsTable.description,
                placeholder: formFieldsTable.placeholder,
                isRequired: formFieldsTable.isRequired,
                index: formFieldsTable.index,
                updatedAt: formFieldsTable.updatedAt,
            })
            .from(formFieldsTable)
            .where(eq(formFieldsTable.formId, formId))
            .orderBy(asc(formFieldsTable.index))
    }

    public async deleteField(payload: DeleteFieldInputType) {
        const { fieldId } = await deleteFieldInput.parseAsync(payload)

        // Consistent lock ordering (forms -> form_fields) inside a single
        // transaction prevents partial visibility and AB-BA deadlocks with reorderFields.
        return await db.transaction(async (tx) => {
            const target = await tx
                .select({ id: formFieldsTable.id, formId: formFieldsTable.formId })
                .from(formFieldsTable)
                .where(eq(formFieldsTable.id, fieldId))

            if (!target || target.length === 0) {
                throw new FormFieldServiceError('NOT_FOUND', `Field with ID ${fieldId} does not exist`)
            }

            let formUpdatedAt: Date | null = null
            const parentFormId = target[0]!.formId
            if (parentFormId) {
                formUpdatedAt = await this.advanceParentFormVersion(tx, parentFormId)
            }

            const result = await tx
                .delete(formFieldsTable)
                .where(eq(formFieldsTable.id, fieldId))
                .returning({ id: formFieldsTable.id })

            if (!result || result.length === 0) {
                throw new FormFieldServiceError('NOT_FOUND', `Field with ID ${fieldId} does not exist`)
            }

            return { id: result[0]!.id, formUpdatedAt }
        })
    }

    public async reorderFields(payload: ReorderFieldsInputType) {
        const { formId, orderedFieldIds, expectedUpdatedAt } = await reorderFieldsInput.parseAsync(payload)

        const expectedDate = expectedUpdatedAt !== undefined
            ? parseExpectedTimestamp(expectedUpdatedAt)
            : undefined

        // UNIQUE(form_id, index) means indices cannot be rewritten in place, so
        // every row is parked on a negative index before the final values land.
        // We lock & advance forms.updated_at FIRST inside the same transaction
        // so lock ordering matches createField() and deleteField().
        return await db.transaction(async (tx) => {
            const nextFormUpdatedAt = await this.advanceParentFormVersion(tx, formId, expectedDate)

            const existing = await tx
                .select({ id: formFieldsTable.id })
                .from(formFieldsTable)
                .where(eq(formFieldsTable.formId, formId))

            const existingIds = new Set(existing.map(row => row.id))
            const requestedIds = new Set(orderedFieldIds)

            // A partial list would leave the untouched fields colliding with the new
            // indices, so require an exact permutation of the form's fields.
            if (requestedIds.size !== orderedFieldIds.length)
                throw new FormFieldServiceError('BAD_REQUEST', 'Duplicate field ids in reorder request')

            if (requestedIds.size !== existingIds.size || orderedFieldIds.some(id => !existingIds.has(id)))
                throw new FormFieldServiceError('BAD_REQUEST', 'Reorder request must list every field of the form exactly once')

            for (let i = 0; i < orderedFieldIds.length; i++) {
                await tx
                    .update(formFieldsTable)
                    .set({ index: (-(i + 1)).toFixed(2) })
                    .where(and(eq(formFieldsTable.id, orderedFieldIds[i]!), eq(formFieldsTable.formId, formId)))
            }

            for (let i = 0; i < orderedFieldIds.length; i++) {
                await tx
                    .update(formFieldsTable)
                    .set({ index: (i + 1).toFixed(2), updatedAt: nextFormUpdatedAt })
                    .where(and(eq(formFieldsTable.id, orderedFieldIds[i]!), eq(formFieldsTable.formId, formId)))
            }

            return { ok: true, updatedAt: nextFormUpdatedAt }
        })
    }

}

export default FormFieldService
