import { trpc } from "~/trpc/client";

export const useSignup = () => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: createUserWithEmailAndPasswordAsync,
        mutate: createUserWithEmailAndPassword,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status
    } =
        trpc.auth.createUserWithEmailAndPassword.useMutation({
            onSuccess: async () => {
                await utils.auth.getLoggedInUserInfo.invalidate()
            }
        });

    return {
        createUserWithEmailAndPasswordAsync,
        createUserWithEmailAndPassword,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status
    }
}

export const useSignIn = () => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: signInUserWithEmailAndPasswordAsync,
        mutate: signInUserWithEmailAndPassword,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status
    } =
        trpc.auth.signInUserWithEmailAndPassword.useMutation({
            onSuccess: async () => {
                await utils.auth.getLoggedInUserInfo.invalidate()
            }
        });

    return {
        signInUserWithEmailAndPasswordAsync,
        signInUserWithEmailAndPassword,
        error,
        failureCount,
        isError,
        isIdle,
        isSuccess,
        status
    }
}

export const useUser = () => {
    const { data: user, error, isFetched, isFetching, isLoading, status } =
        trpc.auth.getLoggedInUserInfo.useQuery(undefined, {
            // getLoggedInUserInfo is an authenticated procedure: signed out it
            // throws UNAUTHORIZED rather than returning null. Retrying that is
            // just a guaranteed-failing request loop on every public page.
            retry: false,
            refetchOnWindowFocus: false,
        })

    return {
        user,
        error,
        // Signed-out is an expected state here, not a failure to report.
        isSignedOut: !!error,
        isFetched,
        isFetching,
        isLoading,
        status
    }
}

export const useSignOut = () => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: rawSignOutAsync,
        mutate: rawSignOut,
        status
    } = trpc.auth.signOut.useMutation({
        onSuccess: async () => {
            utils.auth.getLoggedInUserInfo.setData(undefined, undefined)
            await utils.auth.getLoggedInUserInfo.invalidate()
        }
    })

    const signOutAsync = (input?: {}) => rawSignOutAsync(input ?? {})
    const signOut = (input?: {}) => rawSignOut(input ?? {})

    return {
        signOutAsync,
        signOut,
        status
    }
}

export const useUpdateProfile = () => {
    const utils = trpc.useUtils()

    const {
        mutateAsync: updateProfileAsync,
        mutate: updateProfile,
        error,
        isError,
        isPending,
        isSuccess,
        status
    } = trpc.auth.updateProfile.useMutation({
        onSuccess: async () => {
            await utils.auth.getLoggedInUserInfo.invalidate()
        }
    })

    return {
        updateProfileAsync,
        updateProfile,
        error,
        isError,
        isPending,
        isSuccess,
        status
    }
}
