import { trpc } from "~/trpc/client";

export const useCreateForm = () => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: createFormAsync,
        mutate: createForm,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status
    } = trpc.form.createForm.useMutation({
        onSuccess: async () => {
            await utils.form.invalidate()
        }
    })

    return {
        createFormAsync,
        createForm,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status
    }
}

export const useListForms = () => {
    const { data: forms, error, isFetched, isFetching, isLoading, status } =
        trpc.form.listForms.useQuery()

    return {
        forms,
        error,
        isFetched,
        isFetching,
        isLoading,
        status
    }
}

export const useGetFields = (formId: string) => {
    const { data: fields, error, isFetched, isFetching, isLoading, status } =
        trpc.form.getFields.useQuery({ formId })

    return {
        fields,
        error,
        isFetched,
        isFetching,
        isLoading,
        status
    }
}

export const useCreateField = (formId: string) => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: createFieldAsync,
        mutate: createField,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status,
    } = trpc.form.createField.useMutation({
        onSuccess: async (data) => {
            if (data.formUpdatedAt !== undefined) {
                utils.form.getForm.setData({ formId }, (current) =>
                    current ? { ...current, updatedAt: data.formUpdatedAt ?? current.updatedAt } : current
                )
            }
            await utils.form.getFields.invalidate({ formId })
        }
    })

    return {
        createFieldAsync,
        createField,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status,
    }
}

export const useUpdateField = (formId: string) => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: updateFieldAsync,
        mutate: updateField,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status,
    } = trpc.form.updateField.useMutation({
        retry: false,
        onSuccess: (data, variables) => {
            utils.form.getFields.setData({ formId }, (current) => {
                if (!current) return current
                return current.map((field) => {
                    if (field.id !== variables.fieldId) return field
                    return {
                        ...field,
                        ...(variables.label !== undefined ? { label: variables.label } : {}),
                        ...(variables.type !== undefined ? { type: variables.type } : {}),
                        ...(variables.description !== undefined ? { description: variables.description } : {}),
                        ...(variables.placeholder !== undefined ? { placeholder: variables.placeholder } : {}),
                        ...(variables.isRequired !== undefined ? { isRequired: variables.isRequired } : {}),
                        ...(data.updatedAt !== undefined ? { updatedAt: data.updatedAt } : {}),
                    }
                })
            })
        }
    })

    return {
        updateFieldAsync,
        updateField,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status,
    }
}

export const useDeleteField = (formId: string) => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: deleteFieldAsync,
        mutate: deleteField,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status,
    } = trpc.form.deleteField.useMutation({
        onSuccess: async (data) => {
            if (data.formUpdatedAt !== undefined && data.formUpdatedAt !== null) {
                utils.form.getForm.setData({ formId }, (current) =>
                    current ? { ...current, updatedAt: data.formUpdatedAt ?? current.updatedAt } : current
                )
            }
            await utils.form.getFields.invalidate({ formId })
        }
    })

    return {
        deleteFieldAsync,
        deleteField,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status,
    }
}

export const useGetForm = (formId: string) => {
    const { data: form, error, isFetched, isFetching, isLoading, status } =
        trpc.form.getForm.useQuery({ formId })

    return {
        form,
        error,
        isFetched,
        isFetching,
        isLoading,
        status,
    }
}

export const useGetFormSubmissions = (formId: string) => {
    const { data: submissions, error, isFetched, isFetching, isLoading, status } =
        trpc.form.getFormSubmissions.useQuery({ formId })

    return {
        submissions,
        error,
        isFetched,
        isFetching,
        isLoading,
        status,
    }
}

export const useSubmitForm = () => {
    const {
        mutateAsync: submitFormAsync,
        mutate: submitForm,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status,
    } = trpc.form.submitForm.useMutation()

    return {
        submitFormAsync,
        submitForm,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status,
    }
}

export const useUpdateForm = (formId: string) => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: updateFormAsync,
        mutate: updateForm,
        error,
        isError,
        isPending,
        isSuccess,
        status,
    } = trpc.form.updateForm.useMutation({
        retry: false,
        onSuccess: async (data, variables) => {
            utils.form.getForm.setData({ formId }, (current) => {
                if (!current) return current
                return {
                    ...current,
                    ...(variables.title !== undefined ? { title: variables.title } : {}),
                    ...(variables.description !== undefined ? { description: variables.description } : {}),
                    ...(variables.status !== undefined ? { status: variables.status } : {}),
                    ...(data.updatedAt !== undefined ? { updatedAt: data.updatedAt } : {}),
                }
            })
            await Promise.all([
                utils.form.listForms.invalidate(),
                utils.form.getDashboardStats.invalidate(),
            ])
        }
    })

    return {
        updateFormAsync,
        updateForm,
        error,
        isError,
        isPending,
        isSuccess,
        status,
    }
}

export const useDeleteForm = () => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: deleteFormAsync,
        mutate: deleteForm,
        error,
        isError,
        isPending,
        isSuccess,
        status,
    } = trpc.form.deleteForm.useMutation({
        onSuccess: async () => {
            await utils.form.invalidate()
        }
    })

    return {
        deleteFormAsync,
        deleteForm,
        error,
        isError,
        isPending,
        isSuccess,
        status,
    }
}

export const useDuplicateForm = () => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: duplicateFormAsync,
        mutate: duplicateForm,
        error,
        isError,
        isPending,
        isSuccess,
        status,
    } = trpc.form.duplicateForm.useMutation({
        onSuccess: async () => {
            await utils.form.invalidate()
        }
    })

    return {
        duplicateFormAsync,
        duplicateForm,
        error,
        isError,
        isPending,
        isSuccess,
        status,
    }
}

export const useReorderFields = (formId: string) => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: reorderFieldsAsync,
        mutate: reorderFields,
        error,
        isError,
        isPending,
        status,
    } = trpc.form.reorderFields.useMutation({
        retry: false,
        onSuccess: (data, variables) => {
            if (data.updatedAt !== undefined) {
                utils.form.getForm.setData({ formId }, (current) =>
                    current ? { ...current, updatedAt: data.updatedAt ?? current.updatedAt } : current
                )
            }
            utils.form.getFields.setData({ formId }, (current) => {
                if (!current) return current
                const byId = new Map(current.map((field) => [field.id, field]))
                return variables.orderedFieldIds
                    .map((id, idx) => {
                        const field = byId.get(id)
                        return field
                            ? {
                                ...field,
                                index: (idx + 1).toFixed(2),
                                ...(data.updatedAt !== undefined ? { updatedAt: data.updatedAt } : {}),
                            }
                            : null
                    })
                    .filter((field): field is NonNullable<typeof field> => field !== null)
            })
        }
    })

    return {
        reorderFieldsAsync,
        reorderFields,
        error,
        isError,
        isPending,
        status,
    }
}

export const useDashboardStats = () => {
    const { data: stats, error, isFetched, isFetching, isLoading, status } =
        trpc.form.getDashboardStats.useQuery()

    return {
        stats,
        error,
        isFetched,
        isFetching,
        isLoading,
        status,
    }
}

export const useRecentSubmissions = (limit = 8) => {
    const { data: recent, error, isFetched, isFetching, isLoading, status } =
        trpc.form.getRecentSubmissions.useQuery({ limit })

    return {
        recent,
        error,
        isFetched,
        isFetching,
        isLoading,
        status,
    }
}
