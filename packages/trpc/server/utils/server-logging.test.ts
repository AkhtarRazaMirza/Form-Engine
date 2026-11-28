import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { getErrorShape, TRPCError } from "@trpc/server";
import { isDevelopmentRuntime, logger, runWithRuntimeNodeEnv } from "../../../../packages/logger";
import { createEnv, type ApiEnv } from "../../../../apps/api/src/env";
import { createApp, type CreateAppOptions } from "../../../../apps/api/src/server";
import { MemoryRateLimitStore, type RateLimitStore } from "../../../../apps/api/src/rate-limit";
import { GENERIC_INTERNAL_ERROR_MESSAGE, serverRouter } from "../index";
import { formService } from "../services";

const TEST_HMAC_SECRET = "test-rate-limit-hmac-secret-v1-a8f3e2c1b9d47065";

async function withTestServer<T>(
  opts: {
    nodeEnv?: "production" | "prod" | "development";
    vercelEnv?: string;
    createContext?: CreateAppOptions["createContext"];
  },
  fn: (baseUrl: string, runtimeEnv: ApiEnv) => Promise<T>,
): Promise<T> {
  const mem = new MemoryRateLimitStore();
  const store: RateLimitStore = {
    kind: "custom",
    consume: (input) => mem.consume(input),
    cleanupExpired: (batch) => mem.cleanupExpired(batch),
  };

  const rawEnv: Record<string, string | undefined> = {
    BASE_URL: "https://api.example.com",
    WEB_ORIGIN: "https://app.example.com",
    RATE_LIMIT_KEY_SECRET: TEST_HMAC_SECRET,
  };
  if (opts.nodeEnv !== undefined) {
    rawEnv.NODE_ENV = opts.nodeEnv;
  }
  if (opts.vercelEnv !== undefined) {
    rawEnv.VERCEL_ENV = opts.vercelEnv;
  }

  const runtimeEnv: ApiEnv = createEnv(rawEnv as NodeJS.ProcessEnv);

  const app = createApp(runtimeEnv, {
    rateLimit: { store },
    createContext: opts.createContext,
  });
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    return await fn(baseUrl, runtimeEnv);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test("Production & prod HTTP logging across /api, /trpc, and Express fallback strips all secrets, messages, stacks, and URLs even when process.env.NODE_ENV=development", async () => {
  const mutableEnv = process.env as Record<string, string | undefined>;
  const prevNodeEnv = mutableEnv.NODE_ENV;
  const prevVercelEnv = mutableEnv.VERCEL_ENV;
  const origGetForm = formService.getFormById;
  const origLoggerError = logger.error;

  mutableEnv.NODE_ENV = "development";
  delete mutableEnv.VERCEL_ENV;

  const loggedRecords: Array<{ message: unknown; meta: Record<string, unknown> | undefined }> = [];
  logger.error = ((message: unknown, meta?: unknown) => {
    loggedRecords.push({
      message,
      meta: typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined,
    });
    return logger;
  }) as typeof logger.error;

  const spacedSecret = "secret with spaces";
  const accessTokenSecret = "abc123";
  const jsonPassword = "json-password-991";
  const jsonToken = "json-token-882";
  const pgPass = "PgProdSecretPass!77";
  const fsPath = "/srv/app/packages/services/form/index.ts:42";
  const errQueryToken = "resetTokErr555";
  const urlQueryToken = "urlQuerySecretTokenXYZ";
  const urlAccessToken = "urlAccessToken999";
  const authHeaderSecret = "Bearer headerSecretBearerToken";
  const cookieSecret = "session_secret_cookie_value";
  const bodySecret = "bodySubmittedSecretPass";
  const untrustedRouteSlug = "secret-untrusted-endpoint";

  const sensitiveErrorMessage = [
    `password="${spacedSecret}"`,
    `access_token=${accessTokenSecret}`,
    JSON.stringify({ password: jsonPassword, token: jsonToken }),
    `postgres://dbadmin:${pgPass}@db.internal:5432/prod_db`,
    `at ${fsPath}`,
    `https://internal.service/callback?reset_token=${errQueryToken}`,
  ].join(" ");

  const validFormId = "11111111-1111-4111-a111-111111111111";

  try {
    for (const runtimeMode of ["production", "prod"] as const) {
      formService.getFormById = async () => {
        const err = new Error(sensitiveErrorMessage);
        err.name = "DatabaseQueryError";
        (err as { code?: unknown }).code = "57P01";
        throw err;
      };

      await withTestServer({ nodeEnv: runtimeMode }, async (baseUrl) => {
        loggedRecords.length = 0;
        assert.equal(process.env.NODE_ENV, "development");

        // 1. /api OpenAPI handler error with query token, cookie, and authorization header
        const apiRes = await fetch(
          `${baseUrl}/api/form/getform?formId=${validFormId}&token=${urlQueryToken}&access_token=${urlAccessToken}`,
          {
            headers: {
              Authorization: authHeaderSecret,
              Cookie: `authentication-token=${cookieSecret}`,
            },
          },
        );
        assert.equal(apiRes.status, 500);
        const apiBody = await apiRes.text();
        const apiJson = JSON.parse(apiBody) as { message?: string; stack?: unknown };
        assert.equal(apiJson.message, GENERIC_INTERNAL_ERROR_MESSAGE);
        assert.equal(apiJson.stack, undefined);

        // 2. /trpc handler error with query token, cookie, and authorization header
        const trpcRes = await fetch(
          `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}&token=${urlQueryToken}&access_token=${urlAccessToken}`,
          {
            headers: {
              Authorization: authHeaderSecret,
              Cookie: `authentication-token=${cookieSecret}`,
            },
          },
        );
        assert.equal(trpcRes.status, 500);
        const trpcBody = await trpcRes.text();
        const trpcJson = JSON.parse(trpcBody) as { error?: { message?: string; data?: { stack?: unknown } } };
        assert.equal(trpcJson.error?.message, GENERIC_INTERNAL_ERROR_MESSAGE);
        assert.equal(trpcJson.error?.data?.stack, undefined);

        // 3. Express fallback error handler (unhandled non-400/413 body parser fault) on unknown/untrusted route
        const expressRes = await fetch(
          `${baseUrl}/api/${untrustedRouteSlug}?token=${urlQueryToken}&access_token=${urlAccessToken}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Encoding": "unsupported-enc",
              Authorization: authHeaderSecret,
              Cookie: `authentication-token=${cookieSecret}`,
            },
            body: JSON.stringify({ password: bodySecret }),
          },
        );
        assert.equal(expressRes.status, 500);
        const expressJson = (await expressRes.json()) as { error?: { message?: string } };
        assert.equal(expressJson.error?.message, GENERIC_INTERNAL_ERROR_MESSAGE);

        assert.equal(loggedRecords.length, 3);
        const serializedLogs = JSON.stringify(loggedRecords);
        for (const forbidden of [
          spacedSecret,
          accessTokenSecret,
          jsonPassword,
          jsonToken,
          pgPass,
          "postgres://",
          fsPath,
          "/srv/app",
          errQueryToken,
          urlQueryToken,
          urlAccessToken,
          authHeaderSecret,
          cookieSecret,
          bodySecret,
          untrustedRouteSlug,
          "unsupported-enc",
          "password=",
          "access_token=",
          "reset_token=",
        ]) {
          assert.equal(
            serializedLogs.includes(forbidden),
            false,
            `Production log leaked "${forbidden}" in mode=${runtimeMode}`,
          );
        }

        for (const record of loggedRecords) {
          assert.ok(record.meta);
          assert.equal("message" in record.meta, false);
          assert.equal("stack" in record.meta, false);
          assert.equal("url" in record.meta, false);
          assert.equal("reqUrl" in record.meta, false);
          assert.equal(record.meta.errorCategory, "INTERNAL_SERVER_ERROR");
          assert.match(String(record.meta.requestId ?? ""), /^[0-9a-f-]{36}$/i);
        }

        assert.equal(loggedRecords[0]?.meta?.mount, "api");
        assert.equal(loggedRecords[0]?.meta?.procedure, "form.getForm");
        assert.equal(loggedRecords[0]?.meta?.errorName, "DatabaseQueryError");
        assert.equal(loggedRecords[0]?.meta?.errorCode, "57P01");

        assert.equal(loggedRecords[1]?.meta?.mount, "trpc");
        assert.equal(loggedRecords[1]?.meta?.procedure, "form.getForm");
        assert.equal(loggedRecords[1]?.meta?.errorName, "DatabaseQueryError");
        assert.equal(loggedRecords[1]?.meta?.errorCode, "57P01");

        assert.equal(loggedRecords[2]?.meta?.mount, "express");
        assert.equal(loggedRecords[2]?.meta?.procedure, "unknown_route");
        assert.equal(loggedRecords[2]?.meta?.errorName, "UnsupportedMediaTypeError");
      });

      // 4. Pre-context error on unknown/untrusted OpenAPI path uses fixed fallback and strips URL & secrets
      await withTestServer(
        {
          nodeEnv: runtimeMode,
          createContext: async () => {
            const err = new Error(sensitiveErrorMessage);
            err.name = "Secret123";
            (err as { code?: unknown }).code = "Password123";
            throw err;
          },
        },
        async (baseUrl) => {
          loggedRecords.length = 0;
          const unknownContextFail = await fetch(
            `${baseUrl}/api/form/${untrustedRouteSlug}?token=${urlQueryToken}`,
          );
          assert.equal(unknownContextFail.status, 404);

          const knownContextFail = await fetch(
            `${baseUrl}/api/form/getform?formId=${validFormId}&token=${urlQueryToken}`,
          );
          assert.equal(knownContextFail.status, 500);
          const json = (await knownContextFail.json()) as { message?: string; stack?: unknown };
          assert.equal(json.message, GENERIC_INTERNAL_ERROR_MESSAGE);
          assert.equal(json.stack, undefined);

          assert.equal(loggedRecords.length, 1);
          assert.equal(loggedRecords[0]?.meta?.mount, "api");
          assert.equal(loggedRecords[0]?.meta?.procedure, "form.getForm");
          assert.equal(loggedRecords[0]?.meta?.errorName, "TRPCError");
          assert.equal(loggedRecords[0]?.meta?.errorCode, "INTERNAL_SERVER_ERROR");
          assert.equal("message" in (loggedRecords[0]?.meta ?? {}), false);
          assert.equal("stack" in (loggedRecords[0]?.meta ?? {}), false);
          assert.equal(JSON.stringify(loggedRecords).includes(urlQueryToken), false);
          assert.equal(JSON.stringify(loggedRecords).includes("Secret123"), false);
          assert.equal(JSON.stringify(loggedRecords).includes("Password123"), false);
        },
      );
    }

    // 5. Development mode preserves diagnostic message and stack on /api and /trpc when VERCEL_ENV is unset
    formService.getFormById = async () => {
      const err = new Error(`Dev diagnostic failure at ${fsPath}`);
      err.name = "DatabaseQueryError";
      (err as { code?: unknown }).code = "57P01";
      throw err;
    };

    delete mutableEnv.VERCEL_ENV;
    mutableEnv.NODE_ENV = "development";
    await withTestServer({ nodeEnv: "development" }, async (baseUrl) => {
      loggedRecords.length = 0;

      const apiDev = await fetch(`${baseUrl}/api/form/getform?formId=${validFormId}&token=${urlQueryToken}`);
      assert.equal(apiDev.status, 500);

      const trpcDev = await fetch(
        `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}&token=${urlQueryToken}`,
      );
      assert.equal(trpcDev.status, 500);

      assert.equal(loggedRecords.length, 2);
      for (const record of loggedRecords) {
        assert.equal(typeof record.meta?.message, "string");
        assert.ok(String(record.meta?.message).includes("Dev diagnostic failure"));
        assert.equal(typeof record.meta?.stack, "string");
        assert.equal(JSON.stringify(record).includes(urlQueryToken), false);
      }
    });
  } finally {
    formService.getFormById = origGetForm;
    logger.error = origLoggerError;
    if (prevNodeEnv === undefined) {
      delete mutableEnv.NODE_ENV;
    } else {
      mutableEnv.NODE_ENV = prevNodeEnv;
    }
    if (prevVercelEnv === undefined) {
      delete mutableEnv.VERCEL_ENV;
    } else {
      mutableEnv.VERCEL_ENV = prevVercelEnv;
    }
  }
});

test("Server logging fails closed for preview, vercel-production, conflicting, and unknown deployment environments", async () => {
  const mutableEnv = process.env as Record<string, string | undefined>;
  const prevNodeEnv = mutableEnv.NODE_ENV;
  const prevVercelEnv = mutableEnv.VERCEL_ENV;
  const origGetForm = formService.getFormById;
  const origLoggerError = logger.error;

  const loggedRecords: Array<{ message: unknown; meta: Record<string, unknown> | undefined }> = [];
  logger.error = ((message: unknown, meta?: unknown) => {
    loggedRecords.push({
      message,
      meta: typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined,
    });
    return logger;
  }) as typeof logger.error;

  const validFormId = "11111111-1111-4111-a111-111111111111";
  const secretPass = "PreviewSecretPass!2026";
  const secretToken = "previewSecretTokenXYZ";
  const queryToken = "previewUrlQueryTok999";
  const secretMsg = `postgres://admin:${secretPass}@db.internal:5432/preview_db password="${secretPass}" access_token=${secretToken}`;

  formService.getFormById = async () => {
    const err = new Error(secretMsg);
    err.name = "DatabaseQueryError";
    (err as { code?: unknown }).code = "57P01";
    throw err;
  };

  try {
    const failClosedConfigs: Array<{
      label: string;
      processNodeEnv: string | undefined;
      processVercelEnv: string | undefined;
      runtimeNodeEnv: "development" | "production";
      runtimeVercelEnv: string | undefined;
    }> = [
      {
        label: "1. NODE_ENV=development + VERCEL_ENV=preview",
        processNodeEnv: "development",
        processVercelEnv: "preview",
        runtimeNodeEnv: "development",
        runtimeVercelEnv: "preview",
      },
      {
        label: "2. NODE_ENV=development + VERCEL_ENV=production",
        processNodeEnv: "development",
        processVercelEnv: "production",
        runtimeNodeEnv: "development",
        runtimeVercelEnv: "production",
      },
      {
        label: "3. NODE_ENV=production + VERCEL_ENV=development",
        processNodeEnv: "production",
        processVercelEnv: "development",
        runtimeNodeEnv: "production",
        runtimeVercelEnv: "development",
      },
      {
        label: "4. NODE_ENV=development + unknown VERCEL_ENV=staging",
        processNodeEnv: "development",
        processVercelEnv: "staging",
        runtimeNodeEnv: "development",
        runtimeVercelEnv: "staging",
      },
      {
        label: "5. Conflicting process NODE_ENV=test + runtime NODE_ENV=development",
        processNodeEnv: "test",
        processVercelEnv: undefined,
        runtimeNodeEnv: "development",
        runtimeVercelEnv: undefined,
      },
    ];

    for (const cfg of failClosedConfigs) {
      if (cfg.processNodeEnv === undefined) {
        delete mutableEnv.NODE_ENV;
      } else {
        mutableEnv.NODE_ENV = cfg.processNodeEnv;
      }
      if (cfg.processVercelEnv === undefined) {
        delete mutableEnv.VERCEL_ENV;
      } else {
        mutableEnv.VERCEL_ENV = cfg.processVercelEnv;
      }

      await withTestServer(
        { nodeEnv: cfg.runtimeNodeEnv, vercelEnv: cfg.runtimeVercelEnv },
        async (baseUrl) => {
          loggedRecords.length = 0;

          const apiRes = await fetch(`${baseUrl}/api/form/getform?formId=${validFormId}&token=${queryToken}`);
          assert.equal(apiRes.status, 500);

          const trpcRes = await fetch(
            `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}&token=${queryToken}`,
          );
          assert.equal(trpcRes.status, 500);

          const expressRes = await fetch(`${baseUrl}/api/untrusted-preview-path?token=${queryToken}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Encoding": "unsupported-enc",
            },
            body: "{}",
          });
          assert.equal(expressRes.status, 500);

          assert.equal(loggedRecords.length, 3, `Expected 3 error logs for ${cfg.label}`);
          const logsText = JSON.stringify(loggedRecords);
          for (const forbidden of [
            secretPass,
            secretToken,
            queryToken,
            "postgres://",
            "preview_db",
            "untrusted-preview-path",
            "unsupported-enc",
          ]) {
            assert.equal(
              logsText.includes(forbidden),
              false,
              `Log leaked "${forbidden}" in ${cfg.label}`,
            );
          }
          for (const record of loggedRecords) {
            assert.ok(record.meta);
            assert.equal("message" in record.meta, false, `meta.message must be absent in ${cfg.label}`);
            assert.equal("stack" in record.meta, false, `meta.stack must be absent in ${cfg.label}`);
            assert.equal("url" in record.meta, false, `meta.url must be absent in ${cfg.label}`);
          }
        },
      );
    }

    // 4. Explicit development with VERCEL_ENV unset preserves diagnostic message and stack
    delete mutableEnv.VERCEL_ENV;
    mutableEnv.NODE_ENV = "development";

    await withTestServer({ nodeEnv: "development", vercelEnv: undefined }, async (baseUrl) => {
      loggedRecords.length = 0;

      const apiDev = await fetch(`${baseUrl}/api/form/getform?formId=${validFormId}&token=${queryToken}`);
      assert.equal(apiDev.status, 500);

      const trpcDev = await fetch(
        `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}&token=${queryToken}`,
      );
      assert.equal(trpcDev.status, 500);

      assert.equal(loggedRecords.length, 2);
      for (const record of loggedRecords) {
        assert.equal(typeof record.meta?.message, "string");
        assert.ok(String(record.meta?.message).includes("postgres://"));
        assert.equal(typeof record.meta?.stack, "string");
        assert.equal(JSON.stringify(record).includes(queryToken), false);
      }
    });

    // 5. Process NODE_ENV unset fails closed even when API runtimeEnv schema defaults NODE_ENV to development
    delete mutableEnv.NODE_ENV;
    delete mutableEnv.VERCEL_ENV;

    await withTestServer({}, async (baseUrl, runtimeEnv) => {
      assert.equal(process.env.NODE_ENV, undefined);
      assert.equal(runtimeEnv.NODE_ENV, "development");
      loggedRecords.length = 0;

      const apiUnset = await fetch(`${baseUrl}/api/form/getform?formId=${validFormId}&token=${queryToken}`);
      assert.equal(apiUnset.status, 500);

      const trpcUnset = await fetch(
        `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}&token=${queryToken}`,
      );
      assert.equal(trpcUnset.status, 500);

      const expressUnset = await fetch(`${baseUrl}/api/untrusted-unset-path?token=${queryToken}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Encoding": "unsupported-enc",
        },
        body: "{}",
      });
      assert.equal(expressUnset.status, 500);

      assert.equal(loggedRecords.length, 3);
      const logsText = JSON.stringify(loggedRecords);
      for (const forbidden of [
        secretPass,
        secretToken,
        queryToken,
        "postgres://",
        "preview_db",
        "untrusted-unset-path",
        "unsupported-enc",
      ]) {
        assert.equal(logsText.includes(forbidden), false);
      }
      for (const record of loggedRecords) {
        assert.ok(record.meta);
        assert.equal("message" in record.meta, false);
        assert.equal("stack" in record.meta, false);
        assert.equal("url" in record.meta, false);
      }
    });
  } finally {
    formService.getFormById = origGetForm;
    logger.error = origLoggerError;
    if (prevNodeEnv === undefined) {
      delete mutableEnv.NODE_ENV;
    } else {
      mutableEnv.NODE_ENV = prevNodeEnv;
    }
    if (prevVercelEnv === undefined) {
      delete mutableEnv.VERCEL_ENV;
    } else {
      mutableEnv.VERCEL_ENV = prevVercelEnv;
    }
  }
});

test("isDevelopmentRuntime requires explicit process.env.NODE_ENV=development and consistent indicators", () => {
  const mutableEnv = process.env as Record<string, string | undefined>;
  const prevNodeEnv = mutableEnv.NODE_ENV;
  const prevVercelEnv = mutableEnv.VERCEL_ENV;

  try {
    delete mutableEnv.VERCEL_ENV;

    // 1. Process NODE_ENV unset or non-development + runtimeNodeEnv development -> false
    for (const badProcessNodeEnv of [undefined, "", "test", "staging", "prod", "production", "dev"]) {
      if (badProcessNodeEnv === undefined) {
        delete mutableEnv.NODE_ENV;
      } else {
        mutableEnv.NODE_ENV = badProcessNodeEnv;
      }
      assert.equal(isDevelopmentRuntime({ runtimeNodeEnv: "development" }), false);
      assert.equal(
        runWithRuntimeNodeEnv("development", () => isDevelopmentRuntime()),
        false,
      );
    }

    // 2. Process NODE_ENV unset + startupNodeEnv development -> false
    delete mutableEnv.NODE_ENV;
    assert.equal(isDevelopmentRuntime({ startupNodeEnv: "development" }), false);
    assert.equal(
      isDevelopmentRuntime({ startupNodeEnv: "development", runtimeNodeEnv: "development" }),
      false,
    );

    // 3. Process NODE_ENV development + all other indicators development or unset -> true
    mutableEnv.NODE_ENV = "development";
    delete mutableEnv.VERCEL_ENV;
    assert.equal(isDevelopmentRuntime(), true);
    assert.equal(
      isDevelopmentRuntime({
        startupNodeEnv: "development",
        runtimeNodeEnv: "development",
        deploymentEnv: "development",
      }),
      true,
    );
    assert.equal(
      runWithRuntimeNodeEnv("development", () =>
        isDevelopmentRuntime({ startupNodeEnv: "development" }),
      ),
      true,
    );

    // 4. Process NODE_ENV development + any conflicting indicator -> false
    for (const conflict of ["production", "prod", "test", "staging", ""]) {
      assert.equal(isDevelopmentRuntime({ startupNodeEnv: conflict }), false);
      assert.equal(isDevelopmentRuntime({ runtimeNodeEnv: conflict }), false);
      assert.equal(
        runWithRuntimeNodeEnv(conflict, () => isDevelopmentRuntime()),
        false,
      );
      assert.equal(isDevelopmentRuntime({ deploymentEnv: conflict }), false);
    }

    // 5. VERCEL_ENV preview / production / staging / unknown -> false
    mutableEnv.NODE_ENV = "development";
    for (const vercelEnv of ["preview", "production", "staging", "unknown", ""]) {
      mutableEnv.VERCEL_ENV = vercelEnv;
      assert.equal(isDevelopmentRuntime({ runtimeNodeEnv: "development" }), false);
      delete mutableEnv.VERCEL_ENV;
      assert.equal(
        isDevelopmentRuntime({ runtimeNodeEnv: "development", deploymentEnv: vercelEnv }),
        false,
      );
    }
  } finally {
    if (prevNodeEnv === undefined) {
      delete mutableEnv.NODE_ENV;
    } else {
      mutableEnv.NODE_ENV = prevNodeEnv;
    }
    if (prevVercelEnv === undefined) {
      delete mutableEnv.VERCEL_ENV;
    } else {
      mutableEnv.VERCEL_ENV = prevVercelEnv;
    }
  }
});

test("tRPC errorFormatter and Express HTTP responses fail closed using shared isDevelopmentRuntime()", async () => {
  const mutableEnv = process.env as Record<string, string | undefined>;
  const prevNodeEnv = mutableEnv.NODE_ENV;
  const prevVercelEnv = mutableEnv.VERCEL_ENV;
  const origGetForm = formService.getFormById;
  const origLoggerError = logger.error;

  logger.error = (() => logger) as typeof logger.error;

  const validFormId = "11111111-1111-4111-a111-111111111111";
  const secretDiag = "SELECT * FROM internal_secrets -- formatter-leak-marker";

  formService.getFormById = async () => {
    const err = new Error(secretDiag);
    err.name = "DatabaseQueryError";
    (err as { code?: unknown }).code = "57P01";
    throw err;
  };

  try {
    const failClosedCases: Array<{
      label: string;
      processNodeEnv: string | undefined;
      processVercelEnv: string | undefined;
    }> = [
      {
        label: "NODE_ENV=development, VERCEL_ENV=production, ctx+ALS=development",
        processNodeEnv: "development",
        processVercelEnv: "production",
      },
      {
        label: "NODE_ENV=development, VERCEL_ENV=preview, ctx+ALS=development",
        processNodeEnv: "development",
        processVercelEnv: "preview",
      },
      {
        label: "NODE_ENV unset, ctx+ALS=development",
        processNodeEnv: undefined,
        processVercelEnv: undefined,
      },
      {
        label: "NODE_ENV=production, ctx+ALS=development",
        processNodeEnv: "production",
        processVercelEnv: undefined,
      },
    ];

    for (const c of failClosedCases) {
      if (c.processNodeEnv === undefined) {
        delete mutableEnv.NODE_ENV;
      } else {
        mutableEnv.NODE_ENV = c.processNodeEnv;
      }
      if (c.processVercelEnv === undefined) {
        delete mutableEnv.VERCEL_ENV;
      } else {
        mutableEnv.VERCEL_ENV = c.processVercelEnv;
      }

      // Direct errorFormatter verification with ctx.nodeEnv="development" and ALS="development"
      const internalShape = runWithRuntimeNodeEnv("development", () =>
        getErrorShape({
          config: serverRouter._def._config,
          error: new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: secretDiag,
          }),
          type: "query",
          path: "form.getForm",
          input: undefined,
          ctx: {
            nodeEnv: "development",
            createCookie: () => {},
            getCookie: () => undefined,
            clearCookie: () => {},
          },
        }),
      );
      assert.equal(internalShape.message, GENERIC_INTERNAL_ERROR_MESSAGE, `Failed message check for ${c.label}`);
      assert.equal((internalShape.data as Record<string, unknown>).stack, undefined, `Failed stack check for ${c.label}`);

      // Non-internal errors preserve their expected message while still removing data.stack
      const unauthShape = runWithRuntimeNodeEnv("development", () =>
        getErrorShape({
          config: serverRouter._def._config,
          error: new TRPCError({
            code: "UNAUTHORIZED",
            message: "User is not logged in",
          }),
          type: "mutation",
          path: "form.deleteForm",
          input: undefined,
          ctx: {
            nodeEnv: "development",
            createCookie: () => {},
            getCookie: () => undefined,
            clearCookie: () => {},
          },
        }),
      );
      assert.equal(unauthShape.message, "User is not logged in", `Failed non-internal message check for ${c.label}`);
      assert.equal((unauthShape.data as Record<string, unknown>).stack, undefined);

      // Real HTTP-level tRPC + Express middleware test (with runtimeEnv NODE_ENV=development & ALS=development)
      await withTestServer(
        { nodeEnv: "development", vercelEnv: c.processVercelEnv },
        async (baseUrl) => {
          const trpcInternalRes = await fetch(
            `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}`,
          );
          assert.equal(trpcInternalRes.status, 500, `Expected 500 for ${c.label}`);
          const trpcInternalBody = await trpcInternalRes.text();
          const trpcInternalJson = JSON.parse(trpcInternalBody) as {
            error?: { message?: string; data?: Record<string, unknown> };
          };
          assert.equal(trpcInternalJson.error?.message, GENERIC_INTERNAL_ERROR_MESSAGE, `HTTP message leaked for ${c.label}`);
          assert.equal(trpcInternalJson.error?.data?.stack, undefined, `HTTP stack leaked for ${c.label}`);
          assert.equal(trpcInternalBody.includes("formatter-leak-marker"), false, `HTTP raw error leaked for ${c.label}`);

          // Non-internal error preserves 400 status & validation details without stack
          const trpcBadReqRes = await fetch(
            `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: "not-a-uuid" }))}`,
          );
          assert.equal(trpcBadReqRes.status, 400, `Expected 400 BAD_REQUEST for ${c.label}`);
          const trpcBadReqJson = (await trpcBadReqRes.json()) as {
            error?: { message?: string; data?: { code?: string; stack?: unknown } };
          };
          assert.equal(trpcBadReqJson.error?.data?.code, "BAD_REQUEST");
          assert.notEqual(trpcBadReqJson.error?.message, GENERIC_INTERNAL_ERROR_MESSAGE);
          assert.equal(trpcBadReqJson.error?.data?.stack, undefined);
        },
      );
    }

    // 5. Explicit consistent development with VERCEL_ENV unset preserves diagnostic message & stack
    mutableEnv.NODE_ENV = "development";
    delete mutableEnv.VERCEL_ENV;

    const devShape = runWithRuntimeNodeEnv("development", () =>
      getErrorShape({
        config: serverRouter._def._config,
        error: new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: secretDiag,
        }),
        type: "query",
        path: "form.getForm",
        input: undefined,
        ctx: {
          nodeEnv: "development",
          createCookie: () => {},
          getCookie: () => undefined,
          clearCookie: () => {},
        },
      }),
    );
    assert.equal(devShape.message, secretDiag);
    assert.equal(typeof (devShape.data as Record<string, unknown>).stack, "string");

    await withTestServer({ nodeEnv: "development", vercelEnv: undefined }, async (baseUrl) => {
      const trpcDevRes = await fetch(
        `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}`,
      );
      assert.equal(trpcDevRes.status, 500);
      const trpcDevJson = (await trpcDevRes.json()) as {
        error?: { message?: string; data?: { stack?: unknown } };
      };
      assert.ok(trpcDevJson.error?.message?.includes("formatter-leak-marker"));
      assert.equal(typeof trpcDevJson.error?.data?.stack, "string");
    });
  } finally {
    formService.getFormById = origGetForm;
    logger.error = origLoggerError;
    if (prevNodeEnv === undefined) {
      delete mutableEnv.NODE_ENV;
    } else {
      mutableEnv.NODE_ENV = prevNodeEnv;
    }
    if (prevVercelEnv === undefined) {
      delete mutableEnv.VERCEL_ENV;
    } else {
      mutableEnv.VERCEL_ENV = prevVercelEnv;
    }
  }
});
