import type { NextFunction, Request, RequestHandler, Response } from "express";
import { TRPCError, getErrorShape } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { getSafeErrorMetadata, logger } from "@repo/logger";
import {
  AUTHENTICATION_COOKIE_NAME,
  serverRouter,
  verifyAuthenticationToken,
} from "@repo/trpc/server";
import type { ApiEnv } from "../env";
import {
  RateLimitKeyBuilder,
  canonicalizeEmail,
  canonicalizeFormId,
  canonicalizeIp,
  canonicalizeUserId,
  type RateLimitTier,
} from "./keys";
import {
  EXPENSIVE_PROCEDURES,
  buildPolicyConfig,
  inspectCanonicalProcedurePath,
  resolveCanonicalProcedure,
  type RateLimitPolicyConfig,
  type TierLimitPolicy,
} from "./policy";
import {
  MemoryRateLimitStore,
  PostgresRateLimitStore,
  type RateLimitCheckResult,
  type RateLimitStore,
} from "./store";

export { MemoryRateLimitStore, PostgresRateLimitStore, type RateLimitStore };
export { RateLimitKeyBuilder } from "./keys";
export {
  buildPolicyConfig,
  inspectCanonicalProcedurePath,
  resolveCanonicalProcedure,
  type PathResolutionResult,
} from "./policy";

export const RATE_LIMIT_EXCEEDED_MESSAGE = "Too many requests. Please try again later.";
export const RATE_LIMIT_UNAVAILABLE_MESSAGE =
  "Service temporarily unavailable. Please try again shortly.";
export const INVALID_REQUEST_PATH_MESSAGE = "Invalid request path";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RATE_LIMIT_STATE_LOCALS_KEY = "__rateLimitState";

interface RequestRateLimitState {
  verifiedUserId: string | null;
  lowestRemainingResult: RateLimitCheckResult | null;
}

export type RateLimitMount = "trpc" | "api";

export interface RateLimitMiddlewareSet {
  store: RateLimitStore;
  enforce: boolean;
  isProduction: boolean;
  apiGeneralTrpc: RequestHandler;
  apiGeneralOpenApi: RequestHandler;
  specializedTrpc: RequestHandler;
  specializedOpenApi: RequestHandler;
}

export interface CreateRateLimitMiddlewareOptions {
  store?: RateLimitStore;
}

function getOrInitState(res: Response): RequestRateLimitState {
  const existing = res.locals[RATE_LIMIT_STATE_LOCALS_KEY] as RequestRateLimitState | undefined;
  if (existing) return existing;
  const created: RequestRateLimitState = {
    verifiedUserId: null,
    lowestRemainingResult: null,
  };
  res.locals[RATE_LIMIT_STATE_LOCALS_KEY] = created;
  return created;
}

function applyRateLimitHeaders(res: Response, result: RateLimitCheckResult, includeRetryAfter: boolean): void {
  res.setHeader("RateLimit-Limit", String(result.limit));
  res.setHeader("RateLimit-Remaining", String(result.remaining));
  res.setHeader("RateLimit-Reset", String(result.resetAfterSeconds));
  if (includeRetryAfter) {
    res.setHeader("Retry-After", String(result.retryAfterSeconds));
  }
}

function updateLowestRemainingHeader(res: Response, state: RequestRateLimitState, result: RateLimitCheckResult): void {
  if (!state.lowestRemainingResult || result.remaining < state.lowestRemainingResult.remaining) {
    state.lowestRemainingResult = result;
    applyRateLimitHeaders(res, result, false);
  }
}

