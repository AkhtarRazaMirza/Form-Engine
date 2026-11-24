import { db, eq, max, asc, and } from '@repo/database'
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

    private async getNextIndex(formId: string): Promise<string> {
        const result = await db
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
        const index = await this.getNextIndex(formId)

        const result = await db
            .insert(formFieldsTable)
            .values({ label, labelKey, type, formId, description, placeholder, isRequired, index })
            .returning({ id: formFieldsTable.id })

        if (!result || result.length === 0 || !result[0]?.id)
            throw new Error(`Something went wrong while creating the field`)

        return { id: result[0].id, labelKey, index }
    }

    public async updateField(payload: UpdateFieldInputType) {
        const { fieldId, ...updates } = await updateFieldInput.parseAsync(payload)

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
                    throw new Error('Cannot change field type from PASSWORD to another type when submissions exist')
                }
            }
        }

        const patch: Partial<typeof formFieldsTable.$inferInsert> = {}
        if (updates.label !== undefined) patch.label = updates.label
        if (updates.type !== undefined) patch.type = updates.type
        if ('description' in updates) patch.description = updates.description ?? null
        if ('placeholder' in updates) patch.placeholder = updates.placeholder ?? null
        if (updates.isRequired !== undefined) patch.isRequired = updates.isRequired

        if (Object.keys(patch).length === 0) throw new Error(`No fields provided to update`)

        const result = await db
            .update(formFieldsTable)
            .set(patch)
            .where(eq(formFieldsTable.id, fieldId))
            .returning({ id: formFieldsTable.id })

        if (!result || result.length === 0) throw new Error(`Field with ID ${fieldId} does not exist`)

        return { id: result[0]!.id }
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
            })
            .from(formFieldsTable)
            .where(eq(formFieldsTable.formId, formId))
            .orderBy(asc(formFieldsTable.index))
    }

    public async deleteField(payload: DeleteFieldInputType) {
        const { fieldId } = await deleteFieldInput.parseAsync(payload)

        const result = await db
            .delete(formFieldsTable)
            .where(eq(formFieldsTable.id, fieldId))
            .returning({ id: formFieldsTable.id })

        if (!result || result.length === 0) throw new Error(`Field with ID ${fieldId} does not exist`)

        return { id: result[0]!.id }
    }

    public async reorderFields(payload: ReorderFieldsInputType) {
        const { formId, orderedFieldIds } = await reorderFieldsInput.parseAsync(payload)

        const existing = await db
            .select({ id: formFieldsTable.id })
            .from(formFieldsTable)
            .where(eq(formFieldsTable.formId, formId))

        const existingIds = new Set(existing.map(row => row.id))
        const requestedIds = new Set(orderedFieldIds)

        // A partial list would leave the untouched fields colliding with the new
        // indices, so require an exact permutation of the form's fields.
        if (requestedIds.size !== orderedFieldIds.length)
            throw new Error(`Duplicate field ids in reorder request`)

        if (requestedIds.size !== existingIds.size || orderedFieldIds.some(id => !existingIds.has(id)))
            throw new Error(`Reorder request must list every field of the form exactly once`)

        // UNIQUE(form_id, index) means indices cannot be rewritten in place, so
        // every row is parked on a negative index before the final values land.
        await db.transaction(async (tx) => {
            for (let i = 0; i < orderedFieldIds.length; i++) {
                await tx
                    .update(formFieldsTable)
                    .set({ index: (-(i + 1)).toFixed(2) })
                    .where(and(eq(formFieldsTable.id, orderedFieldIds[i]!), eq(formFieldsTable.formId, formId)))
            }

            for (let i = 0; i < orderedFieldIds.length; i++) {
                await tx
                    .update(formFieldsTable)
                    .set({ index: (i + 1).toFixed(2) })
                    .where(and(eq(formFieldsTable.id, orderedFieldIds[i]!), eq(formFieldsTable.formId, formId)))
            }
        })

        return { ok: true }
    }

}

export default FormFieldService
