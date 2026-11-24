import { z } from 'zod'

export const createFormInputModel = z.object({
    title: z.string().max(55).describe('Title of the form'),
    description: z.string().max(300).optional().describe('Description of the form'),
})

export const createFormOutputModel = z.object({
    id: z.string().describe('ID of the created form'),
})

export const formStatusEnum = z.enum(['DRAFT', 'PUBLISHED'])

export const listFormsOutputModel = z.array(
    z.object({
        id: z.string().describe('ID of the form'),
        title: z.string().describe('Title of the form'),
        description: z.string().nullable().optional().describe('Description of the form'),
        status: formStatusEnum.describe('Publication status'),
        createdAt: z.date().nullable().describe('Creation timestamp'),
        updatedAt: z.date().nullable().describe('Last updated timestamp'),
        fieldCount: z.number().describe('Number of fields on the form'),
        submissionCount: z.number().describe('Number of responses received'),
    })
)

// Form Field models
const fieldTypeEnum = z.enum(['TEXT', 'NUMBER', 'EMAIL', 'YES_NO', 'PASSWORD'])

const formFieldObject = z.object({
    id: z.string().describe('ID of the field'),
    label: z.string().describe('Display label'),
    labelKey: z.string().describe('Immutable slug key'),
    type: fieldTypeEnum,
    description: z.string().nullable().optional(),
    placeholder: z.string().nullable().optional(),
    isRequired: z.boolean(),
    index: z.string().describe('Fractional index for ordering'),
})

export const createFieldInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form'),
    label: z.string().max(100).describe('Display label for the field'),
    type: fieldTypeEnum.describe('Type of the field'),
    description: z.string().optional(),
    placeholder: z.string().optional(),
    isRequired: z.boolean().optional().default(false),
})

export const createFieldOutputModel = z.object({
    id: z.string(),
    labelKey: z.string(),
    index: z.string(),
})

export const updateFieldInputModel = z.object({
    fieldId: z.string().uuid().describe('UUID of the field to update'),
    label: z.string().max(100).optional(),
    type: fieldTypeEnum.optional(),
    description: z.string().nullable().optional(),
    placeholder: z.string().nullable().optional(),
    isRequired: z.boolean().optional(),
})

export const updateFieldOutputModel = z.object({
    id: z.string(),
})

export const deleteFieldInputModel = z.object({
    fieldId: z.string().uuid().describe('UUID of the field to delete'),
})

export const deleteFieldOutputModel = z.object({
    id: z.string(),
})

export const getFieldsInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form'),
})

export const getFieldsOutputModel = z.array(formFieldObject)

export const getFormInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form'),
})

export const getFormOutputModel = z.object({
    id: z.string(),
    title: z.string(),
    description: z.string().nullable().optional(),
    status: formStatusEnum,
    createdAt: z.date().nullable(),
    updatedAt: z.date().nullable(),
    fields: z.array(formFieldObject),
}).nullable()

export const submitFormInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form being submitted'),
    values: z.array(z.object({
        formFieldId: z.string().uuid().describe('UUID of the form field'),
        value: z.string().max(10_000, 'Answer exceeds maximum allowed length of 10000 characters').describe('Answer value for this field'),
        type: z.string().optional().describe('Optional field type snapshot'),
    })).min(1, 'At least one field value is required').max(200, 'Submission contains too many answers (maximum allowed is 200)'),
})

export const submitFormOutputModel = z.object({
    id: z.string().describe('ID of the created submission'),
})

export const getFormSubmissionsInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form'),
})

export const getFormSubmissionsOutputModel = z.array(
    z.object({
        id: z.string(),
        createdAt: z.date().nullable(),
        values: z.array(z.object({
            formFieldId: z.string(),
            value: z.string(),
            type: z.string().optional(),
        })).nullable(),
    })
)

export const updateFormInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form to update'),
    title: z.string().max(55).optional().describe('Updated title'),
    description: z.string().max(300).nullable().optional().describe('Updated description'),
    status: formStatusEnum.optional().describe('Updated publication status'),
})

export const updateFormOutputModel = z.object({
    id: z.string(),
})

export const deleteFormInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form to delete'),
})

export const deleteFormOutputModel = z.object({
    id: z.string(),
})

export const duplicateFormInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form to duplicate'),
})

export const duplicateFormOutputModel = z.object({
    id: z.string().describe('ID of the newly created copy'),
})

export const reorderFieldsInputModel = z.object({
    formId: z.string().uuid().describe('UUID of the form'),
    orderedFieldIds: z.array(z.string().uuid()).min(1).describe('Every field id of the form, in the desired order'),
})

export const reorderFieldsOutputModel = z.object({
    ok: z.boolean(),
})

export const getDashboardStatsOutputModel = z.object({
    totalForms: z.number(),
    totalResponses: z.number(),
    responsesLast7Days: z.number(),
    responsesPrev7Days: z.number(),
    dailyCounts: z.array(z.object({
        date: z.string().describe('YYYY-MM-DD'),
        count: z.number(),
    })),
})

export const getRecentSubmissionsInputModel = z.object({
    limit: z.number().int().min(1).max(50).optional().describe('Maximum rows to return'),
}).optional()

export const getRecentSubmissionsOutputModel = z.array(
    z.object({
        id: z.string(),
        formId: z.string(),
        formTitle: z.string(),
        createdAt: z.date().nullable(),
    })
)
