import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { getErrorShape, TRPCError } from "@trpc/server";
import {
  createTRPCProxyClient,
  createTRPCUntypedClient,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import express, { type Request } from "express";
import type { ServerRouter } from "../../client";
import {
  GENERIC_INTERNAL_ERROR_MESSAGE,
  runWithRuntimeNodeEnv,
  serverRouter,
} from "../index";
import { AUTHENTICATION_COOKIE_NAME } from "./cookie";
import { formService, userService, formSubmissionService } from "../services";
import {
  getSafeErrorCode,
  getSafeErrorMetadata,
  getSafeErrorName,
  logger,
} from "../../../../packages/logger";
import { createEnv, type ApiEnv } from "../../../../apps/api/src/env";
import { createApp } from "../../../../apps/api/src/server";
import {
  PostgresRateLimitStore,
  RateLimitStoreTimeoutError,
  buildRateLimitCheckResult,
  type RateLimitDatabase,
  type RateLimitDbExecutor,
} from "../../../../packages/services/rate-limit";
import {
  MemoryRateLimitStore,
  RateLimitKeyBuilder,
  buildPolicyConfig,
  extractProcedureInput,
  inspectCanonicalProcedurePath,
  resolveCanonicalProcedure,
  type RateLimitStore,
} from "../../../../apps/api/src/rate-limit";
import {
  canonicalizeEmail,
  canonicalizeFormId,
  canonicalizeIp,
  canonicalizeUserId,
  validateRateLimitSecret,
} from "../../../../apps/api/src/rate-limit/keys";
import { env as servicesEnv } from "@repo/services/env";

const VALID_TEST_SECRET_V1 = "test-rate-limit-hmac-secret-v1-a8f3e2c1b9d47065";
const VALID_TEST_SECRET_V2 = "test-rate-limit-hmac-secret-v2-f9c1d4b8e7a23056";

async function withRateLimitedServer<T>(
  opts: {
    envOverrides?: Record<string, string | undefined>;
    store?: RateLimitStore;
    createContext?: NonNullable<Parameters<typeof createApp>[1]>["createContext"];
  },
  fn: (baseUrl: string, store: RateLimitStore) => Promise<T>,
): Promise<T> {
  const mem = new MemoryRateLimitStore();
  // Wrap in-memory test double as kind="custom" so production mode tests don't trigger the MemoryRateLimitStore ban.
  const store: RateLimitStore = opts.store ?? {
    kind: "custom",
    consume: (input) => mem.consume(input),
    cleanupExpired: (batch) => mem.cleanupExpired(batch),
  };
  const testEnv: ApiEnv = createEnv({
    NODE_ENV: "production",
    BASE_URL: "https://api.example.com",
    WEB_ORIGIN: "https://app.example.com",
    RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V1,
    ...opts.envOverrides,
  } as NodeJS.ProcessEnv);

  const app = createApp(testEnv, { rateLimit: { store }, createContext: opts.createContext });
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    return await fn(baseUrl, store);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  }
}

function makeSignedAuthCookie(userId: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ id: userId, iat: nowSec, exp: nowSec + 3600 })).toString("base64url");
  const signature = crypto
    .createHmac("sha256", servicesEnv.JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");
  const token = `${header}.${payload}.${signature}`;
  return `${AUTHENTICATION_COOKIE_NAME}=${token}`;
}

test("1. Env & HMAC secret validation enforces strong secrets, rejects MemoryStore/silent shadow in prod, and never leaks secrets", () => {
  // Missing secret in production / prod / postgres mode fails
  for (const nodeEnv of ["production", "prod"]) {
    assert.throws(() =>
      createEnv({
        NODE_ENV: nodeEnv,
        BASE_URL: "https://api.example.com",
      } as NodeJS.ProcessEnv),
    );
  }
  assert.throws(() =>
    createEnv({
      NODE_ENV: "development",
      RATE_LIMIT_STORE: "postgres",
    }),
  );

  // Weak, placeholder, repeated, whitespace, and JWT_SECRET-equal values are rejected without echoing raw secret
  const jwtSecret = "super-distinct-jwt-secret-value-9876543210abcdef";
  const badSecrets = [
    "short-secret",
    ` ${VALID_TEST_SECRET_V1}`,
    "your-secret-key-here-must-be-changed-in-production",
    "change-this-rate-limit-key-secret-in-production",
    "a".repeat(40),
    "ab".repeat(20),
    "0123456789abcdef0123456789abcdef",
    "11112222333344445555666677778888",
    jwtSecret,
  ];

  for (const bad of badSecrets) {
    assert.throws(
      () =>
        validateRateLimitSecret(bad, {
          envName: "RATE_LIMIT_KEY_SECRET",
          jwtSecret,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message.includes(bad), false, "Error must never echo raw secret");
        return true;
      },
    );
  }

  // MemoryStore forbidden in production & prod (both via env and direct injection)
  for (const nodeEnv of ["production", "prod"]) {
    assert.throws(() =>
      createEnv({
        NODE_ENV: nodeEnv,
        RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V1,
        RATE_LIMIT_STORE: "memory",
      } as NodeJS.ProcessEnv),
    );
    const prodEnv = createEnv({
      NODE_ENV: nodeEnv,
      RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V1,
    } as NodeJS.ProcessEnv);
    assert.throws(() =>
      createApp(prodEnv, { rateLimit: { store: new MemoryRateLimitStore() } }),
    );
  }

  // Shadow mode in production requires explicit RATE_LIMIT_ALLOW_SHADOW_IN_PROD=true
  assert.throws(() =>
    createEnv({
      NODE_ENV: "production",
      RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V1,
      RATE_LIMIT_ENFORCE: "false",
    }),
  );

  const shadowEnv = createEnv({
    NODE_ENV: "production",
    RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V1,
    RATE_LIMIT_ENFORCE: "false",
    RATE_LIMIT_ALLOW_SHADOW_IN_PROD: "true",
  });
  assert.equal(shadowEnv.RATE_LIMIT_ENFORCE, false);

  // Development permits ephemeral CSPRNG secret when omitted
  const devEnv = createEnv({ NODE_ENV: "development" });
  assert.ok(devEnv.RATE_LIMIT_KEY_SECRET.length >= 32);
  assert.equal(devEnv.RATE_LIMIT_STORE, "memory");
  assert.equal(devEnv.RATE_LIMIT_ENFORCE, true);

  // Rotation validation: previous secret must differ from current and previous version must differ
  assert.throws(() =>
    createEnv({
      NODE_ENV: "production",
      RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V1,
      RATE_LIMIT_KEY_SECRET_PREVIOUS: VALID_TEST_SECRET_V1,
      RATE_LIMIT_KEY_VERSION: "v2",
    }),
  );
  assert.throws(() =>
    createEnv({
      NODE_ENV: "production",
      RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V1,
      RATE_LIMIT_KEY_SECRET_PREVIOUS: VALID_TEST_SECRET_V2,
      RATE_LIMIT_KEY_VERSION: "v1", // cannot infer previous from v1 without explicit RATE_LIMIT_KEY_PREVIOUS_VERSION
    }),
  );

  const rotatedEnv = createEnv({
    NODE_ENV: "production",
    RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V2,
    RATE_LIMIT_KEY_VERSION: "v2",
    RATE_LIMIT_KEY_SECRET_PREVIOUS: VALID_TEST_SECRET_V1,
  });
  assert.equal(rotatedEnv.RATE_LIMIT_KEY_VERSION, "v2");
  assert.equal(rotatedEnv.RATE_LIMIT_KEY_PREVIOUS_VERSION, "v1");
});

test("2. HMAC bucket keys are opaque, canonicalized, versioned, and rotation-safe", async () => {
  const rawEmail = "  Alice.Example+Tag@Example.COM ";
  const rawIp = "::ffff:203.0.113.42";
  const rawFormId = "AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA";
  const rawUserId = "11111111-1111-4111-A111-111111111111";

  assert.equal(canonicalizeEmail(rawEmail), "email:alice.example+tag@example.com");
  assert.equal(canonicalizeIp(rawIp), "ip:203.0.113.42");
  assert.equal(canonicalizeIp(" 203.0.113.42 "), "ip:203.0.113.42");
  assert.equal(canonicalizeFormId(rawFormId), "form:aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa");
  assert.equal(canonicalizeUserId(rawUserId), "user:11111111-1111-4111-a111-111111111111");

  const kb1 = new RateLimitKeyBuilder({
    currentVersion: "v1",
    currentSecret: VALID_TEST_SECRET_V1,
  });
  const k1 = kb1.build("authLoginPair", [canonicalizeIp(rawIp), canonicalizeEmail(rawEmail)]);
  const k2 = kb1.build("authLoginPair", [canonicalizeIp("203.0.113.42"), canonicalizeEmail("alice.example+tag@example.com")]);
  assert.equal(k1.bucketKey, k2.bucketKey);
  assert.match(k1.bucketKey, /^v1:authLoginPair:[0-9a-f]{64}$/);
  assert.ok(k1.bucketKey.length <= 128);
  assert.equal(k1.bucketKey.toLowerCase().includes("alice"), false);
  assert.equal(k1.bucketKey.includes("203.0.113.42"), false);

  // Rotation with grace window produces v2 primary + v1 previous
  const kb2 = new RateLimitKeyBuilder({
    currentVersion: "v2",
    currentSecret: VALID_TEST_SECRET_V2,
    previousVersion: "v1",
    previousSecret: VALID_TEST_SECRET_V1,
  });
  const rotated = kb2.build("authLoginPair", [canonicalizeIp(rawIp), canonicalizeEmail(rawEmail)]);
  assert.match(rotated.bucketKey, /^v2:authLoginPair:[0-9a-f]{64}$/);
  assert.equal(rotated.previousBucketKey, k1.bucketKey);

  // MemoryRateLimitStore enforces combined prev + current during rotation and resets after window
  let fakeNow = 1_700_000_000_000;
  const memStore = new MemoryRateLimitStore({ now: () => fakeNow });
  for (let i = 0; i < 4; i++) {
    const r = await memStore.consume({ bucketKey: k1.bucketKey, limit: 5, windowMs: 60_000 });
    assert.equal(r.allowed, true);
  }
  const rotAllowed = await memStore.consume({
    bucketKey: rotated.bucketKey,
    previousBucketKey: rotated.previousBucketKey,
    limit: 5,
    windowMs: 60_000,
  });
  assert.equal(rotAllowed.allowed, true);
  assert.equal(rotAllowed.count, 5);
  const rotBlocked = await memStore.consume({
    bucketKey: rotated.bucketKey,
    previousBucketKey: rotated.previousBucketKey,
    limit: 5,
    windowMs: 60_000,
  });
  assert.equal(rotBlocked.allowed, false);
  assert.equal(rotBlocked.count, 6);

  // Advance past expiry and verify cleanup + reset
  fakeNow += 61_000;
  const deleted = await memStore.cleanupExpired(10);
  assert.equal(deleted, 2);
  const afterExpiry = await memStore.consume({
    bucketKey: rotated.bucketKey,
    previousBucketKey: rotated.previousBucketKey,
    limit: 5,
    windowMs: 60_000,
  });
  assert.equal(afterExpiry.allowed, true);
  assert.equal(afterExpiry.count, 1);
});

test("3. Starting policy thresholds match specification defaults", () => {
  const env = createEnv({
    NODE_ENV: "production",
    RATE_LIMIT_KEY_SECRET: VALID_TEST_SECRET_V1,
  });
  const config = buildPolicyConfig(env);
  assert.equal(config.apiGeneralAuth.limit, 240);
  assert.equal(config.apiGeneralAuth.windowMs, 60_000);
  assert.equal(config.apiGeneralAnon.limit, 90);
  assert.equal(config.apiGeneralAnon.windowMs, 60_000);
  assert.equal(config.authLogin.limit, 10);
  assert.equal(config.authLogin.windowMs, 900_000);
  assert.equal(config.authLoginPair.limit, 8);
  assert.equal(config.authLoginPair.windowMs, 900_000);
  assert.equal(config.authWriteStrict.limit, 5);
  assert.equal(config.authWriteStrict.windowMs, 3_600_000);
  assert.equal(config.publicSubmitPerForm.limit, 20);
  assert.equal(config.publicSubmitPerForm.windowMs, 900_000);
  assert.equal(config.publicSubmitGlobal.limit, 60);
  assert.equal(config.publicSubmitGlobal.windowMs, 900_000);
  assert.equal(config.publicReadAnon.limit, 60);
  assert.equal(config.publicReadAnon.windowMs, 60_000);
  assert.equal(config.publicReadAuth.limit, 180);
  assert.equal(config.publicReadAuth.windowMs, 60_000);
  assert.equal(config.expensiveOps.limit, 30);
  assert.equal(config.expensiveOps.windowMs, 60_000);
});

