import { router } from "./trpc";

import { authRouter } from "./routes/auth/route";
import { formRouter } from './routes/form/route';
import { userService } from "./services";

export const serverRouter = router({
  auth: authRouter,
  form: formRouter
});

export async function verifyAuthenticationToken(token: string): Promise<{ id: string } | null> {
  try {
    return await userService.verifyAndDecodeUserToken(token);
  } catch {
    return null;
  }
}

export { createContext } from "./context";
export {
  GENERIC_INTERNAL_ERROR_MESSAGE,
  getRuntimeNodeEnv,
  runWithRuntimeNodeEnv,
} from "./trpc";
export { AUTHENTICATION_COOKIE_NAME } from "./utils/cookie";
export {
  PostgresRateLimitStore,
  buildRateLimitCheckResult,
  validateCheckInput,
  type PostgresRateLimitStoreOptions,
  type RateLimitCheckInput,
  type RateLimitCheckResult,
  type RateLimitDatabase,
  type RateLimitDbExecutor,
  type RateLimitStore,
} from "@repo/services/rate-limit";
export type ServerRouter = typeof serverRouter;
