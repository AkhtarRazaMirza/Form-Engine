import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createPgDatabase, sql } from "@repo/database";
import { PostgresRateLimitStore, RateLimitStoreTimeoutError } from "./index";
import { createEnv } from "../../../apps/api/src/env";
import { createApp } from "../../../apps/api/src/server";
import { RateLimitKeyBuilder, canonicalizeIp } from "../../../apps/api/src/rate-limit/keys";

const TEST_DB_URL = process.env.RATE_LIMIT_TEST_DATABASE_URL;
const SECRET_V1 = "pg-integration-rate-limit-secret-v1-a8f3e2c1b9d47065";
const SECRET_V2 = "pg-integration-rate-limit-secret-v2-f9c1d4b8e7a23056";

test(
  "PG Integration 1: Atomic window-boundary lock contention resets expired window using post-lock clock_timestamp()",
  { skip: !TEST_DB_URL ? "RATE_LIMIT_TEST_DATABASE_URL not set" : false },
  async () => {
    const connA = createPgDatabase(TEST_DB_URL!);
    const connB = createPgDatabase(TEST_DB_URL!);
    const storeA = new PostgresRateLimitStore({ database: connA.db, cleanupIntervalHits: 0 });
    const storeB = new PostgresRateLimitStore({ database: connB.db, cleanupIntervalHits: 0 });

    const bucketKey = `v1:apiGeneral:${"a".repeat(64)}`;
    try {
      await connA.db.execute(sql`DELETE FROM rate_limit_buckets`);

      const windowMs = 250;
      const seeded = await storeA.consume({ bucketKey, limit: 5, windowMs });
      assert.equal(seeded.count, 1);

      // Session A acquires pg_advisory_xact_lock BEFORE expiry and holds it across the 250ms boundary
      let lockAcquiredResolve!: () => void;
      const lockAcquired = new Promise<void>((r) => {
        lockAcquiredResolve = r;
      });

      const sessionATask = connA.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${bucketKey}, 0))`);
        lockAcquiredResolve();
        // Hold lock past window expiration (400ms > 250ms)
        await new Promise((r) => setTimeout(r, 400));
      });

      await lockAcquired;

      // Session B starts BEFORE the 250ms window expires, and blocks waiting on Session A's lock
      const sessionBStart = Date.now();
      const sessionBTask = storeB.consume({ bucketKey, limit: 5, windowMs });

      const [, resultB] = await Promise.all([sessionATask, sessionBTask]);
      const elapsedMs = Date.now() - sessionBStart;
      assert.ok(elapsedMs >= 350, `Session B should have waited for Session A lock (elapsed ${elapsedMs}ms)`);

      // Because clock_timestamp() is sampled AFTER lock acquisition, Session B MUST reset count=1
      assert.equal(resultB.count, 1, "Expired window must reset to count=1 after lock release");
      assert.ok(
        resultB.windowExpiresAt.getTime() > seeded.windowExpiresAt.getTime(),
        "New window_expires_at must advance past the expired window",
      );
    } finally {
      await connA.pool.end();
      await connB.pool.end();
    }
  },
);

test(
  "PG Integration 2: Two separate Express instances share PostgreSQL atomic counters, opaque bucket keys, rotation, and bounded cleanup",
  { skip: !TEST_DB_URL ? "RATE_LIMIT_TEST_DATABASE_URL not set" : false },
  async () => {
    const connA = createPgDatabase(TEST_DB_URL!);
    const connB = createPgDatabase(TEST_DB_URL!);
    const storeA = new PostgresRateLimitStore({ database: connA.db, cleanupIntervalHits: 0 });
    const storeB = new PostgresRateLimitStore({ database: connB.db, cleanupIntervalHits: 0 });

    const env = createEnv({
      NODE_ENV: "production",
      BASE_URL: "https://api.example.com",
      WEB_ORIGIN: "https://app.example.com",
      RATE_LIMIT_KEY_SECRET: SECRET_V1,
      RATE_LIMIT_API_GENERAL_ANON_MAX: "10",
    });

    const appA = createApp(env, { rateLimit: { store: storeA } });
    const appB = createApp(env, { rateLimit: { store: storeB } });
    const serverA = http.createServer(appA);
    const serverB = http.createServer(appB);

    await Promise.all([
      new Promise<void>((r) => serverA.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => serverB.listen(0, "127.0.0.1", r)),
    ]);

    const baseUrlA = `http://127.0.0.1:${(serverA.address() as AddressInfo).port}`;
    const baseUrlB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;

    try {
      await connA.db.execute(sql`DELETE FROM rate_limit_buckets`);

      // Fire 16 concurrent interleaved requests across appA and appB for limit=10
      const requests = Array.from({ length: 16 }, (_, idx) => {
        const target = idx % 2 === 0 ? baseUrlA : baseUrlB;
        return fetch(`${target}/trpc/auth.signOut`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
      });

      const responses = await Promise.all(requests);
      const statuses = responses.map((r) => r.status);
      const allowed = statuses.filter((s) => s === 200).length;
      const blocked = statuses.filter((s) => s === 429).length;

      assert.equal(allowed, 10, `Expected exactly 10 allowed across instances, got ${allowed}`);
      assert.equal(blocked, 6, `Expected exactly 6 blocked across instances, got ${blocked}`);

      // Subsequent calls on either instance return 429
      assert.equal(
        (await fetch(`${baseUrlA}/trpc/auth.signOut`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status,
        429,
      );
      assert.equal(
        (await fetch(`${baseUrlB}/api/authentication/signOut`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status,
        429,
      );

      // Verify stored rows contain only opaque HMAC keys (zero raw IPs/emails/userIds)
      const rows = await connA.db.execute(sql`SELECT bucket_key, count FROM rate_limit_buckets`);
      assert.equal(rows.rows.length, 1);
      const storedKey = String((rows.rows[0] as { bucket_key: string }).bucket_key);
      assert.match(storedKey, /^v1:apiGeneral:[0-9a-f]{64}$/);
      assert.equal(storedKey.includes("127.0.0.1"), false);

      // Key rotation consistency across two rotated instances (v2 with v1 previous grace)
      const envRotated = createEnv({
        NODE_ENV: "production",
        BASE_URL: "https://api.example.com",
        WEB_ORIGIN: "https://app.example.com",
        RATE_LIMIT_KEY_SECRET: SECRET_V2,
        RATE_LIMIT_KEY_VERSION: "v2",
        RATE_LIMIT_KEY_SECRET_PREVIOUS: SECRET_V1,
        RATE_LIMIT_API_GENERAL_ANON_MAX: "10",
      });
      const kbRot = new RateLimitKeyBuilder({
        currentVersion: envRotated.RATE_LIMIT_KEY_VERSION,
        currentSecret: envRotated.RATE_LIMIT_KEY_SECRET,
        previousVersion: envRotated.RATE_LIMIT_KEY_PREVIOUS_VERSION,
        previousSecret: envRotated.RATE_LIMIT_KEY_SECRET_PREVIOUS,
      });
      const rotKeys = kbRot.build("apiGeneral", [canonicalizeIp("127.0.0.1")]);
      // Combined v1 (already >10) + v2 must immediately block across both stores!
      const rotResA = await storeA.consume({
        bucketKey: rotKeys.bucketKey,
        previousBucketKey: rotKeys.previousBucketKey,
        limit: 10,
        windowMs: 60_000,
      });
      assert.equal(rotResA.allowed, false);
      const rotResB = await storeB.consume({
        bucketKey: rotKeys.bucketKey,
        previousBucketKey: rotKeys.previousBucketKey,
        limit: 10,
        windowMs: 60_000,
      });
      assert.equal(rotResB.allowed, false);

      // Seed expired rows + verify bounded cleanupExpired(batchSize=2)
      await connA.db.execute(sql`
        INSERT INTO rate_limit_buckets (bucket_key, count, window_expires_at)
        VALUES
          (${`v1:apiGeneral:${"1".repeat(64)}`}, 1, clock_timestamp() - interval '10 minutes'),
          (${`v1:apiGeneral:${"2".repeat(64)}`}, 1, clock_timestamp() - interval '9 minutes'),
          (${`v1:apiGeneral:${"3".repeat(64)}`}, 1, clock_timestamp() - interval '8 minutes')
      `);
      const deletedBatch = await storeA.cleanupExpired(2);
      assert.equal(deletedBatch, 2, "cleanupExpired must obey bounded batchSize=2");
      const deletedRest = await storeA.cleanupExpired(10);
      assert.equal(deletedRest, 1, "Remaining 1 expired row cleaned up without deleting active rows");
    } finally {
      await Promise.all([
        new Promise<void>((resolve, reject) => serverA.close((e) => (e ? reject(e) : resolve()))),
        new Promise<void>((resolve, reject) => serverB.close((e) => (e ? reject(e) : resolve()))),
      ]);
      await connA.pool.end();
      await connB.pool.end();
    }
  },
);

test(
  "PG Integration 3: Multi-lock rotation consume() enforces single bounded transaction deadline and fails closed with 503",
  { skip: !TEST_DB_URL ? "RATE_LIMIT_TEST_DATABASE_URL not set" : false },
  async () => {
    const connA = createPgDatabase(TEST_DB_URL!);
    const connB = createPgDatabase(TEST_DB_URL!);
    const storeB = new PostgresRateLimitStore({
      database: connB.db,
      cleanupIntervalHits: 0,
      storeTimeoutMs: 250,
    });

    const key1 = `v2:apiGeneral:${"b".repeat(64)}`;
    const key2 = `v1:apiGeneral:${"c".repeat(64)}`;
    const [firstKey, secondKey] = [key1, key2].sort();

    let releaseLocksResolve: (() => void) | undefined;

    try {
      await connA.db.execute(sql`DELETE FROM rate_limit_buckets`);

      const kb = new RateLimitKeyBuilder({
        currentVersion: "v2",
        currentSecret: SECRET_V2,
        previousVersion: "v1",
        previousSecret: SECRET_V1,
      });
      const httpKeys = kb.build("apiGeneral", [canonicalizeIp("127.0.0.1")]);

      let locksHeldResolve!: () => void;
      const locksHeld = new Promise<void>((r) => {
        locksHeldResolve = r;
      });
      const releaseLocks = new Promise<void>((r) => {
        releaseLocksResolve = r;
      });

      const holderTask = connA.db.transaction(async (tx) => {
        // Lock both synthetic rotation keys AND the HTTP endpoint's apiGeneral key
        const orderedLocks = [firstKey!, secondKey!, httpKeys.bucketKey, httpKeys.previousBucketKey!].sort();
        for (const lockKey of orderedLocks) {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
        }
        locksHeldResolve();
        await releaseLocks;
      });

      await locksHeld;

      const startMs = Date.now();
      await assert.rejects(() =>
        storeB.consume({
          bucketKey: key1,
          previousBucketKey: key2,
          limit: 5,
          windowMs: 60_000,
        }),
      );
      const elapsedMs = Date.now() - startMs;
      assert.ok(
        elapsedMs < 480,
        `Multi-lock transaction must abort within single 250ms budget (elapsed ${elapsedMs}ms)`,
      );

      // Verify HTTP request through Express also fails closed with 503 when rotation locks time out
      const env = createEnv({
        NODE_ENV: "production",
        BASE_URL: "https://api.example.com",
        WEB_ORIGIN: "https://app.example.com",
        RATE_LIMIT_KEY_SECRET: SECRET_V2,
        RATE_LIMIT_KEY_VERSION: "v2",
        RATE_LIMIT_KEY_SECRET_PREVIOUS: SECRET_V1,
      });
      const app = createApp(env, { rateLimit: { store: storeB } });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const timedOutHttp = await fetch(`${baseUrl}/trpc/auth.signOut`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(timedOutHttp.status, 503);

        // Release holder locks and confirm clean recovery with no stuck transaction or leaked locks
        releaseLocksResolve?.();
        await holderTask;

        const recovered = await storeB.consume({
          bucketKey: key1,
          previousBucketKey: key2,
          limit: 5,
          windowMs: 60_000,
        });
        assert.equal(recovered.allowed, true);
        assert.equal(recovered.count, 1);

        const httpOk = await fetch(`${baseUrl}/trpc/auth.signOut`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(httpOk.status, 200);
      } finally {
        releaseLocksResolve?.();
        await holderTask.catch(() => undefined);
        await new Promise<void>((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve())),
        );
      }
    } finally {
      releaseLocksResolve?.();
      await connA.pool.end();
      await connB.pool.end();
    }
  },
);

test(
  "PG Integration 4: Saturated pool connection-acquisition timeout fails fast with 503 instead of hanging",
  { skip: !TEST_DB_URL ? "RATE_LIMIT_TEST_DATABASE_URL not set" : false },
  async () => {
    const connLimited = createPgDatabase(TEST_DB_URL!, {
      connectionTimeoutMillis: 200,
      queryTimeoutMs: 2000,
      max: 1,
    });
    const storeLimited = new PostgresRateLimitStore({
      database: connLimited.db,
      cleanupIntervalHits: 0,
      storeTimeoutMs: 3000,
    });

    const env = createEnv({
      NODE_ENV: "production",
      BASE_URL: "https://api.example.com",
      WEB_ORIGIN: "https://app.example.com",
      RATE_LIMIT_KEY_SECRET: SECRET_V1,
    });
    const app = createApp(env, { rateLimit: { store: storeLimited } });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    let acquiredResolve!: () => void;
    const acquired = new Promise<void>((r) => {
      acquiredResolve = r;
    });
    let releaseResolve!: () => void;
    const release = new Promise<void>((r) => {
      releaseResolve = r;
    });

    const blockerTask = connLimited.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1`);
      acquiredResolve();
      await release;
    });

    try {
      await acquired;
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      const startMs = Date.now();
      const res = await fetch(`${baseUrl}/trpc/auth.signOut`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const elapsedMs = Date.now() - startMs;

      assert.equal(res.status, 503);
      assert.ok(elapsedMs < 600, `Expected fast fail-closed 503 on exhausted pool, took ${elapsedMs}ms`);
    } finally {
      releaseResolve();
      await blockerTask;
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
      await connLimited.pool.end();
    }
  },
);

test(
  "PG Integration 5: Timed-out consume() and cleanupExpired() do not starve max:1 pool, leak transactions, or trigger unhandled rejections",
  { skip: !TEST_DB_URL ? "RATE_LIMIT_TEST_DATABASE_URL not set" : false },
  async () => {
    // Shared max:1 pool without global query_timeout (matches production pool timeout behavior)
    const connSingle = createPgDatabase(TEST_DB_URL!, {
      connectionTimeoutMillis: 1500,
      max: 1,
    });
    const connHolder = createPgDatabase(TEST_DB_URL!);

    const storeFastTimeout = new PostgresRateLimitStore({
      database: connSingle.db,
      cleanupIntervalHits: 0,
      storeTimeoutMs: 100,
    });
    const storeRecovery = new PostgresRateLimitStore({
      database: connSingle.db,
      cleanupIntervalHits: 0,
      storeTimeoutMs: 1500,
    });

    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    const bucketKey = `v1:apiGeneral:${"d".repeat(64)}`;
    const expiredKey = `v1:apiGeneral:${"e".repeat(64)}`;
    let releaseHolderResolve: (() => void) | undefined;

    try {
      await connHolder.db.execute(sql`DELETE FROM rate_limit_buckets`);

      // A. Repeated advisory-lock timeouts on max:1 pool must not leak clients or leave open transactions
      let lockHeldResolve!: () => void;
      const lockHeld = new Promise<void>((r) => {
        lockHeldResolve = r;
      });
      const releaseHolder = new Promise<void>((r) => {
        releaseHolderResolve = r;
      });

      const holderTask = connHolder.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${bucketKey}, 0))`);
        lockHeldResolve();
        await releaseHolder;
      });
      await lockHeld;

      for (let i = 0; i < 3; i++) {
        await assert.rejects(() =>
          storeFastTimeout.consume({ bucketKey, limit: 5, windowMs: 60_000 }),
        );
      }

      releaseHolderResolve?.();
      await holderTask;

      // Single-connection pool must remain immediately usable (and prior timeouts must not have incremented count)
      const afterLockTimeout = await storeRecovery.consume({
        bucketKey,
        limit: 5,
        windowMs: 60_000,
      });
      assert.equal(afterLockTimeout.allowed, true);
      assert.equal(afterLockTimeout.count, 1);

      // B. runWithDeadline expires while waiting for pool.connect() on occupied max:1 pool
      let singleAcquiredResolve!: () => void;
      const singleAcquired = new Promise<void>((r) => {
        singleAcquiredResolve = r;
      });
      let singleReleaseResolve!: () => void;
      const singleRelease = new Promise<void>((r) => {
        singleReleaseResolve = r;
      });

      const occupyPoolTask = connSingle.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1`);
        singleAcquiredResolve();
        await singleRelease;
      });
      await singleAcquired;

      await assert.rejects(
        () => storeFastTimeout.consume({ bucketKey, limit: 5, windowMs: 60_000 }),
        (err: unknown) => err instanceof RateLimitStoreTimeoutError && err.code === "ETIMEDOUT",
      );

      // Hold past the 100ms storeTimeoutMs so late pool.connect() hits applyRemainingBudget() <= 0 and rolls back
      await new Promise((r) => setTimeout(r, 120));
      singleReleaseResolve();
      await occupyPoolTask;

      // Allow the late connect callback a tick to abort and release back into the max:1 pool
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(connSingle.pool.totalCount, 1);
      assert.equal(connSingle.pool.waitingCount, 0);

      const afterConnectTimeout = await storeRecovery.consume({
        bucketKey,
        limit: 5,
        windowMs: 60_000,
      });
      assert.equal(afterConnectTimeout.allowed, true);
      assert.equal(afterConnectTimeout.count, 2);

      // C. cleanupExpired() row-lock timeout does not starve max:1 pool and recovers cleanly
      await connHolder.db.execute(sql`
        INSERT INTO rate_limit_buckets (bucket_key, count, window_expires_at)
        VALUES (${expiredKey}, 1, clock_timestamp() - interval '10 minutes')
      `);

      let rowLockHeldResolve!: () => void;
      const rowLockHeld = new Promise<void>((r) => {
        rowLockHeldResolve = r;
      });
      let rowLockReleaseResolve!: () => void;
      const rowLockRelease = new Promise<void>((r) => {
        rowLockReleaseResolve = r;
      });

      const rowLockTask = connHolder.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT bucket_key FROM rate_limit_buckets WHERE bucket_key = ${expiredKey} FOR UPDATE`,
        );
        rowLockHeldResolve();
        await rowLockRelease;
      });
      await rowLockHeld;

      await assert.rejects(() => storeFastTimeout.cleanupExpired(10));

      rowLockReleaseResolve();
      await rowLockTask;

      const deleted = await storeRecovery.cleanupExpired(10);
      assert.equal(deleted, 1);

      // Verify ordinary application query on the same pool succeeds with zero open transactions
      const ping = await connSingle.db.execute(sql`SELECT 1 AS ok`);
      assert.equal(Number((ping.rows[0] as { ok: number }).ok), 1);
      assert.equal(connSingle.pool.idleCount, 1);
      assert.equal(connSingle.pool.waitingCount, 0);
      assert.equal(unhandledRejections.length, 0, "Zero unhandled rejections allowed across timeouts");
    } finally {
      releaseHolderResolve?.();
      process.off("unhandledRejection", onUnhandledRejection);
      await connSingle.pool.end();
      await connHolder.pool.end();
    }
  },
);

