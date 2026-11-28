import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createEnv } from "../../../../apps/api/src/env";
import {
  buildCorsAllowlist,
  createCorsOptions,
  isDevelopmentLocalhostOrigin,
  parseAllowedOriginsList,
  parseStrictOrigin,
} from "../../../../apps/api/src/cors";
import { createApp } from "../../../../apps/api/src/server";

const TEST_RATE_LIMIT_SECRET = "cors-test-rate-limit-hmac-secret-key-9f3a7b2c1d";

async function withServer<T>(
  envOverrides: Partial<NodeJS.ProcessEnv>,
  fn: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const testEnv = createEnv({
    NODE_ENV: "production",
    BASE_URL: "https://api.example.com",
    WEB_ORIGIN: "https://app.example.com",
    RATE_LIMIT_KEY_SECRET: TEST_RATE_LIMIT_SECRET,
    ...envOverrides,
  });

  const app = createApp(testEnv);
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    return await fn(baseUrl);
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

test("1. exact configured WEB_ORIGIN is allowed with credentials on /trpc and /api", async () => {
  await withServer(
    {
      NODE_ENV: "production",
      WEB_ORIGIN: "https://app.example.com/",
      ALLOWED_ORIGINS: undefined,
    },
    async (baseUrl) => {
      for (const route of ["/trpc/health", "/api/health"]) {
        const res = await fetch(`${baseUrl}${route}`, {
          headers: { Origin: "https://app.example.com" },
        });
        assert.equal(res.headers.get("access-control-allow-origin"), "https://app.example.com");
        assert.equal(res.headers.get("access-control-allow-credentials"), "true");
        await res.arrayBuffer();
      }
    },
  );
});

test("2. explicit ALLOWED_ORIGINS entries are normalized and allowed", async () => {
  await withServer(
    {
      NODE_ENV: "production",
      WEB_ORIGIN: "https://primary.example.com",
      ALLOWED_ORIGINS: " https://staging.example.com/ , https://preview.example.com:8443 ",
    },
    async (baseUrl) => {
      for (const origin of [
        "https://primary.example.com",
        "https://staging.example.com",
        "https://preview.example.com:8443",
      ]) {
        const res = await fetch(`${baseUrl}/trpc/health`, {
          headers: { Origin: origin },
        });
        assert.equal(res.headers.get("access-control-allow-origin"), origin);
        assert.equal(res.headers.get("access-control-allow-credentials"), "true");
        await res.arrayBuffer();
      }
    },
  );
});

test("3. arbitrary *.vercel.app origin is rejected", async () => {
  await withServer(
    {
      NODE_ENV: "production",
      WEB_ORIGIN: "https://legit.vercel.app",
      ALLOWED_ORIGINS: undefined,
    },
    async (baseUrl) => {
      for (const route of ["/trpc/health", "/api/health"]) {
        const res = await fetch(`${baseUrl}${route}`, {
          headers: { Origin: "https://attacker.vercel.app" },
        });
        assert.equal(res.headers.get("access-control-allow-origin"), null);
        await res.arrayBuffer();
      }
    },
  );
});

test("4. arbitrary third-party origin is rejected", async () => {
  await withServer(
    {
      NODE_ENV: "production",
      WEB_ORIGIN: "https://app.example.com",
      ALLOWED_ORIGINS: "https://admin.example.com",
    },
    async (baseUrl) => {
      for (const route of ["/trpc/health", "/api/health"]) {
        const res = await fetch(`${baseUrl}${route}`, {
          headers: { Origin: "https://evil.example.com" },
        });
        assert.equal(res.headers.get("access-control-allow-origin"), null);
        await res.arrayBuffer();
      }
    },
  );
});

test("5. malformed origin configs are rejected by env validation without leaking raw inputs", () => {
  const invalidValues = [
    "not-a-url",
    "https://app.example.com/path",
    "https://app.example.com?foo=bar",
    "https://app.example.com#hash",
    "https://user:pass@app.example.com",
    "ftp://app.example.com",
  ];

  for (const invalid of invalidValues) {
    assert.throws(
      () =>
        createEnv({
          NODE_ENV: "production",
          BASE_URL: "https://api.example.com",
          RATE_LIMIT_KEY_SECRET: TEST_RATE_LIMIT_SECRET,
          WEB_ORIGIN: invalid,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message.includes(invalid), false);
        return true;
      },
    );

    assert.throws(
      () =>
        createEnv({
          NODE_ENV: "production",
          BASE_URL: "https://api.example.com",
          RATE_LIMIT_KEY_SECRET: TEST_RATE_LIMIT_SECRET,
          ALLOWED_ORIGINS: `https://good.example.com,${invalid}`,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message.includes(invalid), false);
        return true;
      },
    );
  }

  assert.throws(() =>
    createEnv({
      NODE_ENV: "production",
      BASE_URL: "https://api.example.com",
      RATE_LIMIT_KEY_SECRET: TEST_RATE_LIMIT_SECRET,
      ALLOWED_ORIGINS: "https://good.example.com, ",
    }),
  );
});

test("6. wildcard origins are rejected by env validation", () => {
  for (const wildcard of ["*", "https://*.vercel.app", "https://app.*.example.com"]) {
    assert.throws(() =>
      createEnv({
        NODE_ENV: "production",
        BASE_URL: "https://api.example.com",
        RATE_LIMIT_KEY_SECRET: TEST_RATE_LIMIT_SECRET,
        WEB_ORIGIN: wildcard,
      }),
    );

    assert.throws(() =>
      createEnv({
        NODE_ENV: "production",
        BASE_URL: "https://api.example.com",
        RATE_LIMIT_KEY_SECRET: TEST_RATE_LIMIT_SECRET,
        ALLOWED_ORIGINS: wildcard,
      }),
    );
  }
});

test("7. development localhost origins are allowed only in development and strictly validated", async () => {
  assert.equal(isDevelopmentLocalhostOrigin("http://localhost:3000"), true);
  assert.equal(isDevelopmentLocalhostOrigin("http://127.0.0.1:3001"), true);
  assert.equal(isDevelopmentLocalhostOrigin("http://localhost"), true);
  assert.equal(isDevelopmentLocalhostOrigin("http://localhost:evil.com"), false);
  assert.equal(isDevelopmentLocalhostOrigin("http://localhost.evil.com"), false);

  await withServer(
    {
      NODE_ENV: "development",
      WEB_ORIGIN: undefined,
      ALLOWED_ORIGINS: undefined,
    },
    async (baseUrl) => {
      for (const localOrigin of ["http://localhost:3000", "http://127.0.0.1:3001"]) {
        const res = await fetch(`${baseUrl}/health`, {
          headers: { Origin: localOrigin },
        });
        assert.equal(res.headers.get("access-control-allow-origin"), localOrigin);
        assert.equal(res.headers.get("access-control-allow-credentials"), "true");
        await res.arrayBuffer();
      }

      const spoofed = await fetch(`${baseUrl}/health`, {
        headers: { Origin: "http://localhost:evil.com" },
      });
      assert.equal(spoofed.headers.get("access-control-allow-origin"), null);
      await spoofed.arrayBuffer();
    },
  );

  for (const nonDevEnv of ["production", "prod"]) {
    await withServer(
      {
        NODE_ENV: nonDevEnv,
        WEB_ORIGIN: "https://app.example.com",
        ALLOWED_ORIGINS: undefined,
      },
      async (baseUrl) => {
        for (const localOrigin of ["http://localhost:3000", "http://127.0.0.1:3001"]) {
          const res = await fetch(`${baseUrl}/health`, {
            headers: { Origin: localOrigin },
          });
          assert.equal(res.headers.get("access-control-allow-origin"), null);
          await res.arrayBuffer();
        }
      },
    );
  }
});

test("8. requests without an Origin header succeed", async () => {
  await withServer(
    {
      NODE_ENV: "production",
      WEB_ORIGIN: "https://app.example.com",
    },
    async (baseUrl) => {
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get("access-control-allow-origin"), null);
      await healthRes.arrayBuffer();

      const rootRes = await fetch(`${baseUrl}/`);
      assert.equal(rootRes.status, 200);
      await rootRes.arrayBuffer();
    },
  );
});