function sendRateLimitErrorResponse(opts: {
  mount: RateLimitMount;
  req: Request;
  res: Response;
  nodeEnv: string;
  code: "TOO_MANY_REQUESTS" | "SERVICE_UNAVAILABLE" | "BAD_REQUEST";
  procedurePath?: string;
  result?: RateLimitCheckResult;
}): void {
  const { mount, res, nodeEnv, code, procedurePath, result } = opts;
  const message =
    code === "TOO_MANY_REQUESTS"
      ? RATE_LIMIT_EXCEEDED_MESSAGE
      : code === "SERVICE_UNAVAILABLE"
        ? RATE_LIMIT_UNAVAILABLE_MESSAGE
        : INVALID_REQUEST_PATH_MESSAGE;

  const trpcError = new TRPCError({
    code,
    message,
    cause:
      code === "TOO_MANY_REQUESTS" && result
        ? { retryAfter: result.retryAfterSeconds }
        : undefined,
  });

  const httpStatus = getHTTPStatusCodeFromError(trpcError);
  const errorShape = getErrorShape({
    config: serverRouter._def._config,
    error: trpcError,
    type: "unknown",
    path: procedurePath,
    input: undefined,
    ctx: {
      createCookie: () => undefined,
      getCookie: () => undefined,
      clearCookie: () => undefined,
      user: undefined,
      nodeEnv,
    },
  });

  if (code === "TOO_MANY_REQUESTS" && result) {
    applyRateLimitHeaders(res, result, true);
  }

  if (mount === "trpc") {
    res.status(httpStatus).json({ error: errorShape });
    return;
  }

  // Matches trpc-to-openapi's createOpenApiNodeHttpHandler top-level REST error format
  res.status(httpStatus).json({
    ...errorShape,
    message: errorShape?.message ?? trpcError.message,
    code: trpcError.code,
  });
}

async function resolveVerifiedUserId(req: Request): Promise<string | null> {
  const token = req.cookies?.[AUTHENTICATION_COOKIE_NAME];
  if (!token || typeof token !== "string" || token.trim() === "") {
    return null;
  }
  const verified = await verifyAuthenticationToken(token);
  return verified?.id ?? null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Unwraps a tRPC transformer envelope (`{ json: { ... } }` or
 * `{ json: { ... }, meta: { ... } }`) only when all outer keys belong to the envelope.
 */
function unwrapTransformerEnvelope(record: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(record, "json") || !isPlainRecord(record.json)) {
    return record;
  }
  const keys = Object.keys(record);
  const isEnvelope =
    keys.length === 1 ||
    (keys.length === 2 && Object.hasOwn(record, "meta") && isPlainRecord(record.meta));
  return isEnvelope ? record.json : record;
}

/**
 * Extracts procedure input from @trpc/client v11 `httpLink` requests
 * (unbatched JSON body for mutations or `?input=<json>` for queries, including
 * transformer `{ json: ... }` envelopes) as well as OpenAPI REST requests
 * (JSON body or flat query parameters).
 */
export function extractProcedureInput(req: Request): Record<string, unknown> | null {
  if (isPlainRecord(req.body)) {
    return unwrapTransformerEnvelope(req.body);
  }

  const rawQueryInput = req.query?.input;
  if (typeof rawQueryInput === "string" && rawQueryInput.length <= 16_384) {
    try {
      const parsed: unknown = JSON.parse(rawQueryInput);
      if (isPlainRecord(parsed)) {
        return unwrapTransformerEnvelope(parsed);
      }
    } catch {
      if (isPlainRecord(req.query) && Object.keys(req.query).length <= 1) {
        return null;
      }
    }
  }

  if (isPlainRecord(rawQueryInput)) {
    return unwrapTransformerEnvelope(rawQueryInput);
  }

  // Flat OpenAPI query params (e.g. GET /api/form/getForm?formId=...) — do not
  // unwrap `{ json: ... }` here so literal query keys remain intact.
  if (isPlainRecord(req.query) && Object.keys(req.query).length > 0) {
    return req.query as Record<string, unknown>;
  }

  return null;
}

function getOwnInputString(input: Record<string, unknown> | null, key: string): string | null {
  if (!input || !Object.hasOwn(input, key)) {
    return null;
  }
  const value = input[key];
  return typeof value === "string" ? value : null;
}

function createStoreForEnv(env: ApiEnv, options?: CreateRateLimitMiddlewareOptions): RateLimitStore {
  const isProduction = env.NODE_ENV === "production" || env.NODE_ENV === "prod";

  if (options?.store) {
    if (isProduction && options.store.kind === "memory") {
      throw new Error("MemoryRateLimitStore is forbidden in production");
    }
    return options.store;
  }

  if (env.RATE_LIMIT_STORE === "memory") {
    if (isProduction) {
      throw new Error("MemoryRateLimitStore is forbidden in production");
    }
    return new MemoryRateLimitStore();
  }

  return new PostgresRateLimitStore();
}

