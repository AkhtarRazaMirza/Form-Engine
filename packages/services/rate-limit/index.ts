import { db, sql } from "@repo/database";
import { logger } from "@repo/logger";

export interface RateLimitCheckInput {
  bucketKey: string;
  limit: number;
  windowMs: number;
  previousBucketKey?: string;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  resetAfterSeconds: number;
  resetEpochSeconds: number;
  retryAfterSeconds: number;
  windowExpiresAt: Date;
  evaluatedAt: Date;
}

export interface RateLimitStore {
  readonly kind: "postgres" | "memory" | "custom";
  consume(input: RateLimitCheckInput): Promise<RateLimitCheckResult>;
  cleanupExpired?(batchSize?: number): Promise<number>;
  drainPendingCleanup?(): Promise<void>;
}

export interface RateLimitDbExecutor {
  execute: typeof db.execute;
}

export interface RateLimitDatabase {
  transaction<T>(fn: (tx: RateLimitDbExecutor) => Promise<T>): Promise<T>;
  execute: typeof db.execute;
}

const DEFAULT_CLEANUP_BATCH_SIZE = 500;
const MAX_CLEANUP_BATCH_SIZE = 5000;
const DEFAULT_CLEANUP_INTERVAL_HITS = 100;
const DEFAULT_STORE_TIMEOUT_MS = 3000;
const DEFAULT_MAX_CONCURRENT_OPERATIONS = 16;
const DEFAULT_MAX_PENDING_WAITERS = 1000;
const POOL_SATURATION_POLL_INTERVAL_MS = 25;
const MAX_COUNTER_VALUE = 2_147_483_647;

export class RateLimitStoreTimeoutError extends Error {
  public readonly code = "ETIMEDOUT" as const;

  constructor(timeoutMs: number) {
    super(`Rate-limit store operation exceeded ${timeoutMs}ms budget`);
    this.name = "RateLimitStoreTimeoutError";
  }
}

