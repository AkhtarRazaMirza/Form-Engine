import { scrypt, randomBytes, timingSafeEqual, createHmac, type ScryptOptions } from "node:crypto";

/**
 * Promise-wrapped scrypt with explicit types to resolve Node.js overload resolution.
 */
function scryptAsync(
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

/**
 * Approved scrypt configurations for password hashing and verification.
 * Restricted to approved OWASP-equivalent configurations and known historical parameters
 * to prevent arbitrary parameter manipulation from stored database values.
 */
export const SUPPORTED_SCRYPT_CONFIGURATIONS = [
  { N: 16384, r: 8, p: 5 },  // Current standard (OWASP-4 equivalent minimum)
  { N: 16384, r: 8, p: 1 },  // Phase 1.0 baseline / interim parameters
  { N: 131072, r: 8, p: 1 }, // OWASP-1
  { N: 65536, r: 8, p: 2 },  // OWASP-2
  { N: 32768, r: 8, p: 3 },  // OWASP-3
  { N: 8192, r: 8, p: 10 },  // OWASP-5
] as const;

/**
 * Standard scrypt parameters for password hashing.
 * Configured according to the OWASP Password Storage Cheat Sheet recommendations:
 * N = 2^14 (16384), r = 8, p = 5
 *
 * Scrypt working memory:
 * Node.js / OpenSSL scrypt memory cost is approximately (128 * N * r) bytes:
 * 128 * 16384 * 8 = 16,777,216 bytes (16 MB).
 * Single execution time: ~130ms on modern server hardware.
 */
export const SCRYPT_PARAMS = {
  version: 1,
  N: 16384, // CPU/memory cost parameter (2^14)
  r: 8,     // Block size parameter
  p: 5,     // Parallelization / iteration parameter (OWASP equivalent minimum)
  keyLength: 64, // Output derived key length in bytes (512 bits)
  maxmem: 64 * 1024 * 1024, // 64MB max memory ceiling (provides 4x headroom over 16MB)
} as const;

/**
 * Strict bounds for stored hash validation to defend against denial-of-service
 * and attacker-controlled resource exhaustion.
 */
export const SCRYPT_CONSTRAINTS = {
  supportedVersion: 1,
  minN: 1024,                        // Minimum allowed N (2^10)
  maxN: 131072,                      // Maximum allowed N (2^17)
  minR: 1,
  maxR: 16,
  minP: 1,
  maxP: 10,
  maxMemoryBytes: 128 * 1024 * 1024, // 128MB hard ceiling for scrypt memory: 128 * N * r
  verificationMaxmem: 140 * 1024 * 1024, // 140MB maxmem option passed to crypto.scrypt (headroom for 128MB)
  saltHexLength: 32,                 // 16 bytes = 32 hex characters
  keyHexLength: 128,                 // 64 bytes = 128 hex characters
} as const;

export interface HashResult {
  hash: string;
  salt: string;
}

export interface VerificationResult {
  valid: boolean;
  needsUpgrade: boolean;
  algorithm: "scrypt" | "legacy" | "invalid";
}

export interface ParsedScryptHash {
  version: number;
  N: number;
  r: number;
  p: number;
  saltHex: string;
  derivedKeyHex: string;
}

/**
 * Constant-time comparison between two hex strings.
 * Returns false if lengths differ or if either string is empty.
 */
export function timingSafeCompare(aHex: string, bHex: string): boolean {
  try {
    const aBuf = Buffer.from(aHex, "hex");
    const bBuf = Buffer.from(bHex, "hex");
    if (aBuf.length === 0 || bBuf.length === 0 || aBuf.length !== bBuf.length) {
      return false;
    }
    return timingSafeEqual(aBuf, bBuf);
  } catch {
    return false;
  }
}

/**
 * Strictly validates legacy HMAC-SHA256 hash structure and hexadecimal encoding:
 * - Stored hash must be exactly 64 hexadecimal characters (SHA-256 output).
 * - Salt must be exactly 32 hexadecimal characters (16 bytes).
 */
export function isValidLegacyHashFormat(storedHash: string, legacySalt?: string | null): boolean {
  if (!legacySalt || typeof legacySalt !== "string" || typeof storedHash !== "string") {
    return false;
  }
  return /^[0-9a-fA-F]{64}$/.test(storedHash) && /^[0-9a-fA-F]{32}$/.test(legacySalt);
}

/**
 * Computes legacy HMAC-SHA256 password hash for backward compatibility.
 */
export function computeLegacyHash(salt: string, password: string): string {
  return createHmac("sha256", salt).update(password).digest("hex");
}

/**
 * Formats scrypt components into versioned modular crypt string format:
 * `$scrypt$v=1$N=16384,r=8,p=5$<saltHex>$<derivedKeyHex>`
 */
export function formatScryptHash(
  saltHex: string,
  derivedKeyHex: string,
  params: { version: number; N: number; r: number; p: number } = SCRYPT_PARAMS
): string {
  return `$scrypt$v=${params.version}$N=${params.N},r=${params.r},p=${params.p}$${saltHex}$${derivedKeyHex}`;
}

/**
 * Checks if an integer is a positive power of two.
 */
function isPowerOfTwo(n: number): boolean {
  return Number.isSafeInteger(n) && n > 1 && (n & (n - 1)) === 0;
}

/**
 * Strictly parses and validates a versioned scrypt hash string.
 * Enforces:
 * - Version must match supported version (v=1).
 * - N must be a power of two within [minN, maxN].
 * - r must be within [minR, maxR].
 * - p must be within [minP, maxP].
 * - Must match an approved configuration in SUPPORTED_SCRYPT_CONFIGURATIONS.
 * - Approximate working memory (128 * N * r bytes) must not exceed 128MB.
 * - Arithmetic is checked for safe integer ranges to prevent overflow.
 * - Salt must be valid hexadecimal matching exact length (32 chars / 16 bytes).
 * - Derived key must be valid hexadecimal matching exact length (128 chars / 64 bytes).
 *
 * Returns null if validation fails, preventing arbitrary resource exhaustion.
 */
export function parseScryptHash(storedHash: string): ParsedScryptHash | null {
  const match = storedHash.match(
    /^\$scrypt\$v=(\d+)\$N=(\d+),r=(\d+),p=(\d+)\$([0-9a-fA-F]+)\$([0-9a-fA-F]+)$/
  );
  if (!match) return null;

  const version = parseInt(match[1]!, 10);
  const N = parseInt(match[2]!, 10);
  const r = parseInt(match[3]!, 10);
  const p = parseInt(match[4]!, 10);
  const saltHex = match[5]!.toLowerCase();
  const derivedKeyHex = match[6]!.toLowerCase();

  // 1. Validate version
  if (version !== SCRYPT_CONSTRAINTS.supportedVersion) {
    return null;
  }

  // 2. Validate integers are safe and within bounds
  if (
    !Number.isSafeInteger(N) ||
    !Number.isSafeInteger(r) ||
    !Number.isSafeInteger(p) ||
    !isPowerOfTwo(N) ||
    N < SCRYPT_CONSTRAINTS.minN ||
    N > SCRYPT_CONSTRAINTS.maxN ||
    r < SCRYPT_CONSTRAINTS.minR ||
    r > SCRYPT_CONSTRAINTS.maxR ||
    p < SCRYPT_CONSTRAINTS.minP ||
    p > SCRYPT_CONSTRAINTS.maxP
  ) {
    return null;
  }

  // 3. Restrict accepted parameters to explicitly supported configurations
  const isSupportedConfig = SUPPORTED_SCRYPT_CONFIGURATIONS.some(
    (cfg) => cfg.N === N && cfg.r === r && cfg.p === p
  );
  if (!isSupportedConfig) {
    return null;
  }

  // 4. Validate memory consumption ceiling: 128 * N * r bytes (Node.js/OpenSSL scrypt working memory)
  const requiredMemoryBytes = 128 * N * r;
  if (requiredMemoryBytes > SCRYPT_CONSTRAINTS.maxMemoryBytes) {
    return null;
  }

  // 5. Validate salt length and hexadecimal encoding
  if (
    saltHex.length !== SCRYPT_CONSTRAINTS.saltHexLength ||
    !/^[0-9a-f]{32}$/.test(saltHex)
  ) {
    return null;
  }

  // 6. Validate derived key length and hexadecimal encoding
  if (
    derivedKeyHex.length !== SCRYPT_CONSTRAINTS.keyHexLength ||
    !/^[0-9a-f]{128}$/.test(derivedKeyHex)
  ) {
    return null;
  }

  return {
    version,
    N,
    r,
    p,
    saltHex,
    derivedKeyHex,
  };
}

/**
 * Hashes a plaintext password using crypto.scrypt with a secure random salt.
 * Returns the versioned hash string and the hex salt.
 */
export async function hashPassword(password: string): Promise<HashResult> {
  const salt = randomBytes(16).toString("hex");
  const derivedKey = await scryptAsync(
    Buffer.from(password, "utf8"),
    Buffer.from(salt, "hex"),
    SCRYPT_PARAMS.keyLength,
    {
      N: SCRYPT_PARAMS.N,
      r: SCRYPT_PARAMS.r,
      p: SCRYPT_PARAMS.p,
      maxmem: SCRYPT_PARAMS.maxmem,
    }
  );

  const derivedKeyHex = derivedKey.toString("hex");
  const hash = formatScryptHash(salt, derivedKeyHex, SCRYPT_PARAMS);

  return {
    hash,
    salt,
  };
}

/**
 * Verifies a password against a stored hash.
 * Handles both versioned scrypt hashes and legacy HMAC-SHA256 hashes.
 * If a legacy hash matches or an older scrypt parameter set matches, `needsUpgrade` will be true.
 */
export async function verifyPassword(
  password: string,
  storedHash: string,
  legacySalt?: string | null
): Promise<VerificationResult> {
  // Case 1: Versioned scrypt hash
  if (storedHash.startsWith("$scrypt$")) {
    const parsed = parseScryptHash(storedHash);
    if (!parsed) {
      // Malformed, invalid version, or unsupported parameters: reject without calling scrypt
      return { valid: false, needsUpgrade: false, algorithm: "invalid" };
    }

    const expectedKeyBuf = Buffer.from(parsed.derivedKeyHex, "hex");
    const keyLength = expectedKeyBuf.length;

    try {
      const derivedKey = await scryptAsync(
        Buffer.from(password, "utf8"),
        Buffer.from(parsed.saltHex, "hex"),
        keyLength,
        {
          N: parsed.N,
          r: parsed.r,
          p: parsed.p,
          maxmem: SCRYPT_CONSTRAINTS.verificationMaxmem,
        }
      );

      const valid =
        derivedKey.length === expectedKeyBuf.length &&
        timingSafeEqual(derivedKey, expectedKeyBuf);

      const needsUpgrade =
        valid &&
        (parsed.version !== SCRYPT_PARAMS.version ||
          parsed.N !== SCRYPT_PARAMS.N ||
          parsed.r !== SCRYPT_PARAMS.r ||
          parsed.p !== SCRYPT_PARAMS.p);

      return { valid, needsUpgrade, algorithm: "scrypt" };
    } catch {
      return { valid: false, needsUpgrade: false, algorithm: "scrypt" };
    }
  }

  // Case 2: Legacy HMAC-SHA256 hash
  if (!isValidLegacyHashFormat(storedHash, legacySalt)) {
    return { valid: false, needsUpgrade: false, algorithm: "invalid" };
  }

  const legacyHash = computeLegacyHash(legacySalt!, password);
  const valid = timingSafeCompare(legacyHash, storedHash);

  return {
    valid,
    needsUpgrade: valid, // Valid legacy hashes must be upgraded
    algorithm: "legacy",
  };
}

/**
 * Constant-time dummy verification for non-existent users or legacy failure paths
 * to mitigate username/email enumeration and timing attacks.
 */
export async function dummyVerifyPassword(password: string): Promise<void> {
  const dummySalt = Buffer.alloc(16, 0x5a);
  try {
    await scryptAsync(
      Buffer.from(password, "utf8"),
      dummySalt,
      SCRYPT_PARAMS.keyLength,
      {
        N: SCRYPT_PARAMS.N,
        r: SCRYPT_PARAMS.r,
        p: SCRYPT_PARAMS.p,
        maxmem: SCRYPT_PARAMS.maxmem,
      }
    );
  } catch {
    // Intentionally suppressed
  }
}
