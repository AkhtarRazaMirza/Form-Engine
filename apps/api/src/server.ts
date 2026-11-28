import crypto from "node:crypto";
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { TRPCError } from "@trpc/server";
import { getSafeErrorMetadata, isDevelopmentRuntime, logger } from "@repo/logger";
import cors from "cors";

import * as trpcExpress from "@trpc/server/adapters/express";
import { generateOpenApiDocument, createOpenApiExpressMiddleware } from "trpc-to-openapi";
import { apiReference } from "@scalar/express-api-reference";
import cookieParser from 'cookie-parser'

import { serverRouter, createContext, runWithRuntimeNodeEnv } from "@repo/trpc/server";

import { env, type ApiEnv } from "./env";
import { buildCorsAllowlist, createCorsOptions } from "./cors";
import {
  createRateLimitMiddlewares,
  resolveCanonicalProcedure,
  type CreateRateLimitMiddlewareOptions,
} from "./rate-limit";

export interface CreateAppOptions {
  rateLimit?: CreateRateLimitMiddlewareOptions;
  createContext?: typeof createContext;
}

const requestCorrelationIds = new WeakMap<object, string>();
const UNKNOWN_ROUTE_FALLBACK = "unknown_route";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const ALLOWED_PROCEDURE_TYPES = new Set(["query", "mutation", "subscription", "unknown"]);

function normalizeHttpMethod(method?: string): string {
  const upper = typeof method === "string" ? method.toUpperCase() : "";
  return ALLOWED_HTTP_METHODS.has(upper) ? upper : "UNKNOWN";
}

function normalizeProcedureType(type?: string): string {
  return typeof type === "string" && ALLOWED_PROCEDURE_TYPES.has(type) ? type : "unknown";
}

function getValidatedRequestId(requestId?: string): string | undefined {
  return typeof requestId === "string" && UUID_PATTERN.test(requestId) ? requestId : undefined;
}

function resolveSafeProcedure(
  mount: "trpc" | "api" | "express",
  method: string,
  trpcPath?: string,
  reqPath?: string,
): string {
  if (typeof trpcPath === "string" && trpcPath.length > 0) {
    const matched = resolveCanonicalProcedure("trpc", method, `/${trpcPath}`);
    if (matched) return matched;
  }
  if ((mount === "api" || mount === "trpc") && typeof reqPath === "string") {
    const matched = resolveCanonicalProcedure(mount, method, reqPath);
    if (matched) return matched;
  }
  if (mount === "express" && typeof reqPath === "string") {
    if (reqPath.startsWith("/trpc")) {
      const matched = resolveCanonicalProcedure("trpc", method, reqPath.slice("/trpc".length) || "/");
      if (matched) return matched;
    }
    if (reqPath.startsWith("/api")) {
      const matched = resolveCanonicalProcedure("api", method, reqPath.slice("/api".length) || "/");
      if (matched) return matched;
    }
  }
  return UNKNOWN_ROUTE_FALLBACK;
}

function logInternalError(opts: {
  mount: "trpc" | "api" | "express";
  nodeEnv: string;
  vercelEnv?: string;
  error: unknown;
  method?: string;
  procedurePath?: string;
  reqPath?: string;
  type?: string;
  requestId?: string;
}): void {
  const { mount, nodeEnv, vercelEnv, error, method, procedurePath, reqPath, type, requestId } = opts;
  const isDevelopment = isDevelopmentRuntime({
    runtimeNodeEnv: nodeEnv,
    deploymentEnv: vercelEnv,
  });
  const safeMethod = normalizeHttpMethod(method);
  const safeType = normalizeProcedureType(type);
  const safeRequestId = getValidatedRequestId(requestId);
  const procedure = resolveSafeProcedure(mount, safeMethod, procedurePath, reqPath);

  if (error instanceof TRPCError) {
    if (error.code !== "INTERNAL_SERVER_ERROR") {
      return;
    }
    const causeError = error.cause instanceof Error ? error.cause : null;
    const { errorName, errorCode } = getSafeErrorMetadata(error.cause ?? error, {
      fallbackName: "TRPCError",
      fallbackCode: error.code,
    });
    const baseMeta = {
      event: "internal_api_error" as const,
      mount,
      procedure,
      method: safeMethod,
      type: safeType,
      errorName,
      errorCode,
      errorCategory: "INTERNAL_SERVER_ERROR" as const,
      ...(safeRequestId ? { requestId: safeRequestId } : {}),
    };

    if (isDevelopment) {
      logger.error("Unhandled internal API error", {
        ...baseMeta,
        message: causeError?.message ?? error.message,
        stack: causeError?.stack ?? error.stack,
      });
      return;
    }

    // Production/prod logs emit only safe allowlist-validated metadata — never raw error messages, stacks, or URLs.
    logger.error("Unhandled internal API error", baseMeta);
    return;
  }

  const errObj = error instanceof Error ? error : null;
  const { errorName, errorCode } = getSafeErrorMetadata(error, { fallbackName: "Error" });
  const baseMeta = {
    event: "express_fallback_error" as const,
    mount,
    procedure,
    method: safeMethod,
    type: safeType,
    errorName,
    ...(errorCode ? { errorCode } : {}),
    errorCategory: "INTERNAL_SERVER_ERROR" as const,
    ...(safeRequestId ? { requestId: safeRequestId } : {}),
  };

  if (isDevelopment) {
    logger.error("Unhandled Express API error", {
      ...baseMeta,
      message: errObj ? errObj.message : "Non-Error thrown",
      stack: errObj?.stack,
    });
    return;
  }

  logger.error("Unhandled Express API error", baseMeta);
}

