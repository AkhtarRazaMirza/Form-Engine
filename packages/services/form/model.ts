import { z } from 'zod'

export const createFormInput = z.object({
    title: z.string().max(55).describe('Title of the form'),
    description: z.string().max(300).optional().describe('Description of the form'),
    createdBy: z.string().uuid().describe('UUID of the user creating the form'),
})

export type CreateFormInputType = z.infer<typeof createFormInput>

export const listFormsByUserIdInput = z.object({
    userId: z.string().uuid().describe('UUID of the user'),
})

export type ListFormsByUserIdInputType = z.infer<typeof listFormsByUserIdInput>

export const getFormByIdInput = z.object({
    formId: z.string().uuid().describe('UUID of the form'),
})

export type GetFormByIdInputType = z.infer<typeof getFormByIdInput>

export const formStatusEnum = z.enum(['DRAFT', 'PUBLISHED'])

export const expectedUpdatedAtSchema = z
    .union([
        z.date(),
        z.string().refine((val) => !Number.isNaN(Date.parse(val)), {
            message: 'Invalid expectedUpdatedAt timestamp',
        }),
    ])
    .nullable()
    .optional()
    .describe('Optional optimistic concurrency timestamp from last known server state')

export const updateFormInput = z.object({
    formId: z.string().uuid().describe('UUID of the form to update'),
    title: z
        .string()
        .max(55)
        .refine((val) => val.trim().length > 0, { message: 'Title cannot be empty' })
        .optional()
        .describe('Updated title'),
    description: z.string().max(300).nullable().optional().describe('Updated description'),
    status: formStatusEnum.optional().describe('Updated publication status'),
    expectedUpdatedAt: expectedUpdatedAtSchema,
})

export type UpdateFormInputType = z.infer<typeof updateFormInput>

export const deleteFormInput = z.object({
    formId: z.string().uuid().describe('UUID of the form to delete'),
})

export type DeleteFormInputType = z.infer<typeof deleteFormInput>

export const duplicateFormInput = z.object({
    formId: z.string().uuid().describe('UUID of the form to duplicate'),
    createdBy: z.string().uuid().describe('UUID of the user owning the copy'),
})

export type DuplicateFormInputType = z.infer<typeof duplicateFormInput>

export const getDashboardStatsInput = z.object({
    userId: z.string().uuid().describe('UUID of the user'),
})

export type GetDashboardStatsInputType = z.infer<typeof getDashboardStatsInput>

export const getRecentSubmissionsInput = z.object({
    userId: z.string().uuid().describe('UUID of the user'),
    limit: z.number().int().min(1).max(50).optional().default(8).describe('Maximum rows to return'),
})

export type GetRecentSubmissionsInputType = z.infer<typeof getRecentSubmissionsInput>
