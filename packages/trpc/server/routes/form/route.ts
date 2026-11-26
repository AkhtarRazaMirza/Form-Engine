import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { authenticatedProcedure, publicProcedure, router } from "../../trpc";
import { generatePath } from "../../utils/path-generator";
import { getAuthenticationCookie } from "../../utils/cookie";
import type { TRPCContext } from "../../context";
import { formService, formFieldService, formSubmissionService, userService } from "../../services";
import { FormServiceError } from "@repo/services/form";
import { FormFieldServiceError } from "@repo/services/form-field";
import { SubmissionValidationError } from "@repo/services/form-submission";
import {
    createFormInputModel, createFormOutputModel, listFormsOutputModel,
    createFieldInputModel, createFieldOutputModel,
    updateFieldInputModel, updateFieldOutputModel,
    deleteFieldInputModel, deleteFieldOutputModel,
    getFieldsInputModel, getFieldsOutputModel,
    getFormInputModel, getFormOutputModel,
    submitFormInputModel, submitFormOutputModel,
    getFormSubmissionsInputModel, getFormSubmissionsOutputModel,
    updateFormInputModel, updateFormOutputModel,
    deleteFormInputModel, deleteFormOutputModel,
    duplicateFormInputModel, duplicateFormOutputModel,
    reorderFieldsInputModel, reorderFieldsOutputModel,
    getDashboardStatsOutputModel,
    getRecentSubmissionsInputModel, getRecentSubmissionsOutputModel,
} from "./model";

const TAGS = ["Form"];
const getPath = generatePath("/form");

/**
 * Resolves the caller's id on a public procedure, where `ctx.user` is never
 * populated. Returns null for anonymous or invalid sessions rather than
 * throwing, so an expired cookie still renders the public form.
 */
async function resolveOptionalViewerId(ctx: TRPCContext): Promise<string | null> {
    const token = getAuthenticationCookie(ctx)
    if (!token) return null

    try {
        const { id } = await userService.verifyAndDecodeUserToken(token)
        return id
    } catch {
        return null
    }
}

function mapMutationError(err: unknown, fallbackMessage: string): never {
    if (err instanceof TRPCError) throw err
    if (err instanceof FormServiceError || err instanceof FormFieldServiceError) {
        throw new TRPCError({ code: err.code, message: err.message })
    }
    const msg = err instanceof Error ? err.message : fallbackMessage
    if (msg.includes('does not exist')) {
        throw new TRPCError({ code: 'NOT_FOUND', message: msg })
    }
    if (
        msg.includes('No fields provided') ||
        msg.includes('Duplicate field ids') ||
        msg.includes('Reorder request') ||
        msg.includes('Cannot change field type from PASSWORD')
    ) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: msg })
    }
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: fallbackMessage })
}