function withRuntimeNodeEnv(nodeEnv: string, handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    runWithRuntimeNodeEnv(nodeEnv, () => handler(req, res, next));
  };
}

export function createApp(runtimeEnv: ApiEnv = env, options?: CreateAppOptions): Express {
  const application = express();
  application.set("trust proxy", runtimeEnv.TRUST_PROXY);
  const contextCreator = options?.createContext ?? createContext;

  const openApiDocument = generateOpenApiDocument(serverRouter, {
    title: "Streamyst OpenAPI",
    version: "1.0.0",
    baseUrl: runtimeEnv.BASE_URL.concat("/api"),
  });

  const corsAllowlist = buildCorsAllowlist({
    webOrigin: runtimeEnv.WEB_ORIGIN,
    allowedOrigins: runtimeEnv.ALLOWED_ORIGINS,
  });

  application.use(
    cors(
      createCorsOptions({
        allowlist: corsAllowlist,
        nodeEnv: runtimeEnv.NODE_ENV,
      }),
    ),
  );

  application.use(cookieParser());

  application.use((req, res, next) => {
    const requestId = crypto.randomUUID();
    requestCorrelationIds.set(req, requestId);
    res.locals.__requestId = requestId;
    res.locals.__nodeEnv = runtimeEnv.NODE_ENV;
    runWithRuntimeNodeEnv(runtimeEnv.NODE_ENV, () => next());
  });

  application.get("/", (req, res) => {
    return res.json({ message: "Streamyst is up and running..." });
  });

  application.get("/health", (req, res) => {
    return res.json({ message: "Streamyst server is healthy", healthy: true });
  });

  const rateLimiters = createRateLimitMiddlewares(runtimeEnv, options?.rateLimit);

  // Enforce apiGeneral before express.json() so malformed or oversized payloads cannot bypass the general limiter.
  application.use("/api", rateLimiters.apiGeneralOpenApi);
  application.use("/trpc", rateLimiters.apiGeneralTrpc);

  application.use(express.json({ limit: "1mb" }));

  logger.debug(`openapi.json: ${runtimeEnv.BASE_URL}/openapi.json`);
  application.get("/openapi.json", (req, res) => {
    return res.json(openApiDocument);
  });

  logger.debug(`docs: ${runtimeEnv.BASE_URL}/docs`);
  application.use("/docs", apiReference({ url: "/openapi.json" }));

  const openApiMiddleware = createOpenApiExpressMiddleware({
    router: serverRouter,
    createContext: contextCreator,
    onError: ({ error, type, path, req }) => {
      logInternalError({
        mount: "api",
        nodeEnv: runtimeEnv.NODE_ENV,
        vercelEnv: runtimeEnv.VERCEL_ENV,
        error,
        method: req.method,
        procedurePath: path,
        reqPath: "path" in req && typeof req.path === "string" ? req.path : undefined,
        type,
        requestId: requestCorrelationIds.get(req),
      });
    },
  });

  const trpcMiddleware = trpcExpress.createExpressMiddleware({
    router: serverRouter,
    createContext: contextCreator,
    allowBatching: false,
    onError: ({ error, type, path, req }) => {
      logInternalError({
        mount: "trpc",
        nodeEnv: runtimeEnv.NODE_ENV,
        vercelEnv: runtimeEnv.VERCEL_ENV,
        error,
        method: req.method,
        procedurePath: path,
        reqPath: req.path,
        type,
        requestId: requestCorrelationIds.get(req),
      });
    },
  });

  application.use(
    "/api",
    rateLimiters.specializedOpenApi,
    withRuntimeNodeEnv(runtimeEnv.NODE_ENV, openApiMiddleware),
  );

  application.use(
    "/trpc",
    rateLimiters.specializedTrpc,
    withRuntimeNodeEnv(runtimeEnv.NODE_ENV, trpcMiddleware),
  );

  // Sanitized body-parser / Express fallback error handler (prevents stack leakage in prod & production).
  application.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = typeof err === "object" && err !== null ? (err as { type?: unknown; status?: unknown }) : null;
    if (errObj?.type === "entity.too.large" || errObj?.status === 413) {
      res.status(413).json({ error: { message: "Request entity too large" } });
      return;
    }
    if (errObj?.type === "entity.parse.failed" || errObj?.status === 400) {
      res.status(400).json({ error: { message: "Invalid JSON request body" } });
      return;
    }
    logInternalError({
      mount: "express",
      nodeEnv: runtimeEnv.NODE_ENV,
      vercelEnv: runtimeEnv.VERCEL_ENV,
      error: err,
      method: req.method,
      reqPath: req.path,
      requestId:
        requestCorrelationIds.get(req) ??
        (typeof res.locals?.__requestId === "string" ? res.locals.__requestId : undefined),
    });
    res.status(500).json({ error: { message: "Internal server error" } });
  });

  return application;
}

export const app: Express = createApp();

export default app;
