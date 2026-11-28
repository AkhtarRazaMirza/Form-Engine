import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { getSafeErrorMetadata } from "@repo/logger";
import { userService } from "../../services";
import { authenticatedProcedure, publicProcedure, router } from "../../trpc";
import { clearAuthenticationCookie, getAuthenticationCookie, setAuthenticationCookie } from "../../utils/cookie";
import { generatePath } from "../../utils/path-generator";
import { createUserWithEmailAndPasswordInputModel, createUserWithEmailAndPasswordOutputModel, getLoggedInUserInfoInputModel, getLoggedInUserInfoOutputModel, signInUserWithEmailAndPasswordInputModel, signInUserWithEmailAndPasswordOutputModel, updateProfileInputModel, updateProfileOutputModel } from "./model";

const TAGS = ["Authentication"];
const getPath = generatePath("/authentication");

/** Mask email address for logging without leaking sensitive personal identifiers */
function sanitizeEmailForLog(email: string): string {
  const parts = email.split("@");
  if (parts.length !== 2) return "***";
  const [local, domain] = parts;
  const masked = local!.length <= 2 ? "*".repeat(local!.length) : `${local![0]}***${local![local!.length - 1]}`;
  return `${masked}@${domain}`;
}

export const DUPLICATE_EMAIL_ERROR_MESSAGE = "An account with this email already exists." as const;
export const GENERIC_REGISTRATION_ERROR_MESSAGE = "An unexpected error occurred during registration. Please try again." as const;
export const USERS_EMAIL_UNIQUE_CONSTRAINT = "users_email_unique" as const;

/**
 * Normalizes email address for consistent comparison (trims whitespace, lowercases).
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Validates whether an error represents an authentic duplicate-email conflict
 * for the SPECIFIC email address supplied in the registration request.
 *
 * Requirements:
 * 1. Mismatched email addresses must NOT be classified as conflict.
 * 2. Arbitrary messages containing 'already exists' must NOT be classified as conflict.
 * 3. PostgreSQL 23505 errors are ONLY accepted when the violated constraint is
 *    the exact known `users_email_unique` constraint. Arbitrary detail strings or
 *    unrelated constraints must NOT be trusted.
 */
export function isDuplicateEmailConflict(error: unknown, registrationEmail: string): boolean {
  if (!error || typeof registrationEmail !== "string") return false;

  const normalizedTarget = normalizeEmail(registrationEmail);

  // 1. Exact typed pattern from UserService: `user with email <email> already exists`
  if (error instanceof Error) {
    const match = error.message.match(/^user with email (.+) already exists$/i);
    if (match && match[1]) {
      const errorEmail = match[1].trim();
      return normalizeEmail(errorEmail) === normalizedTarget;
    }
  }

  // 2. Explicitly approved existing CONFLICT TRPCError
  if (error instanceof TRPCError && error.code === "CONFLICT" && error.message === DUPLICATE_EMAIL_ERROR_MESSAGE) {
    return true;
  }

  // 3. PostgreSQL unique constraint violation: strictly verify constraint name
  if (typeof error === "object" && error !== null) {
    const errObj = error as Record<string, unknown>;
    const code = String(errObj.code ?? "");
    const constraint = String(errObj.constraint ?? "");

    // ONLY trust code 23505 when the constraint matches the exact known users email unique constraint
    if (code === "23505" && constraint === USERS_EMAIL_UNIQUE_CONSTRAINT) {
      return true;
    }
  }

  return false;
}

export const authRouter = router({
  createUserWithEmailAndPassword: publicProcedure.meta({
    openapi: {
      method: 'POST',
      path: getPath('/createUserWithEmailAndPassword'),
      tags: TAGS
    }
  })
    .input(createUserWithEmailAndPasswordInputModel)
    .output(createUserWithEmailAndPasswordOutputModel)
    .mutation(async ({ input, ctx }) => {
      const { fullName, email, password } = input

      try {
        const { id, token } = await userService.createUserWithEmailAndPassword({
          fullName, email, password
        })

        setAuthenticationCookie(ctx, token)

        return {
          id
        }
      } catch (error: unknown) {
        // Only explicitly approved duplicate-email business errors are preserved
        if (isDuplicateEmailConflict(error, email)) {
          console.warn("[Auth] Registration conflict for existing account", {
            event: "registration_duplicate_email",
            email: sanitizeEmailForLog(email),
          });

          throw new TRPCError({
            code: "CONFLICT",
            message: DUPLICATE_EMAIL_ERROR_MESSAGE,
          });
        }

        // All other unexpected errors (including unexpected TRPCError instances, SQL errors, connection failures)
        // are converted into a sanitized INTERNAL_SERVER_ERROR.
        const { errorName, errorCode } = getSafeErrorMetadata(error);

        console.error("[Auth] Registration failed due to internal error", {
          event: "registration_failure",
          email: sanitizeEmailForLog(email),
          errorName,
          errorCode,
          // Never log passwords, password hashes, salts, raw SQL queries, or connection strings
        });

        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: GENERIC_REGISTRATION_ERROR_MESSAGE,
        });
      }
    }),

  signInUserWithEmailAndPassword: publicProcedure.meta({
    openapi: {
      method: 'POST',
      path: getPath('/signInUserWithEmailAndPassword'),
      tags: TAGS
    }
  })
    .input(signInUserWithEmailAndPasswordInputModel)
    .output(signInUserWithEmailAndPasswordOutputModel)
    .mutation(async ({ input, ctx }) => {
      const { email, password } = input

      try {
        const { id, token } = await userService.signInUserWithEmailAndPassword({
          email, password
        })

        setAuthenticationCookie(ctx, token)

        return {
          id
        }
      } catch (err) {
        if (err instanceof Error && err.message === "Invalid email address or password") {
          throw new TRPCError({
            code: "UNAUTHORIZED",
            message: err.message,
          })
        }
        throw err
      }
    }),

  getLoggedInUserInfo: authenticatedProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: getPath('/getLoggedInUserInfo'),
        tags: TAGS,
        protect: true
      }
    })
    .input(getLoggedInUserInfoInputModel)
    .output(getLoggedInUserInfoOutputModel)
    .query(async ({ ctx }) => {

      const { id, email, fullName, profileImageUrl } = await userService.getUserInfoById(ctx.user.id)

      return {
        id,
        email,
        fullName,
        profileImageUrl
      }
    }),

  signOut: publicProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: getPath('/signOut'),
        tags: TAGS,
      }
    })
    .input(z.object({}).optional())
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ ctx }) => {
      clearAuthenticationCookie(ctx)
      return { success: true }
    }),

  updateProfile: authenticatedProcedure
    .meta({
      openapi: {
        method: 'POST',
        path: getPath('/updateProfile'),
        tags: TAGS,
        protect: true
      }
    })
    .input(updateProfileInputModel)
    .output(updateProfileOutputModel)
    .mutation(async ({ input, ctx }) => {
      return userService.updateProfile({ id: ctx.user.id, fullName: input.fullName })
    }),
});