test("4. Real @trpc/client and OpenAPI REST 429 parsing, headers, and prod/production stack redaction", async () => {
  for (const nodeEnv of ["production", "prod"] as const) {
    await withRateLimitedServer(
      {
        envOverrides: {
          NODE_ENV: nodeEnv,
          RATE_LIMIT_API_GENERAL_ANON_MAX: "2",
        },
      },
      async (baseUrl) => {
        const observedHttp: Array<{ status: number; headers: Headers }> = [];
        const trpcClient = createTRPCProxyClient<ServerRouter>({
          links: [
            httpLink({
              url: `${baseUrl}/trpc`,
              fetch: async (url, init) => {
                const res = await fetch(url, init);
                observedHttp.push({ status: res.status, headers: res.headers });
                return res;
              },
            }),
          ],
        });

        // Request 1 & 2 allowed (signOut does not hit DB)
        const r1 = await trpcClient.auth.signOut.mutate({});
        assert.deepEqual(r1, { success: true });
        assert.equal(observedHttp[0]?.status, 200);
        assert.equal(observedHttp[0]?.headers.get("ratelimit-limit"), "2");
        assert.equal(observedHttp[0]?.headers.get("ratelimit-remaining"), "1");
        assert.ok(Number(observedHttp[0]?.headers.get("ratelimit-reset")) >= 1);

        const r2 = await trpcClient.auth.signOut.mutate({});
        assert.deepEqual(r2, { success: true });
        assert.equal(observedHttp[1]?.headers.get("ratelimit-remaining"), "0");

        // Request 3 hits 429 on /trpc via real @trpc/client
        await assert.rejects(
          () => trpcClient.auth.signOut.mutate({}),
          (err: unknown) => {
            assert.ok(err instanceof TRPCClientError);
            const data = err.data as Record<string, unknown>;
            assert.equal(data.code, "TOO_MANY_REQUESTS");
            assert.equal(data.httpStatus, 429);
            assert.equal(typeof data.retryAfter, "number");
            assert.ok((data.retryAfter as number) >= 1);
            assert.equal("stack" in data, false, `stack must be stripped in NODE_ENV=${nodeEnv}`);
            return true;
          },
        );
        assert.equal(observedHttp[2]?.status, 429);
        assert.equal(observedHttp[2]?.headers.get("ratelimit-remaining"), "0");
        assert.ok(Number(observedHttp[2]?.headers.get("retry-after")) >= 1);

        // Request 4 hits 429 on OpenAPI /api/* sharing the exact same apiGeneral bucket!
        const apiRes = await fetch(`${baseUrl}/api/authentication/signOut`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://app.example.com",
          },
          body: "{}",
        });
        assert.equal(apiRes.status, 429);
        assert.equal(apiRes.headers.get("access-control-allow-origin"), "https://app.example.com");
        assert.equal(apiRes.headers.get("access-control-allow-credentials"), "true");
        assert.ok(Number(apiRes.headers.get("retry-after")) >= 1);
        const apiJson = (await apiRes.json()) as {
          message: string;
          code: string;
          data: Record<string, unknown>;
        };
        assert.equal(apiJson.code, "TOO_MANY_REQUESTS");
        assert.equal(apiJson.data.code, "TOO_MANY_REQUESTS");
        assert.equal(apiJson.data.httpStatus, 429);
        assert.equal(typeof apiJson.data.retryAfter, "number");
        assert.equal("stack" in apiJson.data, false);
      },
    );
  }
});

test("5. Policy stacking & cross-mount /trpc and /api shared buckets (authLogin, publicSubmit, expensiveOps, malformed JSON)", async () => {
  await withRateLimitedServer(
    {
      envOverrides: {
        RATE_LIMIT_API_GENERAL_ANON_MAX: "8",
        RATE_LIMIT_AUTH_LOGIN_MAX: "3",
        RATE_LIMIT_AUTH_LOGIN_PAIR_MAX: "2",
        RATE_LIMIT_AUTH_WRITE_STRICT_MAX: "2",
        RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: "4",
        RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX: "2",
        RATE_LIMIT_PUBLIC_READ_ANON_MAX: "3",
        RATE_LIMIT_EXPENSIVE_OPS_MAX: "2",
      },
    },
    async (baseUrl) => {
      // Interleave /trpc and /api login with missing password (Zod fails 400 before DB, rate limiter still runs!)
      const r1 = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "User@Example.COM" }),
      });
      assert.equal(r1.status, 400);

      const r2 = await fetch(`${baseUrl}/api/authentication/signInUserWithEmailAndPassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: " user@example.com " }),
      });
      assert.equal(r2.status, 400);

      // 3rd call for same email hits authLoginPair (limit 2) on /trpc
      const r3 = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "user@example.com" }),
      });
      assert.equal(r3.status, 429);

      // Unrelated route signOut still succeeds because apiGeneral only used 3 of 8
      const rSignOut = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(rSignOut.status, 200);

      // Malformed JSON and oversized (>1MB) bodies still consume apiGeneral BEFORE express.json()
      const rMalformed = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      });
      assert.equal(rMalformed.status, 400);
      assert.equal(rMalformed.headers.get("ratelimit-limit"), "8");

      // Exhaust remaining apiGeneral (5 consumed so far: r1, r2, r3, rSignOut, rMalformed -> 3 left)
      for (let i = 0; i < 3; i++) {
        const res = await fetch(`${baseUrl}/trpc/auth.signOut`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(res.status, 200);
      }

      // Now apiGeneral is exhausted -> blocks authWriteStrict / submitForm / getForm / expensiveOps
      const blockedReg = await fetch(`${baseUrl}/api/authentication/createUserWithEmailAndPassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(blockedReg.status, 429);

      // Health endpoints remain completely exempt!
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const rootRes = await fetch(`${baseUrl}/`);
      assert.equal(rootRes.status, 200);
    },
  );

  // Separate server for publicSubmitGlobal + publicSubmitPerForm triple-stacking across /trpc & /api
  await withRateLimitedServer(
    {
      envOverrides: {
        RATE_LIMIT_API_GENERAL_ANON_MAX: "20",
        RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: "3",
        RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX: "2",
      },
    },
    async (baseUrl) => {
      const formA = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
      const formB = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";

      // 2 calls to Form A (one via /trpc, one via /api) exhaust per-form limit (2)
      const a1 = await fetch(`${baseUrl}/trpc/form.submitForm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formId: formA, values: [] }),
      });
      assert.equal(a1.status, 400);

      const a2 = await fetch(`${baseUrl}/api/form/submitForm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formId: formA, values: [] }),
      });
      assert.equal(a2.status, 400);

      // 3rd call to Form A blocked by publicSubmitPerForm
      const a3 = await fetch(`${baseUrl}/trpc/form.submitForm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formId: formA, values: [] }),
      });
      assert.equal(a3.status, 429);

      // Form B is still allowed once (global count: a1, a2, a3? Wait: a3 hit publicSubmitGlobal before perForm!)
      // Wait: a1 (global=1, formA=1), a2 (global=2, formA=2), a3 (global=3, formA=3 -> 429) -> so global=3!
      // Therefore Form B now hits publicSubmitGlobal (3)! Let's test Form B on a fresh 4-global server or verify here:
      const bBlockedByGlobal = await fetch(`${baseUrl}/api/form/submitForm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formId: formB, values: [] }),
      });
      assert.equal(bBlockedByGlobal.status, 429);
    },
  );

  // Verify Form B succeeds after Form A hits perForm=2 when global=4
  await withRateLimitedServer(
    {
      envOverrides: {
        RATE_LIMIT_API_GENERAL_ANON_MAX: "20",
        RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: "4",
        RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX: "2",
      },
    },
    async (baseUrl) => {
      const formA = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
      const formB = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";

      for (const path of ["/trpc/form.submitForm", "/api/form/submitForm"]) {
        const res = await fetch(`${baseUrl}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: formA, values: [] }),
        });
        assert.equal(res.status, 400);
      }

      // 3rd call to Form A blocked by perForm
      const a3 = await fetch(`${baseUrl}/trpc/form.submitForm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formId: formA, values: [] }),
      });
      assert.equal(a3.status, 429);

      // Form B still allowed (global count was 3 < 4)
      const b1 = await fetch(`${baseUrl}/api/form/submitForm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formId: formB, values: [] }),
      });
      assert.equal(b1.status, 400);

      // Next Form B blocked by global (4)
      const b2 = await fetch(`${baseUrl}/api/form/submitForm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formId: formB, values: [] }),
      });
      assert.equal(b2.status, 429);
    },
  );
});

test("6. Storage failure fails closed with 503 across /trpc & /api (real tRPC client, CORS, health exempt, no MemoryStore fallback)", async () => {
  const failingStore: RateLimitStore = {
    kind: "postgres",
    consume: async () => {
      throw Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" });
    },
  };

  for (const nodeEnv of ["production", "prod"] as const) {
    await withRateLimitedServer(
      {
        envOverrides: { NODE_ENV: nodeEnv },
        store: failingStore,
      },
      async (baseUrl) => {
        const observedHttp: number[] = [];
        const trpcClient = createTRPCProxyClient<ServerRouter>({
          links: [
            httpLink({
              url: `${baseUrl}/trpc`,
              fetch: async (url, init) => {
                const res = await fetch(url, init);
                observedHttp.push(res.status);
                return res;
              },
            }),
          ],
        });

        // Real @trpc/client receives SERVICE_UNAVAILABLE (503) with no internal DB leak or stack
        await assert.rejects(
          () => trpcClient.auth.signOut.mutate({}),
          (err: unknown) => {
            assert.ok(err instanceof TRPCClientError);
            const data = err.data as Record<string, unknown>;
            assert.equal(data.code, "SERVICE_UNAVAILABLE");
            assert.equal(data.httpStatus, 503);
            assert.equal("stack" in data, false);
            assert.equal(err.message.includes("ECONNREFUSED"), false);
            assert.equal(err.message.includes("10.0.0.5"), false);
            return true;
          },
        );
        assert.equal(observedHttp[0], 503);

        // OpenAPI /api/* receives 503 with CORS headers for allowed origin and no CORS for disallowed origin
        for (const path of [
          "/api/authentication/signOut",
          "/api/authentication/signInUserWithEmailAndPassword",
          "/api/form/submitForm",
          "/api/form/getForm",
        ]) {
          const allowedRes = await fetch(`${baseUrl}${path}`, {
            method: path.endsWith("getForm") ? "GET" : "POST",
            headers: {
              Origin: "https://app.example.com",
              "Content-Type": "application/json",
            },
            body: path.endsWith("getForm") ? undefined : "{}",
          });
          assert.equal(allowedRes.status, 503);
          assert.equal(allowedRes.headers.get("access-control-allow-origin"), "https://app.example.com");
          assert.equal(allowedRes.headers.get("access-control-allow-credentials"), "true");
          const body = (await allowedRes.json()) as {
            code: string;
            message: string;
            data: Record<string, unknown>;
          };
          assert.equal(body.code, "SERVICE_UNAVAILABLE");
          assert.equal(body.data.httpStatus, 503);
          assert.equal("stack" in body.data, false);
          assert.equal(JSON.stringify(body).includes("ECONNREFUSED"), false);

          const disallowedRes = await fetch(`${baseUrl}${path}`, {
            method: path.endsWith("getForm") ? "GET" : "POST",
            headers: { Origin: "https://evil.example.com" },
          });
          assert.equal(disallowedRes.status, 503);
          assert.equal(disallowedRes.headers.get("access-control-allow-origin"), null);
        }

        // Health endpoints remain 200 even when rate-limit store is completely down
        assert.equal((await fetch(`${baseUrl}/`)).status, 200);
        assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
      },
    );
  }
});