test("9. allowed-origin OPTIONS preflight succeeds on /trpc and /api", async () => {
  await withServer(
    {
      NODE_ENV: "production",
      WEB_ORIGIN: "https://app.example.com",
      ALLOWED_ORIGINS: "https://admin.example.com",
    },
    async (baseUrl) => {
      for (const route of ["/trpc/health", "/api/health"]) {
        const res = await fetch(`${baseUrl}${route}`, {
          method: "OPTIONS",
          headers: {
            Origin: "https://admin.example.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,authorization",
          },
        });
        assert.equal(res.status, 204);
        assert.equal(res.headers.get("access-control-allow-origin"), "https://admin.example.com");
        assert.equal(res.headers.get("access-control-allow-credentials"), "true");
        assert.ok(res.headers.get("access-control-allow-methods")?.includes("POST"));
        assert.equal(
          res.headers.get("access-control-allow-headers"),
          "content-type,authorization",
        );
        await res.arrayBuffer();
      }
    },
  );
});

test("10. disallowed-origin OPTIONS preflight returns no Allow-Origin header", async () => {
  await withServer(
    {
      NODE_ENV: "production",
      WEB_ORIGIN: "https://app.example.com",
    },
    async (baseUrl) => {
      for (const route of ["/trpc/health", "/api/health"]) {
        const res = await fetch(`${baseUrl}${route}`, {
          method: "OPTIONS",
          headers: {
            Origin: "https://attacker.vercel.app",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
          },
        });
        assert.equal(res.headers.get("access-control-allow-origin"), null);
        await res.arrayBuffer();
      }
    },
  );
});

test("cors helpers parse, deduplicate, and apply callback semantics directly", async () => {
  assert.equal(parseStrictOrigin("https://Example.COM/"), "https://example.com");
  assert.deepEqual(
    parseAllowedOriginsList("https://a.example.com, https://a.example.com/, https://b.example.com"),
    ["https://a.example.com", "https://b.example.com"],
  );

  const allowlist = buildCorsAllowlist({
    webOrigin: "https://a.example.com",
    allowedOrigins: ["https://b.example.com"],
  });
  const corsOptions = createCorsOptions({ allowlist, nodeEnv: "production" });
  const originFn = corsOptions.origin as (
    origin: string | undefined,
    callback: (err: Error | null, allow?: boolean | string) => void,
  ) => void;

  await new Promise<void>((resolve, reject) => {
    originFn("https://b.example.com", (err, allow) => {
      if (err) return reject(err);
      assert.equal(allow, "https://b.example.com");
      originFn("https://attacker.example.com", (err2, allow2) => {
        if (err2) return reject(err2);
        assert.equal(allow2, false);
        originFn(undefined, (err3, allow3) => {
          if (err3) return reject(err3);
          assert.equal(allow3, true);
          resolve();
        });
      });
    });
  });
});
