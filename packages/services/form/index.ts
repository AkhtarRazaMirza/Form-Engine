import { db, eq, asc, desc, and, isNull, sql } from '@repo/database'
import { formsTable } from '@repo/database/models/form'
import { formFieldsTable } from '@repo/database/models/form-field'
import { formSubmissionTable } from '@repo/database/models/form-submission'
import {
    type CreateFormInputType, createFormInput,
    type ListFormsByUserIdInputType, listFormsByUserIdInput,
    type GetFormByIdInputType, getFormByIdInput,
    type UpdateFormInputType, updateFormInput,
    type DeleteFormInputType, deleteFormInput,
    type DuplicateFormInputType, duplicateFormInput,
    type GetDashboardStatsInputType, getDashboardStatsInput,
    type GetRecentSubmissionsInputType, getRecentSubmissionsInput,
} from './model'

export type FormServiceErrorCode = 'BAD_REQUEST' | 'NOT_FOUND' | 'CONFLICT'

export class FormServiceError extends Error {
    public readonly code: FormServiceErrorCode

    constructor(code: FormServiceErrorCode, message: string) {
        super(message)
        this.name = 'FormServiceError'
        this.code = code
    }
}

function parseExpectedTimestamp(value: Date | string | null): Date | null {
    if (value === null) return null
    return value instanceof Date ? value : new Date(value)
}

/** Most-recently-touched first. `updated_at` is null until a row is first updated. */
const recencyOrder = sql`coalesce(${formsTable.updatedAt}, ${formsTable.createdAt}) desc nulls last`

class FormService {

    public async verifyFormOwnership(formId: string, userId: string): Promise<boolean> {
        const result = await db
            .select({ id: formsTable.id })
            .from(formsTable)
            .where(and(eq(formsTable.id, formId), eq(formsTable.createdBy, userId)))
        return result.length > 0
    }

    public async createForm(payload: CreateFormInputType) {
        const { title, description, createdBy } = await createFormInput.parseAsync(payload)

        const result = await db.insert(formsTable).values({ title, description, createdBy }).returning({
            id: formsTable.id,
        })

        if (!result || result.length === 0 || !result[0]?.id) throw new Error(`Something went wrong while creating the form`)

        return { id: result[0].id }
    }

    public async listFormsByUserId(payload: ListFormsByUserIdInputType) {
        const { userId } = await listFormsByUserIdInput.parseAsync(payload)

        // Two left joins would multiply rows against each other, so both counts
        // are taken over distinct ids rather than raw row counts.
        const forms = await db.select({
            id: formsTable.id,
            title: formsTable.title,
            description: formsTable.description,
            status: formsTable.status,
            createdAt: formsTable.createdAt,
            updatedAt: formsTable.updatedAt,
            fieldCount: sql<number>`count(distinct ${formFieldsTable.id})`.mapWith(Number),
            submissionCount: sql<number>`count(distinct ${formSubmissionTable.id})`.mapWith(Number),
        })
            .from(formsTable)
            .leftJoin(formFieldsTable, eq(formFieldsTable.formId, formsTable.id))
            .leftJoin(formSubmissionTable, eq(formSubmissionTable.formId, formsTable.id))
            .where(eq(formsTable.createdBy, userId))
            .groupBy(formsTable.id)
            .orderBy(recencyOrder)

        return forms
    }