test("7. Verified JWT identity vs forged cookie, TRUST_PROXY isolation, shadow mode, and batching rejection", async () => {
  // 7a. Verified JWT vs forged cookie
  await withRateLimitedServer(
    {
      envOverrides: {
        RATE_LIMIT_API_GENERAL_ANON_MAX: "2",
        RATE_LIMIT_API_GENERAL_AUTH_MAX: "4",
      },
    },
    async (baseUrl) => {
      const userCookie = makeSignedAuthCookie("11111111-1111-4111-a111-111111111111");
      const forgedCookie = `${AUTHENTICATION_COOKIE_NAME}=forged.jwt.token`;

      // Forged cookie falls back to anon IP bucket (limit 2)
      assert.equal(
        (await fetch(`${baseUrl}/trpc/auth.signOut`, { method: "POST", headers: { Cookie: forgedCookie, "Content-Type": "application/json" }, body: "{}" })).status,
        200,
      );
      assert.equal(
        (await fetch(`${baseUrl}/trpc/auth.signOut`, { method: "POST", headers: { Cookie: forgedCookie, "Content-Type": "application/json" }, body: "{}" })).status,
        200,
      );
      assert.equal(
        (await fetch(`${baseUrl}/trpc/auth.signOut`, { method: "POST", headers: { Cookie: forgedCookie, "Content-Type": "application/json" }, body: "{}" })).status,
        429,
      );

      // Verified JWT uses distinct userId bucket with authenticated limit (4)
      for (let i = 0; i < 4; i++) {
        const res = await fetch(`${baseUrl}/trpc/auth.signOut`, {
          method: "POST",
          headers: { Cookie: userCookie, "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("ratelimit-limit"), "4");
      }
      assert.equal(
        (await fetch(`${baseUrl}/trpc/auth.signOut`, { method: "POST", headers: { Cookie: userCookie, "Content-Type": "application/json" }, body: "{}" })).status,
        429,
      );

      // Batching rejection (?batch=1 -> 400) using a fresh verified user so apiGeneral admits it to tRPC
      const batchUserCookie = makeSignedAuthCookie("22222222-2222-4222-a222-222222222222");
      const batchRes = await fetch(`${baseUrl}/trpc/auth.signOut,auth.signOut?batch=1`, {
        method: "POST",
        headers: { Cookie: batchUserCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ "0": {}, "1": {} }),
      });
      assert.equal(batchRes.status, 400);
      assert.equal(batchRes.headers.get("ratelimit-limit"), "4");
      assert.equal(batchRes.headers.get("ratelimit-remaining"), "3");
    },
  );

  // 7b. TRUST_PROXY=false ignores spoofed X-Forwarded-For; TRUST_PROXY=1 isolates rightmost IP
  await withRateLimitedServer(
    {
      envOverrides: {
        TRUST_PROXY: "false",
        RATE_LIMIT_API_GENERAL_ANON_MAX: "2",
      },
    },
    async (baseUrl) => {
      const r1 = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "X-Forwarded-For": "198.51.100.1", "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(r1.status, 200);
      const r2 = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "X-Forwarded-For": "198.51.100.2", "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(r2.status, 200);
      // 3rd request with a different spoofed header still shares 127.0.0.1 bucket
      const r3 = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "X-Forwarded-For": "198.51.100.3", "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(r3.status, 429);
    },
  );

  await withRateLimitedServer(
    {
      envOverrides: {
        TRUST_PROXY: "1",
        RATE_LIMIT_API_GENERAL_ANON_MAX: "2",
      },
    },
    async (baseUrl) => {
      // Two requests from real client 203.0.113.10 with different spoofed leftmost IPs share bucket
      for (const spoofed of ["192.0.2.1", "192.0.2.2"]) {
        const res = await fetch(`${baseUrl}/trpc/auth.signOut`, {
          method: "POST",
          headers: { "X-Forwarded-For": `${spoofed}, 203.0.113.10`, "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(res.status, 200);
      }
      const blocked = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "X-Forwarded-For": "192.0.2.3, 203.0.113.10", "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(blocked.status, 429);

      // Distinct client 203.0.113.11 is unaffected
      const otherClient = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "X-Forwarded-For": "192.0.2.3, 203.0.113.11", "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(otherClient.status, 200);
    },
  );

  // 7c. Shadow mode counts in store without blocking
  await withRateLimitedServer(
    {
      envOverrides: {
        RATE_LIMIT_ENFORCE: "false",
        RATE_LIMIT_ALLOW_SHADOW_IN_PROD: "true",
        RATE_LIMIT_API_GENERAL_ANON_MAX: "1",
      },
    },
    async (baseUrl) => {
      const res1 = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(res1.status, 200);
      const res2 = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(res2.status, 200);
      assert.equal(res2.headers.get("ratelimit-remaining"), "0");
    },
  );
});

test("buildRateLimitCheckResult computes earliest Retry-After across both expiry orderings and counter distributions", () => {
  const evaluatedAt = new Date("2026-11-27T12:00:00.000Z");
  const earlier = new Date("2026-11-27T12:00:10.000Z"); // +10s
  const later = new Date("2026-11-27T12:00:40.000Z"); // +40s

  // Ordering A: previousExpiresAt <= currentExpiresAt (previous expires at +10s, current at +40s)
  // Case A1: prevCount=4, currentCount=2 (total=6 > 5), currentCount < limit -> unlocks at earlier (+10s)
  const prevFirstCurrentBelowLimit = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 2,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 4,
    previousExpiresAt: earlier,
  });
  assert.equal(prevFirstCurrentBelowLimit.allowed, false);
  assert.equal(prevFirstCurrentBelowLimit.windowExpiresAt.getTime(), earlier.getTime());
  assert.equal(prevFirstCurrentBelowLimit.retryAfterSeconds, 10);

  // Case A2: prevCount=5, currentCount=1 (total=6 > 5), currentCount < limit -> unlocks at earlier (+10s)
  const prevAtLimitCurrentBelowLimit = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 1,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 5,
    previousExpiresAt: earlier,
  });
  assert.equal(prevAtLimitCurrentBelowLimit.allowed, false);
  assert.equal(prevAtLimitCurrentBelowLimit.windowExpiresAt.getTime(), earlier.getTime());
  assert.equal(prevAtLimitCurrentBelowLimit.retryAfterSeconds, 10);

  // Case A3: prevCount=4, currentCount=5 (total=9 > 5), currentCount >= limit -> must wait until later (+40s)
  const prevFirstCurrentAtLimit = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 5,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 4,
    previousExpiresAt: earlier,
  });
  assert.equal(prevFirstCurrentAtLimit.allowed, false);
  assert.equal(prevFirstCurrentAtLimit.windowExpiresAt.getTime(), later.getTime());
  assert.equal(prevFirstCurrentAtLimit.retryAfterSeconds, 40);

  // Case A4: prevCount=1, currentCount=5 (total=6 > 5), currentCount >= limit -> must wait until later (+40s)
  const prevBelowLimitCurrentAtLimit = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 5,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 1,
    previousExpiresAt: earlier,
  });
  assert.equal(prevBelowLimitCurrentAtLimit.allowed, false);
  assert.equal(prevBelowLimitCurrentAtLimit.windowExpiresAt.getTime(), later.getTime());
  assert.equal(prevBelowLimitCurrentAtLimit.retryAfterSeconds, 40);

  // Ordering B: currentExpiresAt < previousExpiresAt (current expires at +10s, previous at +40s)
  // Case B1: currentCount=4, prevCount=2 (total=6 > 5), prevCount < limit -> unlocks at earlier (+10s)
  const currentFirstPrevBelowLimit = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 4,
    currentExpiresAt: earlier,
    evaluatedAt,
    previousCount: 2,
    previousExpiresAt: later,
  });
  assert.equal(currentFirstPrevBelowLimit.allowed, false);
  assert.equal(currentFirstPrevBelowLimit.windowExpiresAt.getTime(), earlier.getTime());
  assert.equal(currentFirstPrevBelowLimit.retryAfterSeconds, 10);

  // Case B2: currentCount=2, prevCount=5 (total=7 > 5), prevCount >= limit -> must wait until later (+40s)
  const currentFirstPrevAtLimit = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 2,
    currentExpiresAt: earlier,
    evaluatedAt,
    previousCount: 5,
    previousExpiresAt: later,
  });
  assert.equal(currentFirstPrevAtLimit.allowed, false);
  assert.equal(currentFirstPrevAtLimit.windowExpiresAt.getTime(), later.getTime());
  assert.equal(currentFirstPrevAtLimit.retryAfterSeconds, 40);

  // Active previous window + combined count above limit -> blocked (count=6, remaining=0)
  const activePrevCombinedBlocked = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 4,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 2,
    previousExpiresAt: earlier,
  });
  assert.equal(activePrevCombinedBlocked.allowed, false);
  assert.equal(activePrevCombinedBlocked.count, 6);
  assert.equal(activePrevCombinedBlocked.remaining, 0);
  assert.equal(activePrevCombinedBlocked.windowExpiresAt.getTime(), earlier.getTime());
  assert.equal(activePrevCombinedBlocked.retryAfterSeconds, 10);

  // Expired previous window + currentCount below limit -> previousCount ignored, allowed
  const expiredPrevAllowed = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 4,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 2,
    previousExpiresAt: new Date("2026-11-27T11:59:59.000Z"),
  });
  assert.equal(expiredPrevAllowed.allowed, true);
  assert.equal(expiredPrevAllowed.count, 4);
  assert.equal(expiredPrevAllowed.remaining, 1);
  assert.equal(expiredPrevAllowed.retryAfterSeconds, 0);
  assert.equal(expiredPrevAllowed.windowExpiresAt.getTime(), later.getTime());

  // Previous expiry equal to evaluatedAt is expired -> previousCount ignored, allowed
  const equalExpiryPrevIgnored = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 4,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 2,
    previousExpiresAt: new Date(evaluatedAt.getTime()),
  });
  assert.equal(equalExpiryPrevIgnored.allowed, true);
  assert.equal(equalExpiryPrevIgnored.count, 4);
  assert.equal(equalExpiryPrevIgnored.remaining, 1);
  assert.equal(equalExpiryPrevIgnored.retryAfterSeconds, 0);
  assert.equal(equalExpiryPrevIgnored.windowExpiresAt.getTime(), later.getTime());

  // Missing previous expiry (null / undefined) + previousCount supplied -> previousCount ignored
  const nullExpiryPrevIgnored = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 4,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 3,
    previousExpiresAt: null,
  });
  assert.equal(nullExpiryPrevIgnored.allowed, true);
  assert.equal(nullExpiryPrevIgnored.count, 4);
  assert.equal(nullExpiryPrevIgnored.remaining, 1);
  assert.equal(nullExpiryPrevIgnored.retryAfterSeconds, 0);

  const undefinedExpiryPrevIgnored = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 6,
    currentExpiresAt: earlier,
    evaluatedAt,
    previousCount: 3,
  });
  assert.equal(undefinedExpiryPrevIgnored.allowed, false);
  assert.equal(undefinedExpiryPrevIgnored.count, 6);
  assert.equal(undefinedExpiryPrevIgnored.remaining, 0);
  assert.equal(undefinedExpiryPrevIgnored.windowExpiresAt.getTime(), earlier.getTime());
  assert.equal(undefinedExpiryPrevIgnored.retryAfterSeconds, 10);

  // Expired previous window is also ignored when currentCount exceeds limit
  const expiredPrevBlockedByCurrent = buildRateLimitCheckResult({
    limit: 5,
    currentCount: 6,
    currentExpiresAt: later,
    evaluatedAt,
    previousCount: 2,
    previousExpiresAt: new Date("2026-11-27T11:59:59.000Z"),
  });
  assert.equal(expiredPrevBlockedByCurrent.allowed, false);
  assert.equal(expiredPrevBlockedByCurrent.count, 6);
  assert.equal(expiredPrevBlockedByCurrent.remaining, 0);
  assert.equal(expiredPrevBlockedByCurrent.windowExpiresAt.getTime(), later.getTime());
  assert.equal(expiredPrevBlockedByCurrent.retryAfterSeconds, 40);
});

test("extractProcedureInput supports tRPC v11 httpLink JSON bodies, query input strings, and OpenAPI query params", () => {
  assert.deepEqual(
    extractProcedureInput({
      body: { email: "User@Example.com", password: "Password123!" },
      query: {},
    } as unknown as Request),
    { email: "User@Example.com", password: "Password123!" },
  );

  assert.deepEqual(
    extractProcedureInput({
      body: undefined,
      query: {
        input: JSON.stringify({ formId: "11111111-1111-4111-a111-111111111111" }),
      },
    } as unknown as Request),
    { formId: "11111111-1111-4111-a111-111111111111" },
  );

  assert.deepEqual(
    extractProcedureInput({
      body: undefined,
      query: { formId: "22222222-2222-4222-a222-222222222222" },
    } as unknown as Request),
    { formId: "22222222-2222-4222-a222-222222222222" },
  );

  assert.deepEqual(
    extractProcedureInput({
      body: { json: { email: "Wrapped@Example.com" }, meta: { values: {} } },
      query: {},
    } as unknown as Request),
    { email: "Wrapped@Example.com" },
  );

  assert.deepEqual(
    extractProcedureInput({
      body: undefined,
      query: {
        input: JSON.stringify({ json: { formId: "33333333-3333-4333-a333-333333333333" } }),
      },
    } as unknown as Request),
    { formId: "33333333-3333-4333-a333-333333333333" },
  );

  // Flat OpenAPI query inputs (including a literal `json` key) must not be unwrapped
  assert.deepEqual(
    extractProcedureInput({
      body: undefined,
      query: { json: { literal: "value" }, formId: "44444444-4444-4444-a444-444444444444" },
    } as unknown as Request),
    { json: { literal: "value" }, formId: "44444444-4444-4444-a444-444444444444" },
  );

  assert.deepEqual(
    extractProcedureInput({
      body: undefined,
      query: { input: "non-json-openapi-param", formId: "55555555-5555-4555-a555-555555555555" },
    } as unknown as Request),
    { input: "non-json-openapi-param", formId: "55555555-5555-4555-a555-555555555555" },
  );

  assert.equal(
    extractProcedureInput({
      body: [{ batch: 1 }],
      query: { input: "{not-json" },
    } as unknown as Request),
    null,
  );
});

