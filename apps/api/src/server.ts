import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { logger } from "@repo/logger";
import cors from "cors";

import * as trpcExpress from "@trpc/server/adapters/express";
import { generateOpenApiDocument, createOpenApiExpressMiddleware } from "trpc-to-openapi";
import { apiReference } from "@scalar/express-api-reference";
import cookieParser from 'cookie-parser'

import { serverRouter, createContext } from "@repo/trpc/server";

import { env, type ApiEnv } from "./env";
import { buildCorsAllowlist, createCorsOptions } from "./cors";
import {
  createRateLimitMiddlewares,
  type CreateRateLimitMiddlewareOptions,
} from "./rate-limit";

export interface CreateAppOptions {
  rateLimit?: CreateRateLimitMiddlewareOptions;
}

export function createApp(runtimeEnv: ApiEnv = env, options?: CreateAppOptions): Express {
  const application = express();
  application.set("trust proxy", runtimeEnv.TRUST_PROXY);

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

  application.use((_req, res, next) => {
    res.locals.__nodeEnv = runtimeEnv.NODE_ENV;
    next();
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

  application.use(
    "/api",
    rateLimiters.specializedOpenApi,
    createOpenApiExpressMiddleware({
      router: serverRouter,
      createContext,
    }),
  );

  application.use(
    "/trpc",
    rateLimiters.specializedTrpc,
    trpcExpress.createExpressMiddleware({
      router: serverRouter,
      createContext,
      allowBatching: false,
    }),
  );

  // Sanitized body-parser / Express fallback error handler (prevents stack leakage in prod & production).
  application.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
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
    res.status(500).json({ error: { message: "Internal server error" } });
  });

  return application;
}

export const app: Express = createApp();

export default app;
