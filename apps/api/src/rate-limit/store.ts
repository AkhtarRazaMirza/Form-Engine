import {
  PostgresRateLimitStore,
  buildRateLimitCheckResult,
  validateCheckInput,
  type PostgresRateLimitStoreOptions,
  type RateLimitCheckInput,
  type RateLimitCheckResult,
  type RateLimitDatabase,
  type RateLimitDbExecutor,
  type RateLimitStore,
} from "@repo/trpc/server";

export {
  PostgresRateLimitStore,
  type PostgresRateLimitStoreOptions,
  type RateLimitCheckInput,
  type RateLimitCheckResult,
  type RateLimitDatabase,
  type RateLimitDbExecutor,
  type RateLimitStore,
};

const DEFAULT_CLEANUP_BATCH_SIZE = 500;
const MAX_CLEANUP_BATCH_SIZE = 5000;
const MAX_COUNTER_VALUE = 2_147_483_647;

export interface MemoryRateLimitStoreOptions {
  now?: () => number;
  cleanupBatchSize?: number;
}

interface MemoryBucketEntry {
  count: number;
  windowExpiresAtMs: number;
}

/**
 * Process-local rate-limit store for local development and isolated unit tests only.
 * Must never be used in production or as a fallback when PostgreSQL fails.
 */
export class MemoryRateLimitStore implements RateLimitStore {
  public readonly kind = "memory" as const;
  private readonly buckets = new Map<string, MemoryBucketEntry>();
  private readonly now: () => number;
  private readonly cleanupBatchSize: number;

  constructor(options: MemoryRateLimitStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.cleanupBatchSize = Math.min(
      MAX_CLEANUP_BATCH_SIZE,
      Math.max(1, options.cleanupBatchSize ?? DEFAULT_CLEANUP_BATCH_SIZE),
    );
  }

  public async consume(input: RateLimitCheckInput): Promise<RateLimitCheckResult> {
    validateCheckInput(input);
    const { bucketKey, limit, windowMs, previousBucketKey } = input;
    const nowMs = this.now();
    const evaluatedAt = new Date(nowMs);

    const existing = this.buckets.get(bucketKey);
    let entry: MemoryBucketEntry;
    if (!existing || existing.windowExpiresAtMs <= nowMs) {
      entry = { count: 1, windowExpiresAtMs: nowMs + windowMs };
      this.buckets.set(bucketKey, entry);
    } else {
      entry = {
        count: Math.min(MAX_COUNTER_VALUE, existing.count + 1),
        windowExpiresAtMs: existing.windowExpiresAtMs,
      };
      this.buckets.set(bucketKey, entry);
    }

    let prevCount = 0;
    let prevExpiresAt: Date | null = null;
    if (previousBucketKey && previousBucketKey !== bucketKey) {
      const prevEntry = this.buckets.get(previousBucketKey);
      if (prevEntry && prevEntry.windowExpiresAtMs > nowMs) {
        prevCount = prevEntry.count;
        prevExpiresAt = new Date(prevEntry.windowExpiresAtMs);
      }
    }

    if (this.buckets.size > 10_000) {
      void this.cleanupExpired(this.cleanupBatchSize);
    }

    return buildRateLimitCheckResult({
      limit,
      currentCount: entry.count,
      currentExpiresAt: new Date(entry.windowExpiresAtMs),
      evaluatedAt,
      previousCount: prevCount,
      previousExpiresAt: prevExpiresAt,
    });
  }

  public async cleanupExpired(batchSize: number = this.cleanupBatchSize): Promise<number> {
    const boundedBatch = Math.min(MAX_CLEANUP_BATCH_SIZE, Math.max(1, Math.trunc(batchSize)));
    const nowMs = this.now();
    let deleted = 0;
    for (const [key, entry] of this.buckets.entries()) {
      if (entry.windowExpiresAtMs < nowMs) {
        this.buckets.delete(key);
        deleted += 1;
        if (deleted >= boundedBatch) break;
      }
    }
    return deleted;
  }

  public clear(): void {
    this.buckets.clear();
  }
}