export const formRouter = router({
    createForm: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/createForm'),
            tags: TAGS,
            protect: true
        }
    })
        .input(createFormInputModel)
        .output(createFormOutputModel)
        .mutation(async ({ input, ctx }) => {
            const { title, description } = input

            const { id } = await formService.createForm({
                title,
                description,
                createdBy: ctx.user.id,
            })

            return { id }
        }),

    listForms: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/listForms'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(z.undefined())
        .output(listFormsOutputModel)
        .query(async ({ ctx }) => {
            const forms = await formService.listFormsByUserId({ userId: ctx.user.id })
            return forms
        }),


    getFields: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/getFields'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(getFieldsInputModel)
        .output(getFieldsOutputModel)
        .query(async ({ input, ctx }) => {
            const isOwner = await formService.verifyFormOwnership(input.formId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to access this form" })
            return formFieldService.getFields({ formId: input.formId })
        }),

    createField: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/createField'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(createFieldInputModel)
        .output(createFieldOutputModel)
        .mutation(async ({ input, ctx }) => {
            const isOwner = await formService.verifyFormOwnership(input.formId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to modify this form" })
            try {
                return await formFieldService.createField(input)
            } catch (err) {
                mapMutationError(err, "Failed to create field")
            }
        }),

    updateField: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/updateField'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(updateFieldInputModel)
        .output(updateFieldOutputModel)
        .mutation(async ({ input, ctx }) => {
            const isOwner = await formFieldService.verifyFieldOwnership(input.fieldId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to modify this field" })
            try {
                return await formFieldService.updateField(input)
            } catch (err) {
                mapMutationError(err, "Failed to update field")
            }
        }),

    deleteField: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/deleteField'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(deleteFieldInputModel)
        .output(deleteFieldOutputModel)
        .mutation(async ({ input, ctx }) => {
            const isOwner = await formFieldService.verifyFieldOwnership(input.fieldId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to delete this field" })
            try {
                return await formFieldService.deleteField(input)
            } catch (err) {
                mapMutationError(err, "Failed to delete field")
            }
        }),

    getForm: publicProcedure.meta({
        openapi: {
            method: 'GET',
            path: getPath('/getForm'),
            tags: TAGS,
        }
    })
        .input(getFormInputModel)
        .output(getFormOutputModel)
        .query(async ({ input, ctx }) => {
            const form = await formService.getFormById({ formId: input.formId })
            if (!form) return null

            // Owners always see their own draft in the builder and preview.
            const viewerId = await resolveOptionalViewerId(ctx)
            if (viewerId && await formService.verifyFormOwnership(form.id, viewerId)) return form

            // Otherwise a draft exposes only enough to render a "closed" page —
            // never its field structure.
            if (form.status !== 'PUBLISHED') return { ...form, fields: [] }

            return form
        }),

    submitForm: publicProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/submitForm'),
            tags: TAGS,
        }
    })
        .input(submitFormInputModel)
        .output(submitFormOutputModel)
        .mutation(async ({ input }) => {
            try {
                return await formSubmissionService.submitForm(input)
            } catch (err: unknown) {
                if (err instanceof TRPCError) throw err;
                if (err instanceof SubmissionValidationError) {
                    if (err.code === "FORM_NOT_FOUND") {
                        throw new TRPCError({ code: "NOT_FOUND", message: err.message });
                    }
                    if (err.code === "FORM_NOT_PUBLISHED") {
                        throw new TRPCError({ code: "FORBIDDEN", message: err.message });
                    }
                    if (err.code === "PAYLOAD_TOO_LARGE") {
                        throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: err.message });
                    }
                    throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
                }
                const msg = err instanceof Error ? err.message : "Submission failed";
                if (msg.includes("does not exist")) {
                    throw new TRPCError({ code: "NOT_FOUND", message: msg });
                }
                if (msg.includes("not accepting responses")) {
                    throw new TRPCError({ code: "FORBIDDEN", message: msg });
                }
                throw new TRPCError({
                    code: "INTERNAL_SERVER_ERROR",
                    message: "Something went wrong while saving your submission",
                });
            }
        }),

    getFormSubmissions: authenticatedProcedure.meta({
        openapi: {
            method: 'GET',
            path: getPath('/getFormSubmissions'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(getFormSubmissionsInputModel)
        .output(getFormSubmissionsOutputModel)
        .query(async ({ input, ctx }) => {
            const isOwner = await formService.verifyFormOwnership(input.formId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to view submissions for this form" })
            return formSubmissionService.getFormSubmissions({ formId: input.formId })
        }),

    updateForm: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/updateForm'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(updateFormInputModel)
        .output(updateFormOutputModel)
        .mutation(async ({ input, ctx }) => {
            const isOwner = await formService.verifyFormOwnership(input.formId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to modify this form" })
            try {
                return await formService.updateForm(input)
            } catch (err) {
                mapMutationError(err, "Failed to update form")
            }
        }),

    deleteForm: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/deleteForm'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(deleteFormInputModel)
        .output(deleteFormOutputModel)
        .mutation(async ({ input, ctx }) => {
            const isOwner = await formService.verifyFormOwnership(input.formId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to delete this form" })
            return formService.deleteForm(input)
        }),

    duplicateForm: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/duplicateForm'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(duplicateFormInputModel)
        .output(duplicateFormOutputModel)
        .mutation(async ({ input, ctx }) => {
            const isOwner = await formService.verifyFormOwnership(input.formId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to duplicate this form" })
            return formService.duplicateForm({ formId: input.formId, createdBy: ctx.user.id })
        }),

    reorderFields: authenticatedProcedure.meta({
        openapi: {
            method: 'POST',
            path: getPath('/reorderFields'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(reorderFieldsInputModel)
        .output(reorderFieldsOutputModel)
        .mutation(async ({ input, ctx }) => {
            const isOwner = await formService.verifyFormOwnership(input.formId, ctx.user.id)
            if (!isOwner) throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to modify this form" })
            try {
                return await formFieldService.reorderFields(input)
            } catch (err) {
                mapMutationError(err, "Failed to reorder fields")
            }
        }),

    getDashboardStats: authenticatedProcedure.meta({
        openapi: {
            method: 'GET',
            path: getPath('/getDashboardStats'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(z.undefined())
        .output(getDashboardStatsOutputModel)
        .query(async ({ ctx }) => {
            return formService.getDashboardStats({ userId: ctx.user.id })
        }),

    getRecentSubmissions: authenticatedProcedure.meta({
        openapi: {
            method: 'GET',
            path: getPath('/getRecentSubmissions'),
            tags: TAGS,
            protect: true,
        }
    })
        .input(getRecentSubmissionsInputModel)
        .output(getRecentSubmissionsOutputModel)
        .query(async ({ input, ctx }) => {
            return formService.getRecentSubmissions({ userId: ctx.user.id, limit: input?.limit ?? 8 })
        }),
})
