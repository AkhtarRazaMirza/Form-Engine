import crypto from "node:crypto";
import net from "node:net";

export type RateLimitTier =
  | "apiGeneral"
  | "authLogin"
  | "authLoginPair"
  | "authWriteStrict"
  | "publicSubmitGlobal"
  | "publicSubmitPerForm"
  | "publicRead"
  | "expensiveOps";

export const INSECURE_RATE_LIMIT_PLACEHOLDERS = new Set([
  "your-secret-key-here",
  "secret",
  "changeme",
  "development-secret",
  "1234567890",
  "test-secret",
  "your-secret-key-here-must-be-changed-in-production",
  "change-this-default-jwt-secret-key-in-production",
  "default-insecure-jwt-secret-placeholder-32chars",
  "rate-limit-secret",
  "default-rate-limit-secret",
  "change-this-rate-limit-key-secret",
  "change-this-rate-limit-key-secret-in-production",
  "your-rate-limit-key-secret-here-must-change",
  "0123456789abcdef0123456789abcdef",
  "01234567890123456789012345678901",
  "abcdefghijklmnopqrstuvwxyz123456",
]);

export const MIN_RATE_LIMIT_SECRET_LENGTH = 32;
export const MIN_DISTINCT_SECRET_CHARS = 10;
export const MIN_SHANNON_ENTROPY_BITS = 3.0;
export const KEY_VERSION_REGEX = /^v[1-9]\d{0,5}$/;

function computeShannonEntropyBitsPerChar(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function hasRepeatingSubstringPattern(value: string): boolean {
  const half = Math.floor(value.length / 2);
  for (let period = 1; period <= Math.min(16, half); period++) {
    if (value.length % period !== 0) continue;
    const chunk = value.slice(0, period);
    if (chunk.repeat(value.length / period) === value) {
      return true;
    }
  }
  return false;
}

/**
 * Validates a rate-limit HMAC secret without echoing or logging any portion of the raw secret.
 */
export function validateRateLimitSecret(
  secret: string,
  options: {
    envName: string;
    jwtSecret?: string;
    otherRateLimitSecret?: string;
  },
): void {
  const { envName, jwtSecret, otherRateLimitSecret } = options;
  const trimmed = secret.trim();

  if (trimmed.length !== secret.length || secret.length < MIN_RATE_LIMIT_SECRET_LENGTH) {
    throw new Error(
      `${envName} configuration error: must be at least ${MIN_RATE_LIMIT_SECRET_LENGTH} characters without leading/trailing whitespace`,
    );
  }

  if (INSECURE_RATE_LIMIT_PLACEHOLDERS.has(secret.toLowerCase())) {
    throw new Error(`${envName} configuration error: must not use a known placeholder value`);
  }

  if (jwtSecret && jwtSecret.length > 0 && secret === jwtSecret) {
    throw new Error(`${envName} configuration error: must be distinct from JWT_SECRET`);
  }

  if (otherRateLimitSecret && otherRateLimitSecret.length > 0 && secret === otherRateLimitSecret) {
    throw new Error(
      `${envName} configuration error: must be distinct from the active RATE_LIMIT_KEY_SECRET`,
    );
  }

  if (hasRepeatingSubstringPattern(secret)) {
    throw new Error(`${envName} configuration error: must not be a repeated-character or repeating-pattern value`);
  }

  const distinctChars = new Set(secret).size;
  if (distinctChars < MIN_DISTINCT_SECRET_CHARS) {
    throw new Error(`${envName} configuration error: insufficient character diversity`);
  }

  const entropy = computeShannonEntropyBitsPerChar(secret);
  if (entropy < MIN_SHANNON_ENTROPY_BITS) {
    throw new Error(`${envName} configuration error: insufficient random entropy`);
  }
}

export function generateEphemeralDevSecret(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function inferPreviousKeyVersion(currentVersion: string): string | undefined {
  const match = /^v([1-9]\d*)$/.exec(currentVersion);
  if (!match || !match[1]) return undefined;
  const num = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(num) || num <= 1) return undefined;
  return `v${num - 1}`;
}

export function canonicalizeIp(rawIp: string | undefined | null): string {
  if (!rawIp || typeof rawIp !== "string") {
    return "ip:unknown";
  }
  let normalized = rawIp.trim().toLowerCase();
  if (!normalized) {
    return "ip:unknown";
  }

  // Strip IPv6 zone index if present (e.g. fe80::1%eth0)
  const zoneIdx = normalized.indexOf("%");
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }

  // Collapse IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 -> 127.0.0.1)
  if (normalized.startsWith("::ffff:")) {
    const candidateV4 = normalized.slice("::ffff:".length);
    if (net.isIPv4(candidateV4)) {
      normalized = candidateV4;
    }
  }

  return `ip:${normalized}`;
}

export function canonicalizeEmail(email: string): string {
  return `email:${email.trim().toLowerCase()}`;
}

export function canonicalizeUserId(userId: string): string {
  return `user:${userId.trim().toLowerCase()}`;
}

export function canonicalizeFormId(formId: string): string {
  return `form:${formId.trim().toLowerCase()}`;
}

export interface RateLimitKeyRing {
  currentVersion: string;
  currentSecret: string;
  previousVersion?: string;
  previousSecret?: string;
}

export interface BuiltBucketKeys {
  bucketKey: string;
  previousBucketKey?: string;
}

function computeVersionedBucketKey(
  version: string,
  secret: string,
  tier: RateLimitTier,
  canonicalParts: readonly string[],
): string {
  const payload = `${tier}\0${canonicalParts.join("\0")}`;
  const digest = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return `${version}:${tier}:${digest}`;
}

export class RateLimitKeyBuilder {
  private readonly keyRing: RateLimitKeyRing;

  constructor(keyRing: RateLimitKeyRing) {
    this.keyRing = keyRing;
  }

  public build(tier: RateLimitTier, canonicalParts: readonly string[]): BuiltBucketKeys {
    const bucketKey = computeVersionedBucketKey(
      this.keyRing.currentVersion,
      this.keyRing.currentSecret,
      tier,
      canonicalParts,
    );

    if (this.keyRing.previousSecret && this.keyRing.previousVersion) {
      const previousBucketKey = computeVersionedBucketKey(
        this.keyRing.previousVersion,
        this.keyRing.previousSecret,
        tier,
        canonicalParts,
      );
      return { bucketKey, previousBucketKey };
    }

    return { bucketKey };
  }
}