    public async getFormById(payload: GetFormByIdInputType) {
        const { formId } = await getFormByIdInput.parseAsync(payload)

        const rows = await db
            .select({
                id: formsTable.id,
                title: formsTable.title,
                description: formsTable.description,
                status: formsTable.status,
                createdAt: formsTable.createdAt,
                updatedAt: formsTable.updatedAt,
                field: {
                    id: formFieldsTable.id,
                    label: formFieldsTable.label,
                    labelKey: formFieldsTable.labelKey,
                    type: formFieldsTable.type,
                    description: formFieldsTable.description,
                    placeholder: formFieldsTable.placeholder,
                    isRequired: formFieldsTable.isRequired,
                    index: formFieldsTable.index,
                    updatedAt: formFieldsTable.updatedAt,
                },
            })
            .from(formsTable)
            .leftJoin(formFieldsTable, eq(formFieldsTable.formId, formsTable.id))
            .where(eq(formsTable.id, formId))
            .orderBy(asc(formFieldsTable.index))

        if (rows.length === 0) return null

        const { id, title, description, status, createdAt, updatedAt } = rows[0]!
        const fields = rows
            .filter((r): r is typeof r & { field: NonNullable<typeof r.field> } => Boolean(r.field && r.field.id))
            .map(r => r.field)

        return { id, title, description, status, createdAt, updatedAt, fields }
    }

    public async updateForm(payload: UpdateFormInputType) {
        const { formId, expectedUpdatedAt, ...updates } = await updateFormInput.parseAsync(payload)

        const patch: Partial<typeof formsTable.$inferInsert> = {}
        if (updates.title !== undefined) patch.title = updates.title
        if (updates.description !== undefined) patch.description = updates.description
        if (updates.status !== undefined) patch.status = updates.status

        if (Object.keys(patch).length === 0) {
            throw new FormServiceError('BAD_REQUEST', 'No fields provided to update')
        }

        const expectedDate = expectedUpdatedAt !== undefined
            ? parseExpectedTimestamp(expectedUpdatedAt)
            : undefined

        patch.updatedAt = new Date(
            Math.max(Date.now(), expectedDate ? expectedDate.getTime() + 1 : 0)
        )

        const whereClause = expectedDate === undefined
            ? eq(formsTable.id, formId)
            : expectedDate === null
                ? and(eq(formsTable.id, formId), isNull(formsTable.updatedAt))
                : and(eq(formsTable.id, formId), eq(formsTable.updatedAt, expectedDate))

        const result = await db
            .update(formsTable)
            .set(patch)
            .where(whereClause)
            .returning({ id: formsTable.id, updatedAt: formsTable.updatedAt })

        if (!result || result.length === 0) {
            if (expectedDate !== undefined) {
                const exists = await db
                    .select({ id: formsTable.id })
                    .from(formsTable)
                    .where(eq(formsTable.id, formId))
                if (exists.length > 0) {
                    throw new FormServiceError(
                        'CONFLICT',
                        'This form was modified elsewhere. Refresh to load the latest version.'
                    )
                }
            }
            throw new FormServiceError('NOT_FOUND', `Form with ID ${formId} does not exist`)
        }

        return { id: result[0]!.id, updatedAt: result[0]!.updatedAt }
    }

    public async deleteForm(payload: DeleteFormInputType) {
        const { formId } = await deleteFormInput.parseAsync(payload)

        // Foreign keys are ON DELETE NO ACTION, so children must go first.
        return await db.transaction(async (tx) => {
            await tx.delete(formSubmissionTable).where(eq(formSubmissionTable.formId, formId))
            await tx.delete(formFieldsTable).where(eq(formFieldsTable.formId, formId))

            const result = await tx
                .delete(formsTable)
                .where(eq(formsTable.id, formId))
                .returning({ id: formsTable.id })

            if (!result || result.length === 0) throw new FormServiceError('NOT_FOUND', `Form with ID ${formId} does not exist`)

            return { id: result[0]!.id }
        })
    }