async function raceWithDeadline<T>(
  operationPromise: Promise<T>,
  remainingTimeoutMs: number,
  reportedTimeoutMs: number,
): Promise<T> {
  if (remainingTimeoutMs <= 0) {
    return operationPromise;
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(new RateLimitStoreTimeoutError(reportedTimeoutMs));
    }, remainingTimeoutMs);
    timeoutId.unref?.();
  });

  try {
    return await Promise.race([operationPromise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

interface PoolLike {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
  readonly options?: {
    readonly max?: number;
    readonly connectionTimeoutMillis?: number;
  };
  on?: (event: string, listener: () => void) => unknown;
  removeListener?: (event: string, listener: () => void) => unknown;
}

function detectPool(database: RateLimitDatabase, explicitPool?: PoolLike): PoolLike | null {
  const candidate =
    explicitPool ??
    (typeof database === "object" && database !== null && "$client" in database
      ? (database as { $client?: unknown }).$client
      : undefined);

  if (
    typeof candidate === "object" &&
    candidate !== null &&
    typeof (candidate as PoolLike).totalCount === "number" &&
    typeof (candidate as PoolLike).idleCount === "number" &&
    typeof (candidate as PoolLike).waitingCount === "number"
  ) {
    return candidate as PoolLike;
  }
  return null;
}

interface PendingSlotWaiter {
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  resolve: () => void;
  reject: (err: Error) => void;
}

function parseDateValue(raw: unknown, fieldName: string): Date {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw;
  }
  if (typeof raw === "string" || typeof raw === "number") {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  throw new Error(`Invalid ${fieldName} returned from rate-limit store`);
}

function parseIntValue(raw: unknown, fieldName: string): number {
  if (typeof raw === "number" && Number.isSafeInteger(raw)) {
    return raw;
  }
  if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isSafeInteger(parsed)) {
      return parsed;
    }
  }
  throw new Error(`Invalid ${fieldName} returned from rate-limit store`);
}

export function validateCheckInput(input: RateLimitCheckInput): void {
  if (!input.bucketKey || input.bucketKey.length > 128) {
    throw new Error("Invalid rate-limit bucket key length");
  }
  if (
    input.previousBucketKey !== undefined &&
    (!input.previousBucketKey || input.previousBucketKey.length > 128)
  ) {
    throw new Error("Invalid previous rate-limit bucket key length");
  }
  if (!Number.isSafeInteger(input.limit) || input.limit < 1) {
    throw new Error("Rate-limit max requests must be a positive integer");
  }
  if (!Number.isSafeInteger(input.windowMs) || input.windowMs < 1) {
    throw new Error("Rate-limit windowMs must be a positive integer");
  }
}

export function buildRateLimitCheckResult(opts: {
  limit: number;
  currentCount: number;
  currentExpiresAt: Date;
  evaluatedAt: Date;
  previousCount?: number;
  previousExpiresAt?: Date | null;
}): RateLimitCheckResult {
  const evaluatedAtMs = opts.evaluatedAt.getTime();
  const currentExpiresMs = opts.currentExpiresAt.getTime();
  const previousExpiresAt = opts.previousExpiresAt ?? null;
  const previousExpiresMs = previousExpiresAt ? previousExpiresAt.getTime() : null;
  const rawPrevCount = opts.previousCount ?? 0;
  const hasActivePrevious =
    rawPrevCount > 0 && previousExpiresMs !== null && previousExpiresMs > evaluatedAtMs;
  const prevCount = hasActivePrevious ? rawPrevCount : 0;

  const totalCount = Math.min(MAX_COUNTER_VALUE, opts.currentCount + prevCount);
  const allowed = totalCount <= opts.limit;
  const remaining = Math.max(0, opts.limit - totalCount);

  let effectiveExpiresAt = opts.currentExpiresAt;
  if (!allowed && hasActivePrevious && previousExpiresAt && previousExpiresMs !== null) {
    if (previousExpiresMs <= currentExpiresMs) {
      // Previous window expires first, leaving only opts.currentCount active.
      // Another request (+1) is allowed then iff opts.currentCount < opts.limit.
      effectiveExpiresAt =
        opts.currentCount < opts.limit ? previousExpiresAt : opts.currentExpiresAt;
    } else {
      // Current window expires first, leaving prevCount active.
      // Another request (+1) is allowed then iff prevCount < opts.limit.
      effectiveExpiresAt =
        prevCount < opts.limit ? opts.currentExpiresAt : previousExpiresAt;
    }
  }

  const remainingMs = Math.max(0, effectiveExpiresAt.getTime() - evaluatedAtMs);
  const resetAfterSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil(remainingMs / 1000));
  const resetEpochSeconds = Math.ceil(effectiveExpiresAt.getTime() / 1000);

  return {
    allowed,
    count: totalCount,
    limit: opts.limit,
    remaining,
    resetAfterSeconds,
    resetEpochSeconds,
    retryAfterSeconds,
    windowExpiresAt: effectiveExpiresAt,
    evaluatedAt: opts.evaluatedAt,
  };
}

export interface PostgresRateLimitStoreOptions {
  database?: RateLimitDatabase;
  pool?: PoolLike;
  cleanupBatchSize?: number;
  cleanupIntervalHits?: number;
  storeTimeoutMs?: number;
  maxConcurrentOperations?: number;
  maxPendingWaiters?: number;
}

export class PostgresRateLimitStore implements RateLimitStore {
  public readonly kind = "postgres" as const;
  private readonly database: RateLimitDatabase;
  private readonly pool: PoolLike | null;
  private readonly cleanupBatchSize: number;
  private readonly cleanupIntervalHits: number;
  private readonly storeTimeoutMs: number;
  private readonly maxConcurrentOperations: number;
  private readonly maxPendingWaiters: number;
  private inFlightOperations = 0;
  private readonly pendingWaiters: PendingSlotWaiter[] = [];
  private poolHooksAttached = false;
  private saturationPollTimer: ReturnType<typeof setInterval> | undefined;
  private readonly onPoolWakeup = (): void => {
    queueMicrotask(() => {
      this.drainWaiters();
    });
  };
  private hitCounter = 0;
  private readonly pendingCleanups = new Set<Promise<number>>();

