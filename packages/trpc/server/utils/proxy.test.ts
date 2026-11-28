import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createEnv } from "../../../../apps/api/src/env";
import { MAX_TRUST_PROXY_HOPS, parseTrustProxy } from "../../../../apps/api/src/proxy";
import { createApp } from "../../../../apps/api/src/server";

const TEST_RATE_LIMIT_SECRET = "proxy-test-rate-limit-hmac-secret-key-4e8d1a9c2b";

async function withProxyProbeServer<T>(
  envOverrides: Partial<NodeJS.ProcessEnv>,
  fn: (baseUrl: string, app: ReturnType<typeof createApp>) => Promise<T>,
): Promise<T> {
  const testEnv = createEnv({
    NODE_ENV: "production",
    BASE_URL: "https://api.example.com",
    WEB_ORIGIN: "https://app.example.com",
    RATE_LIMIT_KEY_SECRET: TEST_RATE_LIMIT_SECRET,
    ...envOverrides,
  });

  const app = createApp(testEnv);
  app.get("/__test_client_ip", (req, res) => {
    return res.json({
      ip: req.ip,
      ips: req.ips,
      trustProxy: app.get("trust proxy"),
    });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    return await fn(baseUrl, app);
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

test("1. proxy trust defaults safely to false and supports explicit false and 0", async () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(""), false);
  assert.equal(parseTrustProxy("false"), false);
  assert.equal(parseTrustProxy("FALSE"), false);
  assert.equal(parseTrustProxy("0"), false);

  for (const setting of [undefined, "false", "0"]) {
    await withProxyProbeServer({ TRUST_PROXY: setting }, async (baseUrl, app) => {
      assert.equal(app.get("trust proxy"), false);

      const directRes = await fetch(`${baseUrl}/__test_client_ip`);
      const directBody = (await directRes.json()) as {
        ip: string;
        ips: string[];
        trustProxy: unknown;
      };
      assert.equal(directBody.ip, "127.0.0.1");
      assert.deepEqual(directBody.ips, []);
      assert.equal(directBody.trustProxy, false);

      const spoofedRes = await fetch(`${baseUrl}/__test_client_ip`, {
        headers: { "X-Forwarded-For": "203.0.113.99, 198.51.100.2" },
      });
      const spoofedBody = (await spoofedRes.json()) as {
        ip: string;
        ips: string[];
      };
      assert.equal(spoofedBody.ip, "127.0.0.1");
      assert.deepEqual(spoofedBody.ips, []);
    });
  }
});

test("2. explicit trusted proxy hop count resolves client IP without blindly trusting true", async () => {
  assert.equal(parseTrustProxy("1"), 1);
  assert.equal(parseTrustProxy("2"), 2);
  assert.equal(parseTrustProxy(String(MAX_TRUST_PROXY_HOPS)), MAX_TRUST_PROXY_HOPS);

  await withProxyProbeServer({ TRUST_PROXY: "1" }, async (baseUrl, app) => {
    assert.equal(app.get("trust proxy"), 1);

    const noHeaderRes = await fetch(`${baseUrl}/__test_client_ip`);
    const noHeaderBody = (await noHeaderRes.json()) as { ip: string; ips: string[] };
    assert.equal(noHeaderBody.ip, "127.0.0.1");
    assert.deepEqual(noHeaderBody.ips, []);

    const proxiedRes = await fetch(`${baseUrl}/__test_client_ip`, {
      headers: { "X-Forwarded-For": "203.0.113.50" },
    });
    const proxiedBody = (await proxiedRes.json()) as { ip: string; ips: string[] };
    assert.equal(proxiedBody.ip, "203.0.113.50");
    assert.deepEqual(proxiedBody.ips, ["203.0.113.50"]);
  });

  await withProxyProbeServer({ TRUST_PROXY: "2" }, async (baseUrl, app) => {
    assert.equal(app.get("trust proxy"), 2);

    const twoHopRes = await fetch(`${baseUrl}/__test_client_ip`, {
      headers: { "X-Forwarded-For": "198.51.100.10, 10.0.0.5" },
    });
    const twoHopBody = (await twoHopRes.json()) as { ip: string; ips: string[] };
    assert.equal(twoHopBody.ip, "198.51.100.10");
    assert.deepEqual(twoHopBody.ips, ["198.51.100.10", "10.0.0.5"]);
  });
});

test("3. spoofed left-side X-Forwarded-For entries cannot forge req.ip under bounded hop counts", async () => {
  await withProxyProbeServer({ TRUST_PROXY: "1" }, async (baseUrl) => {
    // Client sent spoofed X-Forwarded-For: 198.51.100.99; single trusted proxy appended real client IP 203.0.113.50
    const res = await fetch(`${baseUrl}/__test_client_ip`, {
      headers: { "X-Forwarded-For": "198.51.100.99, 203.0.113.50" },
    });
    const body = (await res.json()) as { ip: string; ips: string[] };
    assert.equal(body.ip, "203.0.113.50");
    assert.deepEqual(body.ips, ["203.0.113.50"]);
  });

  await withProxyProbeServer({ TRUST_PROXY: "2" }, async (baseUrl) => {
    // Client sent spoofed X-Forwarded-For: 192.0.2.250; two trusted hops appended 198.51.100.10 and 10.0.0.5
    const res = await fetch(`${baseUrl}/__test_client_ip`, {
      headers: { "X-Forwarded-For": "192.0.2.250, 198.51.100.10, 10.0.0.5" },
    });
    const body = (await res.json()) as { ip: string; ips: string[] };
    assert.equal(body.ip, "198.51.100.10");
    assert.deepEqual(body.ips, ["198.51.100.10", "10.0.0.5"]);
  });
});

test("4. invalid TRUST_PROXY values are rejected at startup without leaking raw values", () => {
  const invalidValues = [
    "true",
    "TRUE",
    "yes",
    "on",
    "-1",
    "1.5",
    String(MAX_TRUST_PROXY_HOPS + 1),
    "100",
    "1e2",
    "0x1",
    "not-a-hop",
    "loopback",
    "uniquelocal",
    "127.0.0.1",
    "*",
    "1, 2",
  ];

  for (const invalid of invalidValues) {
    assert.throws(
      () =>
        createEnv({
          NODE_ENV: "production",
          BASE_URL: "https://api.example.com",
          RATE_LIMIT_KEY_SECRET: TEST_RATE_LIMIT_SECRET,
          TRUST_PROXY: invalid,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        if (invalid.length >= 3) {
          assert.equal(err.message.includes(invalid), false);
        }
        return true;
      },
    );
  }
});

test("5. TRUST_PROXY preserves health endpoints and Step 1 strict CORS behavior", async () => {
  await withProxyProbeServer({ TRUST_PROXY: "1" }, async (baseUrl) => {
    const allowedRes = await fetch(`${baseUrl}/health`, {
      headers: {
        Origin: "https://app.example.com",
        "X-Forwarded-For": "203.0.113.50",
      },
    });
    assert.equal(allowedRes.status, 200);
    assert.equal(allowedRes.headers.get("access-control-allow-origin"), "https://app.example.com");
    assert.equal(allowedRes.headers.get("access-control-allow-credentials"), "true");
    await allowedRes.arrayBuffer();

    const blockedRes = await fetch(`${baseUrl}/trpc/health`, {
      headers: {
        Origin: "https://attacker.vercel.app",
        "X-Forwarded-For": "203.0.113.50",
      },
    });
    assert.equal(blockedRes.headers.get("access-control-allow-origin"), null);
    await blockedRes.arrayBuffer();
  });
});
