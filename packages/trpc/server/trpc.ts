import { initTRPC, TRPCError } from "@trpc/server";
import { OpenApiMeta } from "trpc-to-openapi";

import { createContext } from "./context";
import { getAuthenticationCookie } from "./utils/cookie";
import { userService } from "./services";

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
      const effectiveNodeEnv = ctx?.nodeEnv ?? process.env.NODE_ENV;
      const isDevelopment = effectiveNodeEnv === "development";
      const data: typeof shape.data & { retryAfter?: number; stack?: string } = {
        ...shape.data,
      };

      if (!isDevelopment) {
        delete data.stack;
      }

      const retryAfter = extractRetryAfterSeconds(error);
      if (retryAfter !== undefined) {
        data.retryAfter = retryAfter;
      }

      return {
        ...shape,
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