test("real @trpc/client httpLink login extracts email and shares authLogin & authLoginPair counters with OpenAPI", async () => {
  const originalSignIn = userService.signInUserWithEmailAndPassword;
  userService.signInUserWithEmailAndPassword = async () => ({
    id: "00000000-0000-4000-8000-000000000101",
    token: "mock-jwt-token",
  });

  try {
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "20",
          RATE_LIMIT_AUTH_LOGIN_MAX: "5",
          RATE_LIMIT_AUTH_LOGIN_PAIR_MAX: "3",
          RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED: "true",
        },
      },
      async (baseUrl) => {
        const client = createTRPCProxyClient<ServerRouter>({
          links: [httpLink({ url: `${baseUrl}/trpc` })],
        });

        // Requests 1 & 2 via @trpc/client httpLink for Alice
        const r1 = await client.auth.signInUserWithEmailAndPassword.mutate({
          email: "Alice@Example.com",
          password: "Password123!",
        });
        assert.ok(r1);

        const r2 = await client.auth.signInUserWithEmailAndPassword.mutate({
          email: "alice@example.com",
          password: "Password123!",
        });
        assert.ok(r2);

        // Request 3 via OpenAPI shares the canonicalized (IP + alice@example.com) bucket
        const openApiRes = await fetch(
          `${baseUrl}/api/authentication/signInUserWithEmailAndPassword`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: "alice@example.com",
              password: "Password123!",
            }),
          },
        );
        assert.equal(openApiRes.status, 200);
        assert.equal(openApiRes.headers.get("ratelimit-limit"), "3");
        assert.equal(openApiRes.headers.get("ratelimit-remaining"), "0");

        // Request 4 via @trpc/client httpLink for Alice hits authLoginPair limit (429)
        await assert.rejects(
          () =>
            client.auth.signInUserWithEmailAndPassword.mutate({
              email: "ALICE@example.com",
              password: "Password123!",
            }),
          (err: unknown) => {
            assert.ok(err instanceof TRPCClientError);
            const data = err.data as {
              code?: string;
              httpStatus?: number;
              retryAfter?: number;
            };
            assert.equal(data.code, "TOO_MANY_REQUESTS");
            assert.equal(data.httpStatus, 429);
            assert.equal(typeof data.retryAfter, "number");
            assert.ok((data.retryAfter ?? 0) >= 1);
            return true;
          },
        );

        // Different email from the same IP still succeeds up to authLogin limit
        // (requests 1-3 Alice succeeded + request 4 Alice consumed authLogin before failing pair check = 4; 5th succeeds).
        await client.auth.signInUserWithEmailAndPassword.mutate({
          email: "bob@example.com",
          password: "Password123!",
        });

        // 6th attempt hits per-IP authLogin limit (5)
        await assert.rejects(
          () =>
            client.auth.signInUserWithEmailAndPassword.mutate({
              email: "carol@example.com",
              password: "Password123!",
            }),
          (err: unknown) => {
            assert.ok(err instanceof TRPCClientError);
            const data = err.data as { code?: string; httpStatus?: number };
            assert.equal(data.code, "TOO_MANY_REQUESTS");
            assert.equal(data.httpStatus, 429);
            return true;
          },
        );
      },
    );
  } finally {
    userService.signInUserWithEmailAndPassword = originalSignIn;
  }
});