  constructor(options: PostgresRateLimitStoreOptions = {}) {
    this.database = options.database ?? db;
    this.pool = detectPool(this.database, options.pool);
    this.cleanupBatchSize = Math.min(
      MAX_CLEANUP_BATCH_SIZE,
      Math.max(1, options.cleanupBatchSize ?? DEFAULT_CLEANUP_BATCH_SIZE),
    );
    this.cleanupIntervalHits = Math.max(0, options.cleanupIntervalHits ?? DEFAULT_CLEANUP_INTERVAL_HITS);
    this.storeTimeoutMs = Math.max(0, options.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS);
    if (options.maxConcurrentOperations !== undefined) {
      this.maxConcurrentOperations = Math.max(1, Math.trunc(options.maxConcurrentOperations));
    } else if (this.pool) {
      const poolMax = Math.max(1, this.pool.options?.max ?? 10);
      this.maxConcurrentOperations = Math.max(
        1,
        Math.min(DEFAULT_MAX_CONCURRENT_OPERATIONS, Math.floor(poolMax / 2) || 1),
      );
    } else {
      this.maxConcurrentOperations = DEFAULT_MAX_CONCURRENT_OPERATIONS;
    }
    this.maxPendingWaiters = Math.max(
      1,
      Math.trunc(options.maxPendingWaiters ?? DEFAULT_MAX_PENDING_WAITERS),
    );
  }

  private isPoolSaturated(): boolean {
    if (!this.pool) return false;
    const poolMax = Math.max(1, this.pool.options?.max ?? 10);
    return (
      (this.pool.totalCount >= poolMax && this.pool.idleCount === 0) ||
      this.pool.waitingCount > 0
    );
  }

  private canAcquireImmediately(): boolean {
    return this.inFlightOperations < this.maxConcurrentOperations && !this.isPoolSaturated();
  }

  private ensurePoolWakeupHooks(): void {
    if (this.pool && !this.poolHooksAttached) {
      this.pool.on?.("release", this.onPoolWakeup);
      this.pool.on?.("remove", this.onPoolWakeup);
      this.poolHooksAttached = true;
    }
    if (this.pool && this.saturationPollTimer === undefined) {
      this.saturationPollTimer = setInterval(() => {
        this.drainWaiters();
      }, POOL_SATURATION_POLL_INTERVAL_MS);
      this.saturationPollTimer.unref?.();
    }
  }

  private cleanupPoolWakeupHooksIfIdle(): void {
    if (this.pendingWaiters.length > 0) return;
    if (this.saturationPollTimer !== undefined) {
      clearInterval(this.saturationPollTimer);
      this.saturationPollTimer = undefined;
    }
    if (this.pool && this.poolHooksAttached) {
      this.pool.removeListener?.("release", this.onPoolWakeup);
      this.pool.removeListener?.("remove", this.onPoolWakeup);
      this.poolHooksAttached = false;
    }
  }

  private drainWaiters(): void {
    while (this.pendingWaiters.length > 0 && this.canAcquireImmediately()) {
      const next = this.pendingWaiters.shift()!;
      if (next.settled) continue;
      next.settled = true;
      if (next.timer !== undefined) {
        clearTimeout(next.timer);
      }
      this.inFlightOperations += 1;
      next.resolve();
    }
    this.cleanupPoolWakeupHooksIfIdle();
  }

  private async acquireSlot(deadlineMs: number, totalTimeoutMs: number): Promise<void> {
    if (this.canAcquireImmediately()) {
      this.inFlightOperations += 1;
      return;
    }

    const fallbackTimeoutMs = totalTimeoutMs > 0 ? totalTimeoutMs : DEFAULT_STORE_TIMEOUT_MS;
    if (this.pendingWaiters.length >= this.maxPendingWaiters) {
      throw new RateLimitStoreTimeoutError(fallbackTimeoutMs);
    }

    const remainingStoreMs = totalTimeoutMs > 0 ? deadlineMs - Date.now() : Number.POSITIVE_INFINITY;
    if (remainingStoreMs <= 0) {
      throw new RateLimitStoreTimeoutError(totalTimeoutMs);
    }

    const poolConnTimeoutMs = this.pool?.options?.connectionTimeoutMillis;
    const effectiveWaitMs =
      this.isPoolSaturated() &&
      typeof poolConnTimeoutMs === "number" &&
      poolConnTimeoutMs > 0
        ? Math.min(remainingStoreMs, poolConnTimeoutMs)
        : remainingStoreMs;

    await new Promise<void>((resolve, reject) => {
      const waiter: PendingSlotWaiter = {
        settled: false,
        timer: undefined,
        resolve,
        reject,
      };

      if (Number.isFinite(effectiveWaitMs)) {
        const timeoutMs = Math.max(1, Math.trunc(effectiveWaitMs));
        waiter.timer = setTimeout(() => {
          if (waiter.settled) return;
          waiter.settled = true;
          const idx = this.pendingWaiters.indexOf(waiter);
          if (idx !== -1) {
            this.pendingWaiters.splice(idx, 1);
          }
          this.cleanupPoolWakeupHooksIfIdle();
          reject(new RateLimitStoreTimeoutError(totalTimeoutMs > 0 ? totalTimeoutMs : timeoutMs));
        }, timeoutMs);
        waiter.timer.unref?.();
      }

      this.pendingWaiters.push(waiter);
      this.ensurePoolWakeupHooks();
    });
  }