    public async duplicateForm(payload: DuplicateFormInputType) {
        const { formId, createdBy } = await duplicateFormInput.parseAsync(payload)

        const source = await this.getFormById({ formId })
        if (!source) throw new FormServiceError('NOT_FOUND', `Form with ID ${formId} does not exist`)

        // `title` is varchar(55); keep the suffix from overflowing the column.
        const suffix = ' (copy)'
        const title = `${source.title.slice(0, 55 - suffix.length)}${suffix}`

        return await db.transaction(async (tx) => {
            const inserted = await tx
                .insert(formsTable)
                .values({ title, description: source.description, createdBy, status: 'DRAFT' })
                .returning({ id: formsTable.id })

            const newFormId = inserted[0]?.id
            if (!newFormId) throw new Error(`Something went wrong while duplicating the form`)

            if (source.fields.length > 0) {
                await tx.insert(formFieldsTable).values(
                    source.fields.map(field => ({
                        label: field.label,
                        labelKey: field.labelKey,
                        type: field.type,
                        description: field.description,
                        placeholder: field.placeholder,
                        isRequired: field.isRequired,
                        index: field.index,
                        formId: newFormId,
                    }))
                )
            }

            return { id: newFormId }
        })
    }

    public async getDashboardStats(payload: GetDashboardStatsInputType) {
        const { userId } = await getDashboardStatsInput.parseAsync(payload)

        const [formTotals] = await db
            .select({ totalForms: sql<number>`count(*)`.mapWith(Number) })
            .from(formsTable)
            .where(eq(formsTable.createdBy, userId))

        const [responseTotals] = await db
            .select({
                totalResponses: sql<number>`count(*)`.mapWith(Number),
                responsesLast7Days: sql<number>`count(*) filter (where ${formSubmissionTable.createdAt} >= now() - interval '7 days')`.mapWith(Number),
                responsesPrev7Days: sql<number>`count(*) filter (where ${formSubmissionTable.createdAt} >= now() - interval '14 days' and ${formSubmissionTable.createdAt} < now() - interval '7 days')`.mapWith(Number),
            })
            .from(formSubmissionTable)
            .innerJoin(formsTable, eq(formsTable.id, formSubmissionTable.formId))
            .where(eq(formsTable.createdBy, userId))

        // One row per day for the last 14 days, including days with no responses.
        // Submissions are aggregated first so the day series joins against at most
        // one row per day rather than against every form the user owns.
        const dailyCounts = await db.execute(sql`
            with daily as (
                select
                    date_trunc('day', ${formSubmissionTable.createdAt}) as day,
                    count(*)::int as count
                from ${formSubmissionTable}
                inner join ${formsTable} on ${formsTable.id} = ${formSubmissionTable.formId}
                where ${formsTable.createdBy} = ${userId}
                group by 1
            )
            select
                to_char(series.day, 'YYYY-MM-DD') as date,
                coalesce(daily.count, 0)::int as count
            from generate_series(
                date_trunc('day', now()) - interval '13 days',
                date_trunc('day', now()),
                interval '1 day'
            ) as series(day)
            left join daily on daily.day = series.day
            order by series.day asc
        `)

        const dailyRows = (dailyCounts as unknown as { rows?: Array<{ date: string; count: number }> }).rows ?? []

        return {
            totalForms: formTotals?.totalForms ?? 0,
            totalResponses: responseTotals?.totalResponses ?? 0,
            responsesLast7Days: responseTotals?.responsesLast7Days ?? 0,
            responsesPrev7Days: responseTotals?.responsesPrev7Days ?? 0,
            dailyCounts: dailyRows.map(row => ({
                date: String(row.date),
                count: Number(row.count),
            })),
        }
    }

    public async getRecentSubmissions(payload: GetRecentSubmissionsInputType) {
        const { userId, limit } = await getRecentSubmissionsInput.parseAsync(payload)

        return await db
            .select({
                id: formSubmissionTable.id,
                formId: formsTable.id,
                formTitle: formsTable.title,
                createdAt: formSubmissionTable.createdAt,
            })
            .from(formSubmissionTable)
            .innerJoin(formsTable, eq(formsTable.id, formSubmissionTable.formId))
            .where(eq(formsTable.createdBy, userId))
            .orderBy(desc(formSubmissionTable.createdAt))
            .limit(limit)
    }

}

export default FormService