test("real @trpc/client httpLink submitForm extracts formId and shares per-form and global counters with OpenAPI", async () => {
  const originalSubmitForm = formSubmissionService.submitForm;
  formSubmissionService.submitForm = async () => ({
    id: "00000000-0000-4000-8000-000000000202",
  });

  const formALower = "11111111-1111-4111-a111-111111111111";
  const formAUpper = "11111111-1111-4111-A111-111111111111";
  const formB = "22222222-2222-4222-a222-222222222222";
  const formC = "33333333-3333-4333-a333-333333333333";
  const fieldId = "44444444-4444-4444-a444-444444444444";

  try {
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "20",
          RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX: "2",
          RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: "4",
        },
      },
      async (baseUrl) => {
        const client = createTRPCProxyClient<ServerRouter>({
          links: [httpLink({ url: `${baseUrl}/trpc` })],
        });

        // Request 1 via @trpc/client httpLink on formA (uppercase UUID gets canonicalized)
        const s1 = await client.form.submitForm.mutate({
          formId: formAUpper,
          values: [{ formFieldId: fieldId, value: "answer-1" }],
        });
        assert.ok(s1);

        // Request 2 via OpenAPI shares canonical (IP + formA) per-form bucket and global bucket
        const openApiRes = await fetch(`${baseUrl}/api/form/submitForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            formId: formALower,
            values: [{ formFieldId: fieldId, value: "answer-2" }],
          }),
        });
        assert.equal(openApiRes.status, 200);
        assert.equal(openApiRes.headers.get("ratelimit-limit"), "2");
        assert.equal(openApiRes.headers.get("ratelimit-remaining"), "0");

        // Request 3 via @trpc/client httpLink on formA is blocked by per-form limit (2)
        await assert.rejects(
          () =>
            client.form.submitForm.mutate({
              formId: formALower,
              values: [{ formFieldId: fieldId, value: "answer-3" }],
            }),
          (err: unknown) => {
            assert.ok(err instanceof TRPCClientError);
            const data = err.data as {
              code?: string;
              httpStatus?: number;
              retryAfter?: number;
            };
            assert.equal(data.code, "TOO_MANY_REQUESTS");
            assert.equal(data.httpStatus, 429);
            assert.equal(typeof data.retryAfter, "number");
            assert.ok((data.retryAfter ?? 0) >= 1);
            return true;
          },
        );

        // Submission to formB succeeds for global request 4 (1-2 formA succeeded + request 3 formA consumed global before failing per-form check)
        await client.form.submitForm.mutate({
          formId: formB,
          values: [{ formFieldId: fieldId, value: "answer-4" }],
        });

        // Submission to formC hits global per-IP submit limit (4)
        await assert.rejects(
          () =>
            client.form.submitForm.mutate({
              formId: formC,
              values: [{ formFieldId: fieldId, value: "answer-6" }],
            }),
          (err: unknown) => {
            assert.ok(err instanceof TRPCClientError);
            const data = err.data as { code?: string; httpStatus?: number };
            assert.equal(data.code, "TOO_MANY_REQUESTS");
            assert.equal(data.httpStatus, 429);
            return true;
          },
        );
      },
    );
  } finally {
    formSubmissionService.submitForm = originalSubmitForm;
  }
});

test("real @trpc/client v11 GET query serialization and {json} wrapper extraction work alongside flat OpenAPI queries", async () => {
  const originalGetFormById = formService.getFormById;
  formService.getFormById = async () => null;
  const formId = "11111111-1111-4111-a111-111111111111";

  try {
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "20",
          RATE_LIMIT_PUBLIC_READ_ANON_MAX: "2",
        },
      },
      async (baseUrl) => {
        const observedRequests: Array<{ method: string; inputParam: string | null; status: number }> = [];
        const client = createTRPCProxyClient<ServerRouter>({
          links: [
            httpLink({
              url: `${baseUrl}/trpc`,
              fetch: async (url, init) => {
                const parsedUrl = new URL(url.toString());
                const res = await fetch(url, init);
                observedRequests.push({
                  method: init?.method ?? "GET",
                  inputParam: parsedUrl.searchParams.get("input"),
                  status: res.status,
                });
                return res;
              },
            }),
          ],
        });

        // Requests 1 & 2 via real @trpc/client v11 httpLink GET query
        assert.equal(await client.form.getForm.query({ formId }), null);
        assert.equal(await client.form.getForm.query({ formId }), null);
        assert.equal(observedRequests[0]?.method, "GET");
        assert.equal(observedRequests[0]?.inputParam, JSON.stringify({ formId }));
        assert.equal(observedRequests[0]?.status, 200);
        assert.equal(observedRequests[1]?.status, 200);

        // Request 3 hits publicReadAnon (2) via real @trpc/client GET
        await assert.rejects(
          () => client.form.getForm.query({ formId }),
          (err: unknown) => {
            assert.ok(err instanceof TRPCClientError);
            const data = err.data as { code?: string; httpStatus?: number; retryAfter?: number };
            assert.equal(data.code, "TOO_MANY_REQUESTS");
            assert.equal(data.httpStatus, 429);
            assert.ok((data.retryAfter ?? 0) >= 1);
            return true;
          },
        );
        assert.equal(observedRequests[2]?.status, 429);

        // OpenAPI GET with flat query param shares the same publicReadAnon bucket
        const openApiGetRes = await fetch(`${baseUrl}/api/form/getForm?formId=${formId}`);
        assert.equal(openApiGetRes.status, 429);
      },
    );
  } finally {
    formService.getFormById = originalGetFormById;
  }

  // Verify real @trpc/client v11 GET with a `{ json: ... }` transformer wrapper against Express req.query
  const capturedInputs: Array<Record<string, unknown> | null> = [];
  const probeApp = express();
  probeApp.get("/trpc/{*path}", (req, res) => {
    capturedInputs.push(extractProcedureInput(req));
    res.json({ result: { data: { json: { ok: true } } } });
  });
  probeApp.get("/api/form/getForm", (req, res) => {
    capturedInputs.push(extractProcedureInput(req));
    res.json({ ok: true });
  });

  const probeServer = http.createServer(probeApp);
  await new Promise<void>((resolve) => {
    probeServer.listen(0, "127.0.0.1", () => resolve());
  });

  try {
    const port = (probeServer.address() as AddressInfo).port;
    const probeBaseUrl = `http://127.0.0.1:${port}`;
    let wrappedWireInput: string | null = null;

    const transformerClient = createTRPCUntypedClient({
      links: [
        httpLink({
          url: `${probeBaseUrl}/trpc`,
          transformer: {
            serialize: (value) => ({ json: value }),
            deserialize: (value) => (value as { json: unknown }).json,
          },
          fetch: async (url, init) => {
            wrappedWireInput = new URL(url.toString()).searchParams.get("input");
            return fetch(url, init);
          },
        }),
      ],
    });

    await transformerClient.query("form.getForm", { formId });
    assert.equal(wrappedWireInput, JSON.stringify({ json: { formId } }));
    assert.deepEqual(capturedInputs[0], { formId });

    // Flat OpenAPI query input on the same Express parser remains intact (Express v5 uses null-prototype req.query)
    await fetch(`${probeBaseUrl}/api/form/getForm?formId=${formId}&extra=keep`);
    assert.deepEqual({ ...capturedInputs[1] }, { formId, extra: "keep" });
  } finally {
    await new Promise<void>((resolve, reject) => {
      probeServer.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

test("PostgresRateLimitStore enforces operation deadline across hung transactions and cleanupExpired", async () => {
  const executedStatements: string[] = [];
  let rejectLateTx!: (err: Error) => void;

  const hangingDatabase: RateLimitDatabase = {
    transaction: async <T>() =>
      new Promise<T>((_resolve, reject) => {
        rejectLateTx = reject;
      }),
    execute: (async () => {
      throw new Error("Unexpected direct execute outside transaction");
    }) as unknown as RateLimitDatabase["execute"],
  };

  const hangingStore = new PostgresRateLimitStore({
    database: hangingDatabase,
    cleanupIntervalHits: 0,
    storeTimeoutMs: 60,
  });

  const consumeStart = Date.now();
  await assert.rejects(
    () =>
      hangingStore.consume({
        bucketKey: `v1:apiGeneral:${"a".repeat(64)}`,
        limit: 10,
        windowMs: 60_000,
      }),
    (err: unknown) => err instanceof RateLimitStoreTimeoutError && err.code === "ETIMEDOUT",
  );
  assert.ok(Date.now() - consumeStart < 300);

  // Trigger late rejection from the hung transaction to confirm no unhandled rejection escapes
  rejectLateTx(new Error("late socket teardown"));

  const cleanupStart = Date.now();
  await assert.rejects(
    () => hangingStore.cleanupExpired(10),
    (err: unknown) => err instanceof RateLimitStoreTimeoutError && err.code === "ETIMEDOUT",
  );
  assert.ok(Date.now() - cleanupStart < 300);
  rejectLateTx(new Error("late cleanup socket teardown"));

  // Verify cleanupExpired runs inside a transaction and sets transaction-local lock_timeout & statement_timeout
  const recordingDatabase: RateLimitDatabase = {
    transaction: async <T>(fn: (tx: RateLimitDbExecutor) => Promise<T>) => {
      const tx: RateLimitDbExecutor = {
        execute: (async (query: unknown) => {
          const chunks =
            typeof query === "object" && query !== null && "queryChunks" in query
              ? (query as { queryChunks: Array<{ value?: string[] }> }).queryChunks
              : [];
          const sqlText = chunks
            .flatMap((c) => (Array.isArray(c.value) ? c.value : []))
            .join("?");
          executedStatements.push(sqlText);
          return { rowCount: 3, rows: [] };
        }) as unknown as RateLimitDbExecutor["execute"],
      };
      return fn(tx);
    },
    execute: (async () => {
      throw new Error("cleanupExpired should execute inside a transaction");
    }) as unknown as RateLimitDatabase["execute"],
  };

  const recordingStore = new PostgresRateLimitStore({
    database: recordingDatabase,
    cleanupIntervalHits: 0,
    storeTimeoutMs: 500,
  });

  const deleted = await recordingStore.cleanupExpired(25);
  assert.equal(deleted, 3);
  assert.equal(executedStatements.length, 2);
  assert.ok(executedStatements[0]?.includes("set_config('lock_timeout'"));
  assert.ok(executedStatements[0]?.includes("set_config('statement_timeout'"));
  assert.ok(executedStatements[1]?.includes("DELETE FROM rate_limit_buckets"));
});

test("22. Canonical procedure resolution decodes single-segment encodings and rejects malformed/nested/double-encoded tRPC paths", () => {
  // Single-pass valid percent encoding resolves to the canonical procedure
  assert.deepEqual(
    inspectCanonicalProcedurePath("trpc", "POST", "/auth.signInUserWithEmailAndPasswor%64"),
    { status: "matched", procedure: "auth.signInUserWithEmailAndPassword" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("trpc", "GET", "/form.%67etForm"),
    { status: "matched", procedure: "form.getForm" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("trpc", "POST", "/form.sub%6ditForm"),
    { status: "matched", procedure: "form.submitForm" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("trpc", "POST", "/form.dupl%69cateForm"),
    { status: "matched", procedure: "form.duplicateForm" },
  );

  // Unknown valid single-segment procedure remains unmatched (counts apiGeneral, hits tRPC 404)
  assert.deepEqual(
    inspectCanonicalProcedurePath("trpc", "GET", "/unknown.procedur%65"),
    { status: "unmatched" },
  );
  assert.equal(resolveCanonicalProcedure("trpc", "GET", "/unknown.procedur%65"), null);

  // Malformed encodings, encoded path separators, nested segments, trailing slashes, and double encodings are rejected
  const malformedTrpcPaths = [
    "/auth.signInUserWithEmailAndPassword%ZZ",
    "/auth.signInUserWithEmailAndPassword%2",
    "/auth.signInUserWithEmailAndPasswor%2564",
    "/prefix/auth.signInUserWithEmailAndPassword",
    "//auth.signInUserWithEmailAndPassword",
    "/auth.signInUserWithEmailAndPassword/",
    "/auth%2fsignInUserWithEmailAndPassword",
    "/auth%2FsignInUserWithEmailAndPassword",
    "/auth%5csignInUserWithEmailAndPassword",
    "/auth\\signInUserWithEmailAndPassword",
    "/auth.signOut%0a",
    "/auth.signOut%20",
    "/auth.signOut\0",
  ];
  for (const path of malformedTrpcPaths) {
    assert.deepEqual(
      inspectCanonicalProcedurePath("trpc", "POST", path),
      { status: "malformed" },
      `Expected malformed status for ${path}`,
    );
    assert.equal(resolveCanonicalProcedure("trpc", "POST", path), null);
  }

  // Canonical, lowercase, and mixed-case OpenAPI routing resolves identically; wrong methods & unknown routes stay unmatched; malformed paths stay rejected
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "POST", "/authentication/signInUserWithEmailAndPassword"),
    { status: "matched", procedure: "auth.signInUserWithEmailAndPassword" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "POST", "/authentication/signinuserwithemailandpassword"),
    { status: "matched", procedure: "auth.signInUserWithEmailAndPassword" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "POST", "/AUTHENTICATION/SignInUserWithEMAILAndPassword/"),
    { status: "matched", procedure: "auth.signInUserWithEmailAndPassword" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "POST", "/form/submitform"),
    { status: "matched", procedure: "form.submitForm" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "POST", "/form/createform"),
    { status: "matched", procedure: "form.createForm" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "GET", "/form/getForm"),
    { status: "matched", procedure: "form.getForm" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "GET", "/FORM/getform"),
    { status: "matched", procedure: "form.getForm" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "GET", "/authentication/signinuserwithemailandpassword"),
    { status: "unmatched" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "POST", "/form/unknownProcedure"),
    { status: "unmatched" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "GET", "/form%2fgetForm"),
    { status: "malformed" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "GET", "/form//getForm"),
    { status: "malformed" },
  );
  assert.deepEqual(
    inspectCanonicalProcedurePath("api", "POST", "/form/submitform%2564"),
    { status: "malformed" },
  );
});

test("23. Percent-encoded tRPC procedures share specialized buckets with canonical paths, malformed paths return 400 after apiGeneral, and unknown procedures return 404", async () => {
  const origSignIn = userService.signInUserWithEmailAndPassword;
  const origCreateUser = userService.createUserWithEmailAndPassword;
  const origSubmit = formSubmissionService.submitForm;
  const origGetForm = formService.getFormById;
  const origVerifyOwner = formService.verifyFormOwnership;
  const origDuplicate = formService.duplicateForm;

  const validFormId = "11111111-1111-4111-a111-111111111111";
  const upperFormId = "11111111-1111-4111-A111-111111111111";
  const otherFormId = "22222222-2222-4222-a222-222222222222";
  const userId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const userCookie = makeSignedAuthCookie(userId);

  userService.signInUserWithEmailAndPassword = async () => {
    throw new Error("Invalid email address or password");
  };
  userService.createUserWithEmailAndPassword = async ({ email }) => {
    throw new Error(`user with email ${email} already exists`);
  };
  formSubmissionService.submitForm = async () => {
    throw new TRPCError({ code: "NOT_FOUND", message: "Form not found" });
  };
  formService.getFormById = async () => null;
  formService.verifyFormOwnership = async () => true;
  formService.duplicateForm = async () => {
    throw new TRPCError({ code: "NOT_FOUND", message: "Form not found" });
  };

  try {
    // 23a. auth.signInUserWithEmailAndPassword & %64 share authLogin limit (limit=2)
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_AUTH_LOGIN_MAX: "2",
          RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED: "false",
        },
      },
      async (baseUrl) => {
        const body = JSON.stringify({ email: "victim@example.com", password: "wrong" });
        const canonical = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPassword`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(canonical.status, 401);

        const encoded = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPasswor%64?batch=0`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(encoded.status, 401);

        const blocked = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPasswor%64`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(blocked.status, 429);
        assert.ok(blocked.headers.get("retry-after"));
      },
    );

    // 23b. form.submitForm & form.sub%6ditForm share publicSubmitGlobal (limit=2)
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: "2",
          RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX: "10",
        },
      },
      async (baseUrl) => {
        const fieldId = "44444444-4444-4444-a444-444444444444";
        const body = JSON.stringify({
          formId: validFormId,
          values: [{ formFieldId: fieldId, value: "answer" }],
        });
        const canonical = await fetch(`${baseUrl}/trpc/form.submitForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(canonical.status, 404);

        const encoded = await fetch(`${baseUrl}/trpc/form.sub%6ditForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(encoded.status, 404);

        const blocked = await fetch(`${baseUrl}/trpc/form.sub%6ditForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(blocked.status, 429);
      },
    );

    // 23c. form.getForm & form.%67etForm share publicRead (limit=2)
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_PUBLIC_READ_ANON_MAX: "2",
        },
      },
      async (baseUrl) => {
        const input = encodeURIComponent(JSON.stringify({ formId: validFormId }));
        const canonical = await fetch(`${baseUrl}/trpc/form.getForm?input=${input}`);
        assert.equal(canonical.status, 200);

        const encoded = await fetch(`${baseUrl}/trpc/form.%67etForm?input=${input}`);
        assert.equal(encoded.status, 200);

        const blocked = await fetch(`${baseUrl}/trpc/form.%67etForm?input=${input}`);
        assert.equal(blocked.status, 429);
      },
    );

    // 23d. form.duplicateForm & form.dupl%69cateForm share expensiveOps (limit=2)
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_AUTH_MAX: "50",
          RATE_LIMIT_EXPENSIVE_OPS_MAX: "2",
        },
      },
      async (baseUrl) => {
        const body = JSON.stringify({ formId: validFormId });
        const canonical = await fetch(`${baseUrl}/trpc/form.duplicateForm`, {
          method: "POST",
          headers: { Cookie: userCookie, "Content-Type": "application/json" },
          body,
        });
        assert.equal(canonical.status, 404);

        const encoded = await fetch(`${baseUrl}/trpc/form.dupl%69cateForm`, {
          method: "POST",
          headers: { Cookie: userCookie, "Content-Type": "application/json" },
          body,
        });
        assert.equal(encoded.status, 404);

        const blocked = await fetch(`${baseUrl}/trpc/form.dupl%69cateForm`, {
          method: "POST",
          headers: { Cookie: userCookie, "Content-Type": "application/json" },
          body,
        });
        assert.equal(blocked.status, 429);
      },
    );

    // 23e. Malformed / nested / double-encoded paths return 400 (counting apiGeneral) & unknown procedure returns 404 (counting apiGeneral)
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "3",
        },
      },
      async (baseUrl) => {
        const r1 = await fetch(`${baseUrl}/trpc/prefix/auth.signInUserWithEmailAndPassword`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "a@b.com", password: "pw" }),
        });
        assert.equal(r1.status, 400);
        assert.equal(r1.headers.get("ratelimit-remaining"), "2");
        const j1 = (await r1.json()) as { error?: { message?: string } };
        assert.equal(j1.error?.message, "Invalid request path");

        const r2 = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPasswor%2564`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "a@b.com", password: "pw" }),
        });
        assert.equal(r2.status, 400);
        assert.equal(r2.headers.get("ratelimit-remaining"), "1");

        const r3 = await fetch(`${baseUrl}/trpc/unknown.proc`);
        assert.equal(r3.status, 404);
        assert.equal(r3.headers.get("ratelimit-remaining"), "0");

        const r4 = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPassword%ZZ`);
        assert.equal(r4.status, 429);
      },
    );

    // 23f. Direct HTTP test for authWriteStrict across canonical & percent-encoded tRPC paths (limit=2)
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_AUTH_WRITE_STRICT_MAX: "2",
        },
      },
      async (baseUrl) => {
        const body = JSON.stringify({ email: "strict@example.com", password: "ValidPassword123!", fullName: "Strict User" });
        const r1 = await fetch(`${baseUrl}/trpc/auth.createUserWithEmailAndPassword`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(r1.status, 409);

        const r2 = await fetch(`${baseUrl}/trpc/auth.createUserWithEmailAndPasswor%64`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(r2.status, 409);

        const r3 = await fetch(`${baseUrl}/trpc/auth.createUserWithEmailAndPasswor%64`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        assert.equal(r3.status, 429);
        assert.ok(r3.headers.get("retry-after"));
      },
    );

    // 23g. Direct HTTP test for authLoginPair across canonical & percent-encoded login with email isolation
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_AUTH_LOGIN_MAX: "10",
          RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED: "true",
          RATE_LIMIT_AUTH_LOGIN_PAIR_MAX: "2",
        },
      },
      async (baseUrl) => {
        const r1 = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPassword`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "Victim@Example.com", password: "wrong" }),
        });
        assert.equal(r1.status, 401);

        const r2 = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPasswor%64`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "victim@example.com", password: "wrong" }),
        });
        assert.equal(r2.status, 401);

        const r3 = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPasswor%64`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "victim@example.com", password: "wrong" }),
        });
        assert.equal(r3.status, 429);

        const differentEmail = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPasswor%64`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "other@example.com", password: "wrong" }),
        });
        assert.equal(differentEmail.status, 401);
      },
    );

    // 23h. Direct HTTP test for publicSubmitPerForm across canonical & percent-encoded paths with UUID isolation
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX: "2",
          RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: "10",
        },
      },
      async (baseUrl) => {
        const fieldId = "44444444-4444-4444-a444-444444444444";
        const r1 = await fetch(`${baseUrl}/trpc/form.submitForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormId, values: [{ formFieldId: fieldId, value: "a" }] }),
        });
        assert.equal(r1.status, 404);

        const r2 = await fetch(`${baseUrl}/trpc/form.sub%6ditForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: upperFormId, values: [{ formFieldId: fieldId, value: "b" }] }),
        });
        assert.equal(r2.status, 404);

        const r3 = await fetch(`${baseUrl}/trpc/form.sub%6ditForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormId, values: [{ formFieldId: fieldId, value: "c" }] }),
        });
        assert.equal(r3.status, 429);

        const otherForm = await fetch(`${baseUrl}/trpc/form.sub%6ditForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: otherFormId, values: [{ formFieldId: fieldId, value: "d" }] }),
        });
        assert.equal(otherForm.status, 404);
      },
    );
  } finally {
    userService.signInUserWithEmailAndPassword = origSignIn;
    userService.createUserWithEmailAndPassword = origCreateUser;
    formSubmissionService.submitForm = origSubmit;
    formService.getFormById = origGetForm;
    formService.verifyFormOwnership = origVerifyOwner;
    formService.duplicateForm = origDuplicate;
  }
});