  private async executeWithDeadline<T>(
    deadlineMs: number,
    totalTimeoutMs: number,
    operation: () => Promise<T>,
  ): Promise<T> {
    await this.acquireSlot(deadlineMs, totalTimeoutMs);

    let operationPromise: Promise<T>;
    try {
      if (totalTimeoutMs > 0 && deadlineMs - Date.now() <= 0) {
        throw new RateLimitStoreTimeoutError(totalTimeoutMs);
      }
      operationPromise = operation();
    } catch (err) {
      this.inFlightOperations = Math.max(0, this.inFlightOperations - 1);
      this.drainWaiters();
      throw err;
    }

    // Keep the execution slot occupied and swallow late rejections until the
    // underlying DB promise settles, preventing abandoned pool.connect() piles.
    void operationPromise
      .catch(() => undefined)
      .finally(() => {
        this.inFlightOperations = Math.max(0, this.inFlightOperations - 1);
        this.drainWaiters();
      });

    if (totalTimeoutMs <= 0) {
      return await operationPromise;
    }

    const remainingMs = Math.max(1, Math.trunc(deadlineMs - Date.now()));
    return await raceWithDeadline(operationPromise, remainingMs, totalTimeoutMs);
  }

  private async applyRemainingBudget(
    tx: RateLimitDbExecutor,
    deadlineMs: number,
  ): Promise<void> {
    if (this.storeTimeoutMs <= 0) return;
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new RateLimitStoreTimeoutError(this.storeTimeoutMs);
    }
    const budgetMs = String(Math.max(1, Math.trunc(remainingMs)));
    await tx.execute(
      sql`SELECT set_config('lock_timeout', ${budgetMs}, true), set_config('statement_timeout', ${budgetMs}, true)`,
    );
  }

  public async consume(input: RateLimitCheckInput): Promise<RateLimitCheckResult> {
    validateCheckInput(input);
    const { bucketKey, limit, windowMs, previousBucketKey } = input;
    const hasPrevious = Boolean(previousBucketKey && previousBucketKey !== bucketKey);
    const totalTimeoutMs = this.storeTimeoutMs;
    const deadlineMs = totalTimeoutMs > 0 ? Date.now() + totalTimeoutMs : Number.POSITIVE_INFINITY;

    const row = await this.executeWithDeadline(
      deadlineMs,
      totalTimeoutMs,
      () =>
        this.database.transaction(async (tx) => {
          await this.applyRemainingBudget(tx, deadlineMs);

          if (hasPrevious && previousBucketKey) {
            const [firstKey, secondKey] = [bucketKey, previousBucketKey].sort();
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${firstKey!}, 0))`);
            await this.applyRemainingBudget(tx, deadlineMs);
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${secondKey!}, 0))`);
            await this.applyRemainingBudget(tx, deadlineMs);

            const result = await tx.execute(sql`
              WITH ts AS MATERIALIZED (
                SELECT clock_timestamp() AS now_utc
              ),
              upserted AS (
                INSERT INTO rate_limit_buckets (bucket_key, count, window_expires_at)
                SELECT ${bucketKey}, 1, ts.now_utc + (${windowMs} * interval '1 millisecond')
                FROM ts
                ON CONFLICT (bucket_key) DO UPDATE
                SET
                  count = CASE
                    WHEN rate_limit_buckets.window_expires_at <= (SELECT now_utc FROM ts) THEN 1
                    ELSE LEAST(rate_limit_buckets.count + 1, ${MAX_COUNTER_VALUE})
                  END,
                  window_expires_at = CASE
                    WHEN rate_limit_buckets.window_expires_at <= (SELECT now_utc FROM ts)
                      THEN (SELECT now_utc FROM ts) + (${windowMs} * interval '1 millisecond')
                    ELSE rate_limit_buckets.window_expires_at
                  END
                RETURNING
                  count,
                  window_expires_at,
                  (SELECT now_utc FROM ts) AS evaluated_at
              )
              SELECT
                upserted.count,
                upserted.window_expires_at,
                upserted.evaluated_at,
                COALESCE(prev.count, 0) AS prev_count,
                prev.window_expires_at AS prev_expires_at
              FROM upserted
              LEFT JOIN rate_limit_buckets prev
                ON prev.bucket_key = ${previousBucketKey}
                AND prev.window_expires_at > upserted.evaluated_at
            `);
            return result.rows[0] as Record<string, unknown> | undefined;
          }

          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${bucketKey}, 0))`);
          await this.applyRemainingBudget(tx, deadlineMs);

          const result = await tx.execute(sql`
            WITH ts AS MATERIALIZED (
              SELECT clock_timestamp() AS now_utc
            )
            INSERT INTO rate_limit_buckets (bucket_key, count, window_expires_at)
            SELECT ${bucketKey}, 1, ts.now_utc + (${windowMs} * interval '1 millisecond')
            FROM ts
            ON CONFLICT (bucket_key) DO UPDATE
            SET
              count = CASE
                WHEN rate_limit_buckets.window_expires_at <= (SELECT now_utc FROM ts) THEN 1
                ELSE LEAST(rate_limit_buckets.count + 1, ${MAX_COUNTER_VALUE})
              END,
              window_expires_at = CASE
                WHEN rate_limit_buckets.window_expires_at <= (SELECT now_utc FROM ts)
                  THEN (SELECT now_utc FROM ts) + (${windowMs} * interval '1 millisecond')
                ELSE rate_limit_buckets.window_expires_at
              END
            RETURNING
              count,
              window_expires_at,
              (SELECT now_utc FROM ts) AS evaluated_at
          `);
          return result.rows[0] as Record<string, unknown> | undefined;
        }),
    );

    if (!row) {
      throw new Error("Rate-limit upsert returned no rows");
    }

    const currentCount = parseIntValue(row.count, "count");
    const currentExpiresAt = parseDateValue(row.window_expires_at, "window_expires_at");
    const evaluatedAt = parseDateValue(row.evaluated_at, "evaluated_at");
    const prevCount =
      hasPrevious && row.prev_count !== undefined && row.prev_count !== null
        ? parseIntValue(row.prev_count, "prev_count")
        : 0;
    const prevExpiresAt =
      hasPrevious && row.prev_expires_at != null
        ? parseDateValue(row.prev_expires_at, "prev_expires_at")
        : null;

    this.maybeScheduleCleanup();

    return buildRateLimitCheckResult({
      limit,
      currentCount,
      currentExpiresAt,
      evaluatedAt,
      previousCount: prevCount,
      previousExpiresAt: prevExpiresAt,
    });
  }

  public async cleanupExpired(batchSize: number = this.cleanupBatchSize): Promise<number> {
    const boundedBatch = Math.min(MAX_CLEANUP_BATCH_SIZE, Math.max(1, Math.trunc(batchSize)));
    const totalTimeoutMs = this.storeTimeoutMs;
    const deadlineMs = totalTimeoutMs > 0 ? Date.now() + totalTimeoutMs : Number.POSITIVE_INFINITY;

    const deleted = await this.executeWithDeadline(
      deadlineMs,
      totalTimeoutMs,
      () =>
        this.database.transaction(async (tx) => {
          await this.applyRemainingBudget(tx, deadlineMs);
          return tx.execute(sql`
            DELETE FROM rate_limit_buckets
            WHERE bucket_key IN (
              SELECT bucket_key
              FROM rate_limit_buckets
              WHERE window_expires_at < clock_timestamp()
              ORDER BY window_expires_at ASC
              LIMIT ${boundedBatch}
            )
          `);
        }),
    );
    return deleted.rowCount ?? 0;
  }

  public async drainPendingCleanup(): Promise<void> {
    if (this.pendingCleanups.size === 0) return;
    await Promise.allSettled(Array.from(this.pendingCleanups));
  }

  private maybeScheduleCleanup(): void {
    if (this.cleanupIntervalHits <= 0) return;
    this.hitCounter += 1;
    if (this.hitCounter % this.cleanupIntervalHits !== 0) return;

    const cleanupPromise = this.cleanupExpired(this.cleanupBatchSize).catch((err: unknown) => {
      const errorName = err instanceof Error ? err.name : typeof err;
      logger.warn("Rate-limit expired bucket cleanup failed", { errorName });
      return 0;
    });

    this.pendingCleanups.add(cleanupPromise);
    void cleanupPromise.finally(() => {
      this.pendingCleanups.delete(cleanupPromise);
    });
  }
}
