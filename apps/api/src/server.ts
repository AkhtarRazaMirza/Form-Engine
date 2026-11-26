import express from "express";
import { logger } from "@repo/logger";
import cors from "cors";

import * as trpcExpress from "@trpc/server/adapters/express";
import { generateOpenApiDocument, createOpenApiExpressMiddleware } from "trpc-to-openapi";
import { apiReference } from "@scalar/express-api-reference";
import cookieParser from 'cookie-parser'

import { serverRouter, createContext } from "@repo/trpc/server";

import { env, type ApiEnv } from "./env";
import { buildCorsAllowlist, createCorsOptions } from "./cors";

export function createApp(runtimeEnv: ApiEnv = env) {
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

  application.use(express.json({ limit: "1mb" }));

  application.get("/", (req, res) => {
    return res.json({ message: "Streamyst is up and running..." });
  });

  application.get("/health", (req, res) => {
    return res.json({ message: "Streamyst server is healthy", healthy: true });
  });

  logger.debug(`openapi.json: ${runtimeEnv.BASE_URL}/openapi.json`);
  application.get("/openapi.json", (req, res) => {
    return res.json(openApiDocument);
  });

  logger.debug(`docs: ${runtimeEnv.BASE_URL}/docs`);
  application.use("/docs", apiReference({ url: "/openapi.json" }));

  application.use(
    "/api",
    createOpenApiExpressMiddleware({
      router: serverRouter,
      createContext,
    }),
  );

  application.use(
    "/trpc",
    trpcExpress.createExpressMiddleware({
      router: serverRouter,
      createContext,
    }),
  );

  return application;
}

export const app = createApp();

export default app;