test(
  "PG Integration 6: Prolonged max:1 pool saturation cancels queued consume() callers without accumulating pool.waitingCount or stale transactions",
  { skip: !TEST_DB_URL ? "RATE_LIMIT_TEST_DATABASE_URL not set" : false },
  async () => {
    const connSingle = createPgDatabase(TEST_DB_URL!, {
      connectionTimeoutMillis: 3000,
      max: 1,
    });
    const storeShort = new PostgresRateLimitStore({
      database: connSingle.db,
      cleanupIntervalHits: 0,
      storeTimeoutMs: 60,
    });
    const storeRecovery = new PostgresRateLimitStore({
      database: connSingle.db,
      cleanupIntervalHits: 0,
      storeTimeoutMs: 1500,
    });

    const bucketKey = `v1:apiGeneral:${"f".repeat(64)}`;
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    const originalConnect = connSingle.pool.connect.bind(connSingle.pool);
    let connectCallsDuringSaturation = 0;
    let releaseSingleResolve: (() => void) | undefined;

    try {
      await connSingle.db.execute(sql`DELETE FROM rate_limit_buckets`);

      let singleHeldResolve!: () => void;
      const singleHeld = new Promise<void>((r) => {
        singleHeldResolve = r;
      });
      const releaseSingle = new Promise<void>((r) => {
        releaseSingleResolve = r;
      });

      const holderTask = connSingle.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1`);
        singleHeldResolve();
        await releaseSingle;
      });
      await singleHeld;

      // Spy on pool.connect() while the single connection is held
      connSingle.pool.connect = ((...args: Parameters<typeof originalConnect>) => {
        connectCallsDuringSaturation += 1;
        return originalConnect(...args);
      }) as typeof connSingle.pool.connect;

      // Fire 25 concurrent consume() calls with short storeTimeoutMs (60ms << 3000ms connectionTimeoutMillis)
      const results = await Promise.allSettled(
        Array.from({ length: 25 }, () =>
          storeShort.consume({
            bucketKey,
            limit: 100,
            windowMs: 60_000,
          }),
        ),
      );

      for (const outcome of results) {
        assert.equal(outcome.status, "rejected");
        assert.ok(outcome.reason instanceof RateLimitStoreTimeoutError);
        assert.equal(outcome.reason.code, "ETIMEDOUT");
      }

      // Before releasing the held connection, pool.waitingCount must remain 0 (no abandoned pool.connect() pile)
      assert.equal(connSingle.pool.waitingCount, 0);
      assert.equal(connectCallsDuringSaturation, 0);

      // Release the held connection and verify zero stale transactions or counter increments occur
      releaseSingleResolve?.();
      await holderTask;
      await new Promise((r) => setTimeout(r, 50));

      assert.equal(connectCallsDuringSaturation, 0);
      const rowsAfterRelease = await connSingle.db.execute(
        sql`SELECT bucket_key, count FROM rate_limit_buckets WHERE bucket_key = ${bucketKey}`,
      );
      assert.equal(rowsAfterRelease.rows.length, 0);

      // Restore original connect and confirm the pool recovers cleanly with count = 1
      connSingle.pool.connect = originalConnect;
      const recovered = await storeRecovery.consume({
        bucketKey,
        limit: 100,
        windowMs: 60_000,
      });
      assert.equal(recovered.allowed, true);
      assert.equal(recovered.count, 1);
      assert.equal(connSingle.pool.idleCount, 1);
      assert.equal(connSingle.pool.waitingCount, 0);
      assert.equal(unhandledRejections.length, 0);
    } finally {
      connSingle.pool.connect = originalConnect;
      releaseSingleResolve?.();
      process.off("unhandledRejection", onUnhandledRejection);
      await connSingle.pool.end();
    }
  },
);