test("24. Production & prod sanitize INTERNAL_SERVER_ERROR and log only safe structured metadata without raw messages, stacks, secrets, or query strings", async () => {
  const origGetForm = formService.getFormById;
  const origVerifyOwner = formService.verifyFormOwnership;
  const origDeleteForm = formService.deleteForm;
  const origDuplicateForm = formService.duplicateForm;
  const origSignIn = userService.signInUserWithEmailAndPassword;
  const origCreateUser = userService.createUserWithEmailAndPassword;
  const origLoggerError = logger.error;

  class DatabaseConnectionError extends Error {
    code = "ECONNREFUSED";
    constructor(message: string) {
      super(message);
      this.name = "DatabaseConnectionError";
    }
  }

  class PoolDriverError extends Error {
    code = "57P01";
    constructor(message: string) {
      super(message);
      this.name = "PoolDriverError";
    }
  }

  const loggedRecords: Array<{ message: unknown; meta: Record<string, unknown> | undefined }> = [];
  logger.error = ((message: unknown, meta?: unknown) => {
    loggedRecords.push({
      message,
      meta: typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined,
    });
    return logger;
  }) as typeof logger.error;

  const validFormId = "11111111-1111-4111-a111-111111111111";
  const userId = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
  const userCookie = makeSignedAuthCookie(userId);
  const spacedSecret = "secret with spaces";
  const accessTokenSecret = "abc123";
  const jsonSecretValue = "json-secret-value";
  const jsonTokenValue = "tok_999";
  const dbPassSecret = "SuperDbPassword987!";
  const queryErrorToken = "secretQueryTok123";
  const httpQueryToken = "querySecretTokenXYZ";
  const httpQueryBearer = "bearerSecret999";
  const leakedUserPassword = "UserSubmittedSecretPass456!";

  const sensitivePayloadMessage = [
    `Failed query: select "id", "email" from "users"`,
    `password="${spacedSecret}"`,
    `access_token=${accessTokenSecret}`,
    JSON.stringify({ password: jsonSecretValue, token: jsonTokenValue }),
    `postgres://dbadmin:${dbPassSecret}@db.internal:5432/prod_db`,
    `at /srv/app/packages/services/form/index.ts:42`,
    `https://internal.service/callback?reset_token=${queryErrorToken}`,
  ].join(" ");

  formService.verifyFormOwnership = async () => true;
  formService.getFormById = async () => {
    throw new DatabaseConnectionError(sensitivePayloadMessage);
  };
  formService.deleteForm = async () => {
    throw new PoolDriverError(
      `Unexpected pool fault password="${spacedSecret}" access_token=${accessTokenSecret} at /app/packages/database/index.ts:99`,
    );
  };
  formService.duplicateForm = async () => {
    throw new DatabaseConnectionError(
      `ENOTFOUND postgres://writer:${dbPassSecret}@neon.tech/formbuilder {"token":"${jsonTokenValue}"}`,
    );
  };
  userService.signInUserWithEmailAndPassword = async () => {
    throw new Error("Invalid email address or password");
  };
  userService.createUserWithEmailAndPassword = async () => {
    throw new Error("user with email dup@example.com already exists");
  };

  try {
    for (const nodeEnv of ["production", "prod"]) {
      await withRateLimitedServer({ envOverrides: { NODE_ENV: nodeEnv } }, async (baseUrl) => {
        loggedRecords.length = 0;

        // tRPC internal DB error -> 500 generic message, no stack, safe log metadata only
        const trpcGet = await fetch(
          `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}&token=${httpQueryToken}`,
        );
        assert.equal(trpcGet.status, 500);
        const trpcGetText = await trpcGet.text();
        const trpcGetJson = JSON.parse(trpcGetText) as { error?: { message?: string; data?: Record<string, unknown> } };
        assert.equal(trpcGetJson.error?.message, GENERIC_INTERNAL_ERROR_MESSAGE);
        assert.equal(trpcGetJson.error?.data?.stack, undefined);
        assert.ok(!trpcGetText.includes("Failed query"));
        assert.ok(!trpcGetText.includes(spacedSecret));
        assert.ok(!trpcGetText.includes(dbPassSecret));

        // OpenAPI internal DB error with sensitive query params -> 500 generic message, no stack, safe log metadata only
        const apiGet = await fetch(
          `${baseUrl}/api/form/getForm?formId=${validFormId}&token=${httpQueryToken}&auth=${httpQueryBearer}`,
        );
        assert.equal(apiGet.status, 500);
        const apiGetText = await apiGet.text();
        const apiGetJson = JSON.parse(apiGetText) as { message?: string; stack?: unknown };
        assert.equal(apiGetJson.message, GENERIC_INTERNAL_ERROR_MESSAGE);
        assert.equal(apiGetJson.stack, undefined);

        // deleteForm & duplicateForm map unexpected failures safely too
        const trpcDelete = await fetch(`${baseUrl}/trpc/form.deleteForm`, {
          method: "POST",
          headers: { Cookie: userCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormId }),
        });
        assert.equal(trpcDelete.status, 500);
        const trpcDeleteJson = (await trpcDelete.json()) as { error?: { message?: string; data?: Record<string, unknown> } };
        assert.equal(trpcDeleteJson.error?.message, GENERIC_INTERNAL_ERROR_MESSAGE);
        assert.equal(trpcDeleteJson.error?.data?.stack, undefined);

        const apiDuplicate = await fetch(`${baseUrl}/api/form/duplicateForm?token=${httpQueryToken}`, {
          method: "POST",
          headers: { Cookie: userCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormId }),
        });
        assert.equal(apiDuplicate.status, 500);
        const apiDuplicateJson = (await apiDuplicate.json()) as { message?: string; stack?: unknown };
        assert.equal(apiDuplicateJson.message, GENERIC_INTERNAL_ERROR_MESSAGE);
        assert.equal(apiDuplicateJson.stack, undefined);

        // Express fallback 500 path (unsupported Content-Encoding on body parser) follows exact same safe policy
        const expressFallbackRes = await fetch(
          `${baseUrl}/trpc/form.deleteForm?token=${httpQueryToken}&auth=${httpQueryBearer}`,
          {
            method: "POST",
            headers: {
              Cookie: userCookie,
              "Content-Type": "application/json",
              "Content-Encoding": "unsupported-enc",
            },
            body: JSON.stringify({ formId: validFormId }),
          },
        );
        assert.equal(expressFallbackRes.status, 500);
        const expressFallbackJson = (await expressFallbackRes.json()) as { error?: { message?: string } };
        assert.equal(expressFallbackJson.error?.message, GENERIC_INTERNAL_ERROR_MESSAGE);

        // Assert zero raw secrets, query strings, paths, error messages, or stacks in production logs
        assert.equal(loggedRecords.length, 5);
        const internalLogJson = JSON.stringify(loggedRecords);
        for (const forbidden of [
          spacedSecret,
          accessTokenSecret,
          jsonSecretValue,
          jsonTokenValue,
          dbPassSecret,
          "postgres://",
          "/srv/app",
          "/app/packages",
          queryErrorToken,
          httpQueryToken,
          httpQueryBearer,
          "reset_token",
          "Failed query",
          "unsupported-enc",
          userCookie,
        ]) {
          assert.ok(
            !internalLogJson.includes(forbidden),
            `Production log leaked forbidden substring "${forbidden}" in ${nodeEnv}`,
          );
        }

        // Assert every production log record omits raw message/stack and preserves safe structured metadata
        for (const record of loggedRecords) {
          assert.ok(record.meta, "Expected structured log metadata");
          assert.equal("message" in record.meta, false, "Production logs must not include meta.message");
          assert.equal("stack" in record.meta, false, "Production logs must not include meta.stack");
          assert.match(String(record.meta.requestId ?? ""), /^[0-9a-f-]{36}$/i);
          assert.equal(record.meta.errorCategory, "INTERNAL_SERVER_ERROR");
          assert.equal(typeof record.meta.method, "string");
          assert.equal(typeof record.meta.mount, "string");
        }

        const trpcGetLog = loggedRecords[0]?.meta;
        assert.equal(trpcGetLog?.mount, "trpc");
        assert.equal(trpcGetLog?.procedure, "form.getForm");
        assert.equal(trpcGetLog?.method, "GET");
        assert.equal(trpcGetLog?.errorName, "DatabaseConnectionError");
        assert.equal(trpcGetLog?.errorCode, "ECONNREFUSED");

        const apiGetLog = loggedRecords[1]?.meta;
        assert.equal(apiGetLog?.mount, "api");
        assert.equal(apiGetLog?.procedure, "form.getForm");
        assert.equal(apiGetLog?.method, "GET");

        const trpcDeleteLog = loggedRecords[2]?.meta;
        assert.equal(trpcDeleteLog?.mount, "trpc");
        assert.equal(trpcDeleteLog?.procedure, "form.deleteForm");
        assert.equal(trpcDeleteLog?.errorName, "TRPCError");
        assert.equal(trpcDeleteLog?.errorCode, "INTERNAL_SERVER_ERROR");

        const apiDuplicateLog = loggedRecords[3]?.meta;
        assert.equal(apiDuplicateLog?.mount, "api");
        assert.equal(apiDuplicateLog?.procedure, "form.duplicateForm");
        assert.equal(apiDuplicateLog?.method, "POST");

        const expressLog = loggedRecords[4]?.meta;
        assert.equal(expressLog?.mount, "express");
        assert.equal(expressLog?.procedure, "form.deleteForm");
        assert.equal(expressLog?.method, "POST");
        assert.equal(expressLog?.errorName, "UnsupportedMediaTypeError");

        // Intentional client/application errors MUST keep their status & helpful message and NOT log as 500
        const beforeIntentionalLogs = loggedRecords.length;
        const badLogin = await fetch(`${baseUrl}/trpc/auth.signInUserWithEmailAndPassword`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "user@example.com", password: leakedUserPassword }),
        });
        assert.equal(badLogin.status, 401);
        const badLoginJson = (await badLogin.json()) as { error?: { message?: string; data?: { code?: string; stack?: unknown } } };
        assert.equal(badLoginJson.error?.data?.code, "UNAUTHORIZED");
        assert.equal(badLoginJson.error?.message, "Invalid email address or password");
        assert.equal(badLoginJson.error?.data?.stack, undefined);

        const unauthRes = await fetch(`${baseUrl}/trpc/form.deleteForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormId }),
        });
        assert.equal(unauthRes.status, 401);

        const validationRes = await fetch(`${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: "not-a-uuid" }))}`);
        assert.equal(validationRes.status, 400);

        const conflictRes = await fetch(`${baseUrl}/trpc/auth.createUserWithEmailAndPassword`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "dup@example.com", password: "ValidPassword123!", fullName: "Dup User" }),
        });
        assert.equal(conflictRes.status, 409);
        const conflictJson = (await conflictRes.json()) as { error?: { message?: string } };
        assert.equal(conflictJson.error?.message, "An account with this email already exists.");

        formService.verifyFormOwnership = async () => false;
        const forbiddenRes = await fetch(`${baseUrl}/api/form/deleteForm`, {
          method: "POST",
          headers: { Cookie: userCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormId }),
        });
        assert.equal(forbiddenRes.status, 403);
        formService.verifyFormOwnership = async () => true;

        assert.equal(loggedRecords.length, beforeIntentionalLogs);
        assert.ok(!JSON.stringify(loggedRecords).includes(leakedUserPassword));
      });
    }

    // Development mode preserves detailed diagnostics in both HTTP responses and server logs
    const prevDevBlockNodeEnv = process.env.NODE_ENV;
    const prevDevBlockVercelEnv = process.env.VERCEL_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    delete (process.env as Record<string, string | undefined>).VERCEL_ENV;
    try {
      await withRateLimitedServer({ envOverrides: { NODE_ENV: "development" } }, async (baseUrl) => {
        loggedRecords.length = 0;
        const trpcDev = await fetch(
          `${baseUrl}/trpc/form.getForm?input=${encodeURIComponent(JSON.stringify({ formId: validFormId }))}&token=${httpQueryToken}`,
        );
        assert.equal(trpcDev.status, 500);
        const trpcDevJson = (await trpcDev.json()) as { error?: { message?: string; data?: { stack?: string } } };
        assert.ok(trpcDevJson.error?.message?.includes("Failed query"));
        assert.equal(typeof trpcDevJson.error?.data?.stack, "string");
        assert.equal(loggedRecords.length, 1);
        assert.equal(typeof loggedRecords[0]?.meta?.message, "string");
        assert.equal(typeof loggedRecords[0]?.meta?.stack, "string");
        assert.ok(String(loggedRecords[0]?.meta?.message).includes("Failed query"));
        assert.equal(loggedRecords[0]?.meta?.procedure, "form.getForm");
        assert.ok(!JSON.stringify(loggedRecords).includes(httpQueryToken));
      });
    } finally {
      if (prevDevBlockNodeEnv === undefined) {
        delete (process.env as Record<string, string | undefined>).NODE_ENV;
      } else {
        (process.env as Record<string, string | undefined>).NODE_ENV = prevDevBlockNodeEnv;
      }
      if (prevDevBlockVercelEnv === undefined) {
        delete (process.env as Record<string, string | undefined>).VERCEL_ENV;
      } else {
        (process.env as Record<string, string | undefined>).VERCEL_ENV = prevDevBlockVercelEnv;
      }
    }

    // Store failure -> 503 SERVICE_UNAVAILABLE keeps Retry/unavailable message in production
    const failingStore: RateLimitStore = {
      kind: "custom",
      consume: async () => {
        throw new Error("DB down");
      },
      cleanupExpired: async () => 0,
    };
    await withRateLimitedServer({ envOverrides: { NODE_ENV: "production" }, store: failingStore }, async (baseUrl) => {
      const res503 = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(res503.status, 503);
      const body503 = (await res503.json()) as { error?: { message?: string } };
      assert.equal(body503.error?.message, "Service temporarily unavailable. Please try again shortly.");
    });
  } finally {
    formService.getFormById = origGetForm;
    formService.verifyFormOwnership = origVerifyOwner;
    formService.deleteForm = origDeleteForm;
    formService.duplicateForm = origDuplicateForm;
    userService.signInUserWithEmailAndPassword = origSignIn;
    userService.createUserWithEmailAndPassword = origCreateUser;
    logger.error = origLoggerError;
  }
});

test("25. Pre-context error formatting honors runtimeEnv.NODE_ENV (including HTTP pre-context INTERNAL_SERVER_ERROR) without mutating process.env.NODE_ENV", async () => {
  const prevProcessNodeEnv = process.env.NODE_ENV;
  const origLoggerError = logger.error;
  process.env.NODE_ENV = "development";

  const loggedRecords: Array<{ message: unknown; meta: Record<string, unknown> | undefined }> = [];
  logger.error = ((message: unknown, meta?: unknown) => {
    loggedRecords.push({
      message,
      meta: typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined,
    });
    return logger;
  }) as typeof logger.error;

  const validFormId = "11111111-1111-4111-a111-111111111111";

  try {
    await withRateLimitedServer({ envOverrides: { NODE_ENV: "production" } }, async (baseUrl) => {
      assert.equal(process.env.NODE_ENV, "development");

      // OpenAPI unknown route triggers pre-context NOT_FOUND (ctx: undefined)
      const notFoundApi = await fetch(`${baseUrl}/api/nonexistent/route`);
      assert.equal(notFoundApi.status, 404);
      const notFoundJson = (await notFoundApi.json()) as Record<string, unknown>;
      assert.equal(notFoundJson.stack, undefined);

      // Direct pre-context INTERNAL_SERVER_ERROR formatter verification inside runWithRuntimeNodeEnv("production", ...)
      const shape = runWithRuntimeNodeEnv("production", () =>
        getErrorShape({
          config: serverRouter._def._config,
          error: new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "SELECT * FROM sensitive_table -- pre-context failure",
          }),
          type: "unknown",
          path: "auth.signInUserWithEmailAndPassword",
          input: undefined,
          ctx: undefined,
        }),
      );
      assert.equal(shape.message, GENERIC_INTERNAL_ERROR_MESSAGE);
      assert.equal((shape.data as Record<string, unknown>).stack, undefined);
    });

    // HTTP-level pre-context INTERNAL_SERVER_ERROR on both /trpc and /api while process.env.NODE_ENV is development
    await withRateLimitedServer(
      {
        envOverrides: { NODE_ENV: "production" },
        createContext: async () => {
          throw new Error(
            'Pre-context context bootstrap fault postgres://admin:preCtxSecret!@db/app password="secret with spaces" access_token=preCtxTok',
          );
        },
      },
      async (baseUrl) => {
        loggedRecords.length = 0;
        assert.equal(process.env.NODE_ENV, "development");

        const trpcRes = await fetch(`${baseUrl}/trpc/auth.signOut`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(trpcRes.status, 500);
        const trpcBody = await trpcRes.text();
        const trpcJson = JSON.parse(trpcBody) as { error?: { message?: string; data?: Record<string, unknown> } };
        assert.equal(trpcJson.error?.message, GENERIC_INTERNAL_ERROR_MESSAGE);
        assert.equal(trpcJson.error?.data?.stack, undefined);
        assert.ok(!trpcBody.includes("preCtxSecret!"));
        assert.ok(!trpcBody.includes("secret with spaces"));
        assert.ok(!trpcBody.includes("preCtxTok"));

        const apiRes = await fetch(`${baseUrl}/api/form/getForm?formId=${validFormId}&token=preCtxQueryTok`);
        assert.equal(apiRes.status, 500);
        const apiBody = await apiRes.text();
        const apiJson = JSON.parse(apiBody) as { message?: string; stack?: unknown; data?: Record<string, unknown> };
        assert.equal(apiJson.message, GENERIC_INTERNAL_ERROR_MESSAGE);
        assert.equal(apiJson.stack, undefined);
        assert.equal(apiJson.data?.stack, undefined);
        assert.ok(!apiBody.includes("preCtxSecret!"));
        assert.ok(!apiBody.includes("secret with spaces"));

        assert.equal(loggedRecords.length, 2);
        const logsText = JSON.stringify(loggedRecords);
        for (const forbidden of ["preCtxSecret!", "secret with spaces", "preCtxTok", "preCtxQueryTok", "postgres://"]) {
          assert.ok(!logsText.includes(forbidden));
        }
        for (const record of loggedRecords) {
          assert.equal("message" in (record.meta ?? {}), false);
          assert.equal("stack" in (record.meta ?? {}), false);
        }
      },
    );

    assert.equal(process.env.NODE_ENV, "development");
  } finally {
    logger.error = origLoggerError;
    process.env.NODE_ENV = prevProcessNodeEnv;
  }
});

test("26. OpenAPI case variants execute real procedures and share specialized buckets (authLogin, authWriteStrict, publicSubmit, expensiveOps, unknown/malformed)", async () => {
  const origSignIn = userService.signInUserWithEmailAndPassword;
  const origCreateUser = userService.createUserWithEmailAndPassword;
  const origSubmit = formSubmissionService.submitForm;
  const origCreateForm = formService.createForm;

  const validFormA = "11111111-1111-4111-a111-111111111111";
  const upperFormA = "11111111-1111-4111-A111-111111111111";
  const validFormB = "22222222-2222-4222-a222-222222222222";
  const validFormC = "33333333-3333-4333-a333-333333333333";
  const fieldId = "44444444-4444-4444-a444-444444444444";
  const userId = "cccccccc-cccc-4ccc-accc-cccccccccccc";
  const userCookie = makeSignedAuthCookie(userId);

  let submitCalls = 0;
  let createFormCalls = 0;

  userService.signInUserWithEmailAndPassword = async () => {
    throw new Error("Invalid email address or password");
  };
  userService.createUserWithEmailAndPassword = async ({ email }) => {
    throw new Error(`user with email ${email} already exists`);
  };
  formSubmissionService.submitForm = async () => {
    submitCalls += 1;
    return { id: `55555555-5555-4555-a555-55555555550${submitCalls}` };
  };
  formService.createForm = async () => {
    createFormCalls += 1;
    return { id: `66666666-6666-4666-a666-66666666660${createFormCalls}` };
  };

  try {
    // 26a. Authentication login: canonical, lowercase, and mixed-case share authLogin bucket
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_AUTH_LOGIN_MAX: "3",
          RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED: "false",
        },
      },
      async (baseUrl) => {
        const loginVariants = [
          { path: "/api/authentication/signInUserWithEmailAndPassword", email: "user1@example.com", expectedRemaining: "2" },
          { path: "/api/authentication/signinuserwithemailandpassword", email: "user2@example.com", expectedRemaining: "1" },
          { path: "/api/Authentication/SignInUserWithEMAILAndPassword", email: "user3@example.com", expectedRemaining: "0" },
        ];

        for (const variant of loginVariants) {
          const res = await fetch(`${baseUrl}${variant.path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: variant.email, password: "wrong-password" }),
          });
          assert.equal(res.status, 401, `Expected real auth procedure 401 on ${variant.path}`);
          assert.equal(res.headers.get("ratelimit-limit"), "3");
          assert.equal(res.headers.get("ratelimit-remaining"), variant.expectedRemaining);
        }

        // Wrong HTTP method on same lowercase path remains unmatched by specialized authLogin and hits 404
        const wrongMethod = await fetch(`${baseUrl}/api/authentication/signinuserwithemailandpassword`, {
          method: "GET",
        });
        assert.equal(wrongMethod.status, 404);

        // 4th login attempt (lowercase) exceeds shared authLogin limit -> 429
        const blocked = await fetch(`${baseUrl}/api/authentication/signinuserwithemailandpassword`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "user4@example.com", password: "wrong-password" }),
        });
        assert.equal(blocked.status, 429);
        assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
        const blockedJson = (await blocked.json()) as { code?: string };
        assert.equal(blockedJson.code, "TOO_MANY_REQUESTS");
      },
    );

    // 26b. Registration: canonical, lowercase, and mixed-case share authWriteStrict bucket
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_AUTH_WRITE_STRICT_MAX: "3",
        },
      },
      async (baseUrl) => {
        const regVariants = [
          { path: "/api/authentication/createUserWithEmailAndPassword", expectedRemaining: "2" },
          { path: "/api/authentication/createuserwithemailandpassword", expectedRemaining: "1" },
          { path: "/api/AUTHENTICATION/CreateUserWithEmailAndPassword", expectedRemaining: "0" },
        ];

        for (const variant of regVariants) {
          const res = await fetch(`${baseUrl}${variant.path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: "dup@example.com",
              password: "ValidPassword123!",
              fullName: "Test User",
            }),
          });
          assert.equal(res.status, 409, `Expected real registration 409 on ${variant.path}`);
          assert.equal(res.headers.get("ratelimit-limit"), "3");
          assert.equal(res.headers.get("ratelimit-remaining"), variant.expectedRemaining);
        }

        const blocked = await fetch(`${baseUrl}/api/authentication/createuserwithemailandpassword`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "dup@example.com",
            password: "ValidPassword123!",
            fullName: "Test User",
          }),
        });
        assert.equal(blocked.status, 429);
        assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
      },
    );

    // 26c. Public submission: canonical, lowercase, and mixed-case share publicSubmitGlobal & per-form isolation
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "50",
          RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX: "2",
          RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: "4",
        },
      },
      async (baseUrl) => {
        submitCalls = 0;

        const r1 = await fetch(`${baseUrl}/api/form/submitForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormA, values: [{ formFieldId: fieldId, value: "one" }] }),
        });
        assert.equal(r1.status, 200);
        assert.equal(r1.headers.get("ratelimit-limit"), "2");
        assert.equal(r1.headers.get("ratelimit-remaining"), "1");

        const r2 = await fetch(`${baseUrl}/api/form/submitform`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: upperFormA, values: [{ formFieldId: fieldId, value: "two" }] }),
        });
        assert.equal(r2.status, 200);
        assert.equal(r2.headers.get("ratelimit-limit"), "2");
        assert.equal(r2.headers.get("ratelimit-remaining"), "0");

        // 3rd submission to Form A on mixed-case path blocked by per-form limit (consumes global=3 before perForm blocks)
        const r3BlockedPerForm = await fetch(`${baseUrl}/api/Form/SubmitForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormA, values: [{ formFieldId: fieldId, value: "three" }] }),
        });
        assert.equal(r3BlockedPerForm.status, 429);

        // Form B remains isolated on its per-form bucket and succeeds on lowercase path (global=4)
        const r4FormB = await fetch(`${baseUrl}/api/form/submitform`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormB, values: [{ formFieldId: fieldId, value: "four" }] }),
        });
        assert.equal(r4FormB.status, 200);

        // Form C hits global publicSubmitGlobal limit (4) on mixed-case path
        const r5GlobalBlocked = await fetch(`${baseUrl}/api/FORM/submitForm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormC, values: [{ formFieldId: fieldId, value: "five" }] }),
        });
        assert.equal(r5GlobalBlocked.status, 429);
        assert.equal(submitCalls, 3);
      },
    );

    // 26d. Expensive operations: canonical, lowercase, and mixed-case share expensiveOps bucket
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_AUTH_MAX: "50",
          RATE_LIMIT_EXPENSIVE_OPS_MAX: "3",
        },
      },
      async (baseUrl) => {
        createFormCalls = 0;
        const expensiveVariants = [
          { path: "/api/form/createForm", expectedRemaining: "2" },
          { path: "/api/form/createform", expectedRemaining: "1" },
          { path: "/api/Form/CreateForm", expectedRemaining: "0" },
        ];

        for (const variant of expensiveVariants) {
          const res = await fetch(`${baseUrl}${variant.path}`, {
            method: "POST",
            headers: { Cookie: userCookie, "Content-Type": "application/json" },
            body: JSON.stringify({ title: "Test Form" }),
          });
          assert.equal(res.status, 200, `Expected real createForm 200 on ${variant.path}`);
          assert.equal(res.headers.get("ratelimit-limit"), "3");
          assert.equal(res.headers.get("ratelimit-remaining"), variant.expectedRemaining);
        }

        const blocked = await fetch(`${baseUrl}/api/form/createform`, {
          method: "POST",
          headers: { Cookie: userCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Blocked Form" }),
        });
        assert.equal(blocked.status, 429);
        assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
        assert.equal(createFormCalls, 3);
      },
    );

    // 26e. Unknown valid OpenAPI paths return 404 without matching specialized tiers, and malformed paths return 400
    await withRateLimitedServer(
      {
        envOverrides: {
          RATE_LIMIT_API_GENERAL_ANON_MAX: "10",
          RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: "1",
        },
      },
      async (baseUrl) => {
        submitCalls = 0;

        const unknownRes = await fetch(`${baseUrl}/api/form/nonExistentEndpoint`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(unknownRes.status, 404);
        assert.equal(unknownRes.headers.get("ratelimit-limit"), "10");

        for (const malformedPath of [
          "/api/form//submitform",
          "/api/form%2fsubmitform",
          "/api/form/submitform%2564",
          "/api/form/submitform%ZZ",
        ]) {
          const malformedRes = await fetch(`${baseUrl}${malformedPath}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ formId: validFormA, values: [{ formFieldId: fieldId, value: "x" }] }),
          });
          assert.equal(malformedRes.status, 400, `Expected 400 for malformed path ${malformedPath}`);
          const json = (await malformedRes.json()) as { message?: string };
          assert.equal(json.message, "Invalid request path");
        }

        // Specialized publicSubmitGlobal bucket was NOT consumed by unknown or malformed paths
        const legitimateSubmit = await fetch(`${baseUrl}/api/form/submitform`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ formId: validFormA, values: [{ formFieldId: fieldId, value: "ok" }] }),
        });
        assert.equal(legitimateSubmit.status, 200);
        assert.equal(submitCalls, 1);
      },
    );
  } finally {
    userService.signInUserWithEmailAndPassword = origSignIn;
    userService.createUserWithEmailAndPassword = origCreateUser;
    formSubmissionService.submitForm = origSubmit;
    formService.createForm = origCreateForm;
  }
});

test("27. Logging paths normalize and bound errorName/errorCode metadata across rate-limit, auth registration, and server error handlers", async () => {
  const origCreateUser = userService.createUserWithEmailAndPassword;
  const origGetForm = formService.getFormById;
  const origLoggerError = logger.error;
  const origConsoleError = console.error;

  const loggerRecords: Array<{ message: unknown; meta: Record<string, unknown> | undefined }> = [];
  const consoleRecords: Array<{ message: unknown; meta: Record<string, unknown> | undefined }> = [];

  logger.error = ((message: unknown, meta?: unknown) => {
    loggerRecords.push({
      message,
      meta: typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined,
    });
    return logger;
  }) as typeof logger.error;

  console.error = ((message?: unknown, meta?: unknown) => {
    consoleRecords.push({
      message,
      meta: typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined,
    });
  }) as typeof console.error;

  const taintedName = "Custom Error With Spaces postgres://secret@db/prod";
  const taintedCode = "CODE_WITH_SECRET postgres://user:pass@host/db";
  const oversizedName = "A".repeat(120);
  const oversizedCode = "B".repeat(80);
  const validFormId = "11111111-1111-4111-a111-111111111111";

  try {
    // 27a. Rate-limit store failure bounds tainted name & code
    const taintedStore: RateLimitStore = {
      kind: "custom",
      consume: async () => {
        const err = new Error("postgres://admin:topSecret99@db.internal:5432/prod");
        err.name = taintedName;
        (err as { code?: unknown }).code = taintedCode;
        throw err;
      },
      cleanupExpired: async () => 0,
    };

    await withRateLimitedServer({ envOverrides: { NODE_ENV: "production" }, store: taintedStore }, async (baseUrl) => {
      loggerRecords.length = 0;
      const res = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(res.status, 503);
      assert.equal(loggerRecords.length, 1);
      assert.equal(loggerRecords[0]?.meta?.errorName, "Error");
      assert.equal(loggerRecords[0]?.meta?.errorCode, undefined);
      assert.ok(!JSON.stringify(loggerRecords).includes("topSecret99"));
      assert.ok(!JSON.stringify(loggerRecords).includes("postgres://"));
    });

    // 27b. Registration failure & server internal error bound oversized/tainted name & code while preserving safe values
    userService.createUserWithEmailAndPassword = async () => {
      const err = new Error("password=leak123 postgres://user:pass@host/db");
      err.name = oversizedName;
      (err as { code?: unknown }).code = oversizedCode;
      throw err;
    };
    formService.getFormById = async () => {
      const err = new Error("SELECT * FROM secret_table");
      err.name = "DatabaseQueryError";
      (err as { code?: unknown }).code = "57P01";
      throw err;
    };

    await withRateLimitedServer({ envOverrides: { NODE_ENV: "production" } }, async (baseUrl) => {
      loggerRecords.length = 0;
      consoleRecords.length = 0;

      const regRes = await fetch(`${baseUrl}/api/authentication/createuserwithemailandpassword`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "norm@example.com",
          password: "ValidPassword123!",
          fullName: "Norm User",
        }),
      });
      assert.equal(regRes.status, 500);
      assert.ok(consoleRecords.length >= 1);
      const regMeta = consoleRecords[0]?.meta;
      assert.equal(regMeta?.event, "registration_failure");
      assert.equal(regMeta?.errorName, "Error");
      assert.equal(regMeta?.errorCode, undefined);
      assert.ok(!JSON.stringify(consoleRecords).includes("leak123"));
      assert.ok(!JSON.stringify(consoleRecords).includes("postgres://"));
      assert.equal(loggerRecords.length, 1);
      assert.equal(loggerRecords[0]?.meta?.procedure, "auth.createUserWithEmailAndPassword");
      assert.equal(loggerRecords[0]?.meta?.errorName, "TRPCError");
      assert.equal(loggerRecords[0]?.meta?.errorCode, "INTERNAL_SERVER_ERROR");

      loggerRecords.length = 0;
      const formRes = await fetch(`${baseUrl}/api/form/getform?formId=${validFormId}`);
      assert.equal(formRes.status, 500);
      assert.equal(loggerRecords.length, 1);
      assert.equal(loggerRecords[0]?.meta?.procedure, "form.getForm");
      assert.equal(loggerRecords[0]?.meta?.errorName, "DatabaseQueryError");
      assert.equal(loggerRecords[0]?.meta?.errorCode, "57P01");
      assert.equal("message" in (loggerRecords[0]?.meta ?? {}), false);
    });
  } finally {
    userService.createUserWithEmailAndPassword = origCreateUser;
    formService.getFormById = origGetForm;
    logger.error = origLoggerError;
    console.error = origConsoleError;
  }
});

test("28. Error metadata allowlist rejects secrets, arbitrary identifiers, caller fallbacks, oversized strings, and non-strings while preserving approved names/codes", () => {
  const arbitrary40 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd";
  const oversized = "E".repeat(200);

  // Rejected names & codes (including secrets, arbitrary 40-char strings, oversized, non-strings)
  for (const unsafeValue of [
    "Secret123",
    "Password123",
    "AWSAccessKey123",
    arbitrary40,
    oversized,
    "Error with spaces",
    "postgres://admin:secret@db/prod",
    "ABCDE",
    "ZZ999",
  ]) {
    const err = new Error("raw secret message that must never appear");
    err.name = unsafeValue;
    (err as { code?: unknown }).code = unsafeValue;

    assert.equal(getSafeErrorName(err), "Error", `Unsafe error.name "${unsafeValue}" must fall back to Error`);
    assert.equal(getSafeErrorCode(err), undefined, `Unsafe error.code "${unsafeValue}" must be rejected`);
    assert.deepEqual(getSafeErrorMetadata(err), { errorName: "Error" });

    // Caller-controlled fallbacks must also be validated against the allowlist
    assert.equal(getSafeErrorName(err, unsafeValue), "Error");
    assert.equal(getSafeErrorCode(err, unsafeValue), undefined);
    assert.deepEqual(getSafeErrorMetadata(err, { fallbackName: unsafeValue, fallbackCode: unsafeValue }), {
      errorName: "Error",
    });
  }

  // Non-string values for error, error.name, and error.code are safely rejected
  for (const nonString of [12345, 0, NaN, true, false, null, undefined, {}, ["57P01"], Symbol("s")]) {
    const err = new Error("raw message");
    (err as { name: unknown }).name = nonString;
    (err as { code?: unknown }).code = nonString;

    assert.equal(getSafeErrorName(err), "Error");
    assert.equal(getSafeErrorCode(err), undefined);
    assert.equal(getSafeErrorName(nonString), "Error");
    assert.equal(getSafeErrorCode(nonString), undefined);
  }

  // Approved built-in & application error names
  for (const safeName of [
    "Error",
    "TypeError",
    "TRPCError",
    "ZodError",
    "UnsupportedMediaTypeError",
    "DatabaseQueryError",
    "DatabaseConnectionError",
    "PoolDriverError",
    "RateLimitStoreTimeoutError",
  ]) {
    const err = new Error("secret=should_never_be_returned");
    err.name = safeName;
    const meta = getSafeErrorMetadata(err);
    assert.equal(meta.errorName, safeName);
    assert.equal("message" in meta, false);
    assert.equal("stack" in meta, false);
    assert.ok(!JSON.stringify(meta).includes("should_never_be_returned"));
  }

  // Approved PostgreSQL SQLSTATE, Node.js, and application error codes
  for (const safeCode of [
    "57P01",
    "23505",
    "23503",
    "42P01",
    "42703",
    "08006",
    "40001",
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EPIPE",
    "ERR_STREAM_PREMATURE_CLOSE",
    "INTERNAL_SERVER_ERROR",
  ]) {
    const err = Object.assign(new Error("raw internal error"), { code: safeCode });
    err.name = "DatabaseQueryError";
    assert.equal(getSafeErrorCode(err), safeCode);
    assert.deepEqual(getSafeErrorMetadata(err), {
      errorName: "DatabaseQueryError",
      errorCode: safeCode,
    });
  }
});
