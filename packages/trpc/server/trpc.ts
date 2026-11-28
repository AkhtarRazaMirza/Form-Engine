import { initTRPC, TRPCError } from "@trpc/server";
import { OpenApiMeta } from "trpc-to-openapi";
import {
  getRuntimeNodeEnv,
  isDevelopmentRuntime,
  runWithRuntimeNodeEnv,
} from "@repo/logger";

import { createContext } from "./context";
import { getAuthenticationCookie } from "./utils/cookie";
import { userService } from "./services";

export const GENERIC_INTERNAL_ERROR_MESSAGE = "Internal server error";

export { getRuntimeNodeEnv, runWithRuntimeNodeEnv };

function extractRetryAfterSeconds(error: TRPCError): number | undefined {
  if (error.code !== "TOO_MANY_REQUESTS") return undefined;
  const cause = error.cause as unknown;
  if (cause && typeof cause === "object" && "retryAfter" in cause) {
    const raw = (cause as { retryAfter?: unknown }).retryAfter;
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return Math.ceil(raw);
    }
  }
  return undefined;
}

export const tRPCContext = initTRPC
  .meta<OpenApiMeta>()
  .context<typeof createContext>()
  .create({
    errorFormatter({ shape, error, ctx }) {
      const isDevelopment = isDevelopmentRuntime(
        ctx?.nodeEnv !== undefined ? { runtimeNodeEnv: ctx.nodeEnv } : undefined,
      );
      const data: typeof shape.data & { retryAfter?: number; stack?: string } = {
        ...shape.data,
      };

      let message = shape.message;
      if (!isDevelopment) {
        delete data.stack;
        if (error.code === "INTERNAL_SERVER_ERROR") {
          message = GENERIC_INTERNAL_ERROR_MESSAGE;
        }
      }

      const retryAfter = extractRetryAfterSeconds(error);
      if (retryAfter !== undefined) {
        data.retryAfter = retryAfter;
      }

      return {
        ...shape,
        message,
        data,
      };
    },
  });

export const router = tRPCContext.router;

export const publicProcedure = tRPCContext.procedure;

export const authenticatedProcedure = tRPCContext.procedure.use(async (options) => {
  const { ctx } = options;

  const userToken = getAuthenticationCookie(ctx);
  if (!userToken) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "User is not logged in",
    });
  }

  try {
    const { id } = await userService.verifyAndDecodeUserToken(userToken);
    return options.next({
      ctx: {
        ...ctx,
        user: { id },
      },
    });
  } catch (error) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Invalid or expired session",
    });
  }
});