export function createRateLimitMiddlewares(
  env: ApiEnv,
  options?: CreateRateLimitMiddlewareOptions,
): RateLimitMiddlewareSet {
  const isProduction = env.NODE_ENV === "production" || env.NODE_ENV === "prod";
  const enforce = env.RATE_LIMIT_ENFORCE;
  const store = createStoreForEnv(env, options);
  const policies: RateLimitPolicyConfig = buildPolicyConfig(env);

  if (!enforce) {
    logger.warn("Rate limiting is running in SHADOW (report-only) mode; requests will not be blocked", {
      event: "rate_limit_shadow_mode_active",
      nodeEnv: env.NODE_ENV,
      storeKind: store.kind,
    });
  }

  const keyBuilder = new RateLimitKeyBuilder({
    currentVersion: env.RATE_LIMIT_KEY_VERSION,
    currentSecret: env.RATE_LIMIT_KEY_SECRET,
    previousVersion: env.RATE_LIMIT_KEY_PREVIOUS_VERSION,
    previousSecret: env.RATE_LIMIT_KEY_SECRET_PREVIOUS,
  });

  async function evaluateTier(opts: {
    mount: RateLimitMount;
    req: Request;
    res: Response;
    state: RequestRateLimitState;
    policy: TierLimitPolicy;
    canonicalParts: readonly string[];
    procedurePath?: string;
  }): Promise<"allow" | "responded"> {
    const { mount, req, res, state, policy, canonicalParts, procedurePath } = opts;
    const { bucketKey, previousBucketKey } = keyBuilder.build(policy.tier, canonicalParts);

    let result: RateLimitCheckResult;
    try {
      result = await store.consume({
        bucketKey,
        previousBucketKey,
        limit: policy.limit,
        windowMs: policy.windowMs,
      });
    } catch (err: unknown) {
      const { errorName, errorCode } = getSafeErrorMetadata(err);

      if (!enforce) {
        logger.error("Rate-limit shadow store failure (non-blocking in shadow mode)", {
          event: "rate_limit_shadow_store_error",
          tier: policy.tier,
          mount,
          errorName,
          errorCode,
        });
        return "allow";
      }

      logger.error("Rate-limit store failure, failing closed with 503", {
        event: "rate_limit_store_unavailable",
        tier: policy.tier,
        mount,
        errorName,
        errorCode,
      });

      sendRateLimitErrorResponse({
        mount,
        req,
        res,
        nodeEnv: env.NODE_ENV,
        code: "SERVICE_UNAVAILABLE",
        procedurePath,
      });
      return "responded";
    }

    updateLowestRemainingHeader(res, state, result);

    if (!result.allowed) {
      if (!enforce) {
        logger.warn("Rate-limit shadow threshold exceeded (would block if enforced)", {
          event: "rate_limit_shadow_would_block",
          tier: policy.tier,
          mount,
          procedurePath,
          count: result.count,
          limit: result.limit,
          retryAfterSeconds: result.retryAfterSeconds,
        });
        return "allow";
      }

      logger.warn("Request blocked by rate limit", {
        event: "rate_limit_blocked",
        tier: policy.tier,
        mount,
        procedurePath,
        count: result.count,
        limit: result.limit,
        retryAfterSeconds: result.retryAfterSeconds,
      });

      sendRateLimitErrorResponse({
        mount,
        req,
        res,
        nodeEnv: env.NODE_ENV,
        code: "TOO_MANY_REQUESTS",
        procedurePath,
        result,
      });
      return "responded";
    }

    return "allow";
  }

  function createApiGeneralMiddleware(mount: RateLimitMount): RequestHandler {
    return async (req: Request, res: Response, next: NextFunction) => {
      // OPTIONS preflight is handled by cors(), never count it even if reached.
      if (req.method.toUpperCase() === "OPTIONS") {
        next();
        return;
      }

      const state = getOrInitState(res);
      const verifiedUserId = await resolveVerifiedUserId(req);
      state.verifiedUserId = verifiedUserId;

      const policy = verifiedUserId ? policies.apiGeneralAuth : policies.apiGeneralAnon;
      const canonicalIdentity = verifiedUserId
        ? canonicalizeUserId(verifiedUserId)
        : canonicalizeIp(req.ip);

      const procedurePath = resolveCanonicalProcedure(mount, req.method, req.path) ?? undefined;

      const outcome = await evaluateTier({
        mount,
        req,
        res,
        state,
        policy,
        canonicalParts: [canonicalIdentity],
        procedurePath,
      });

      if (outcome === "allow") {
        next();
      }
    };
  }

  function createSpecializedMiddleware(mount: RateLimitMount): RequestHandler {
    return async (req: Request, res: Response, next: NextFunction) => {
      if (req.method.toUpperCase() === "OPTIONS") {
        next();
        return;
      }

      const pathResolution = inspectCanonicalProcedurePath(mount, req.method, req.path);
      if (pathResolution.status === "malformed") {
        sendRateLimitErrorResponse({
          mount,
          req,
          res,
          nodeEnv: env.NODE_ENV,
          code: "BAD_REQUEST",
        });
        return;
      }

      if (pathResolution.status !== "matched") {
        next();
        return;
      }

      const procedure = pathResolution.procedure;

      const state = getOrInitState(res);
      const clientIp = canonicalizeIp(req.ip);

      const checks: Array<{ policy: TierLimitPolicy; canonicalParts: readonly string[] }> = [];

      if (procedure === "auth.signInUserWithEmailAndPassword") {
        checks.push({
          policy: policies.authLogin,
          canonicalParts: [clientIp],
        });

        if (policies.authLoginPairEnabled) {
          const input = extractProcedureInput(req);
          const rawEmail = getOwnInputString(input, "email");
          if (rawEmail && rawEmail.trim().length > 0 && rawEmail.length <= 320) {
            checks.push({
              policy: policies.authLoginPair,
              canonicalParts: [clientIp, canonicalizeEmail(rawEmail)],
            });
          }
        }
      } else if (procedure === "auth.createUserWithEmailAndPassword") {
        checks.push({
          policy: policies.authWriteStrict,
          canonicalParts: [clientIp],
        });
      } else if (procedure === "form.submitForm") {
        checks.push({
          policy: policies.publicSubmitGlobal,
          canonicalParts: [clientIp],
        });

        const input = extractProcedureInput(req);
        const rawFormId = getOwnInputString(input, "formId");
        if (rawFormId && UUID_REGEX.test(rawFormId.trim())) {
          checks.push({
            policy: policies.publicSubmitPerForm,
            canonicalParts: [clientIp, canonicalizeFormId(rawFormId)],
          });
        }
      } else if (procedure === "form.getForm") {
        const verifiedUserId = state.verifiedUserId;
        checks.push({
          policy: verifiedUserId ? policies.publicReadAuth : policies.publicReadAnon,
          canonicalParts: [verifiedUserId ? canonicalizeUserId(verifiedUserId) : clientIp],
        });
      } else if (EXPENSIVE_PROCEDURES.has(procedure)) {
        const verifiedUserId = state.verifiedUserId;
        checks.push({
          policy: policies.expensiveOps,
          canonicalParts: [verifiedUserId ? canonicalizeUserId(verifiedUserId) : clientIp],
        });
      }

      for (const check of checks) {
        const outcome = await evaluateTier({
          mount,
          req,
          res,
          state,
          policy: check.policy,
          canonicalParts: check.canonicalParts,
          procedurePath: procedure,
        });
        if (outcome === "responded") {
          return;
        }
      }

      next();
    };
  }

  return {
    store,
    enforce,
    isProduction,
    apiGeneralTrpc: createApiGeneralMiddleware("trpc"),
    apiGeneralOpenApi: createApiGeneralMiddleware("api"),
    specializedTrpc: createSpecializedMiddleware("trpc"),
    specializedOpenApi: createSpecializedMiddleware("api"),
  };
}

export type { RateLimitTier };
