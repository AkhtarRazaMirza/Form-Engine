import test from "node:test";
import assert from "node:assert";
import * as JWT from "jsonwebtoken";
import { db } from "@repo/database";
import { logger, runWithRuntimeNodeEnv } from "@repo/logger";
import UserService, {
  hashPassword,
  verifyPassword,
  dummyVerifyPassword,
  computeLegacyHash,
  parseScryptHash,
  timingSafeCompare,
} from "./index";
import {
  SCRYPT_PARAMS,
  formatScryptHash,
  isValidLegacyHashFormat,
  SUPPORTED_SCRYPT_CONFIGURATIONS,
} from "./password";
import { env, envSchema } from "../env";

// ---------------------------------------------------------------------------
// 1. Password Hashing: Format, Verification, and OWASP Parameters
// ---------------------------------------------------------------------------

test("Password Hashing: New password hash creation format (OWASP N=16384, r=8, p=5)", async () => {
  const plainPassword = "MySecurePassword123!";
  const result = await hashPassword(plainPassword);

  assert.ok(result.hash, "Hash should be generated");
  assert.ok(result.salt, "Salt should be generated");
  assert.strictEqual(result.salt.length, 32, "Salt should be 16 bytes (32 hex characters)");
  assert.ok(
    result.hash.startsWith("$scrypt$v=1$N=16384,r=8,p=5$"),
    `Hash should start with scrypt v1 header and OWASP p=5, got: ${result.hash.slice(0, 30)}`
  );

  const parsed = parseScryptHash(result.hash);
  assert.ok(parsed, "Hash should be parseable");
  assert.strictEqual(parsed.version, 1);
  assert.strictEqual(parsed.N, 16384);
  assert.strictEqual(parsed.r, 8);
  assert.strictEqual(parsed.p, 5);
  assert.strictEqual(parsed.saltHex, result.salt);
  assert.strictEqual(parsed.derivedKeyHex.length, 128, "Key should be 64 bytes (128 hex chars)");
});

test("Password Hashing: Salt uniqueness across consecutive hashes", async () => {
  const plainPassword = "IdenticalPasswordForSaltTest123!";
  const hash1 = await hashPassword(plainPassword);
  const hash2 = await hashPassword(plainPassword);

  assert.notStrictEqual(hash1.salt, hash2.salt, "Each hash must receive a distinct random salt");
  assert.notStrictEqual(hash1.hash, hash2.hash, "Distinct salts must produce different hash outputs");
});

test("Password Hashing: Correct password verification with current scrypt (p=5)", async () => {
  const password = "CorrectHorseBatteryStaple!";
  const { hash, salt } = await hashPassword(password);

  const verification = await verifyPassword(password, hash, salt);
  assert.strictEqual(verification.valid, true, "Valid password should verify as true");
  assert.strictEqual(verification.needsUpgrade, false, "Current scrypt hash should not need upgrade");
  assert.strictEqual(verification.algorithm, "scrypt");
});

test("Password Hashing: Incorrect password rejection with scrypt", async () => {
  const password = "CorrectHorseBatteryStaple!";
  const wrongPassword = "WrongHorseBatteryStaple!";
  const { hash, salt } = await hashPassword(password);

  const verification = await verifyPassword(wrongPassword, hash, salt);
  assert.strictEqual(verification.valid, false, "Wrong password should verify as false");
  assert.strictEqual(verification.needsUpgrade, false);
  assert.strictEqual(verification.algorithm, "scrypt");
});

test("Password Hashing: Backward compatibility with older scrypt parameters (p=1)", async () => {
  const password = "OlderScryptPassword2024!";
  const oldSalt = "0123456789abcdef0123456789abcdef";
  const { scryptSync } = await import("node:crypto");
  const derivedKey = scryptSync(password, Buffer.from(oldSalt, "hex"), 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  const oldHash = formatScryptHash(oldSalt, derivedKey.toString("hex"), {
    version: 1,
    N: 16384,
    r: 8,
    p: 1,
  });

  const verification = await verifyPassword(password, oldHash, oldSalt);
  assert.strictEqual(verification.valid, true, "Older scrypt hash must remain verifiable");
  assert.strictEqual(
    verification.needsUpgrade,
    true,
    "Older scrypt hash (p=1) must flag needsUpgrade=true to migrate to current OWASP parameters (p=5)"
  );
  assert.strictEqual(verification.algorithm, "scrypt");
});

test("Password Hashing: Legacy HMAC-SHA256 verification and upgrade flag", async () => {
  const password = "LegacyUserPassword2024!";
  const legacySalt = "a1b2c3d4e5f6789012345678abcdef01";
  const legacyHash = computeLegacyHash(legacySalt, password);

  // Correct legacy password
  const verification = await verifyPassword(password, legacyHash, legacySalt);
  assert.strictEqual(verification.valid, true, "Legacy password should verify as valid");
  assert.strictEqual(verification.needsUpgrade, true, "Legacy hash should signal needsUpgrade=true");
  assert.strictEqual(verification.algorithm, "legacy");

  // Incorrect legacy password
  const failedVerification = await verifyPassword("WrongPassword!", legacyHash, legacySalt);
  assert.strictEqual(failedVerification.valid, false, "Incorrect password against legacy hash should fail");
  assert.strictEqual(failedVerification.needsUpgrade, false);
  assert.strictEqual(failedVerification.algorithm, "legacy");
});

test("Password Hashing: Legacy hash and salt format validation", () => {
  const validHash = "a".repeat(64);
  const validSalt = "b".repeat(32);

  assert.strictEqual(isValidLegacyHashFormat(validHash, validSalt), true);
  // Hash too short
  assert.strictEqual(isValidLegacyHashFormat("a".repeat(63), validSalt), false);
  // Hash with non-hex characters
  assert.strictEqual(isValidLegacyHashFormat("z".repeat(64), validSalt), false);
  // Salt too short
  assert.strictEqual(isValidLegacyHashFormat(validHash, "b".repeat(31)), false);
  // Null / undefined checks
  assert.strictEqual(isValidLegacyHashFormat(validHash, null), false);
  assert.strictEqual(isValidLegacyHashFormat(validHash, undefined), false);
});

test("Password Hashing: Timing-safe comparison", () => {
  const hex1 = "abcdef0123456789";
  const hex2 = "abcdef0123456789";
  const hex3 = "abcdef0123456780";
  const hexShort = "abcdef";

  assert.strictEqual(timingSafeCompare(hex1, hex2), true);
  assert.strictEqual(timingSafeCompare(hex1, hex3), false);
  assert.strictEqual(timingSafeCompare(hex1, hexShort), false);
  assert.strictEqual(timingSafeCompare("", ""), false);
});

test("Password Hashing: Dummy password verification executes without error", async () => {
  await dummyVerifyPassword("anyRandomPasswordThatDoesNotMatter");
  assert.ok(true, "Dummy verification completed");
});

// ---------------------------------------------------------------------------
// 2. Strict Stored-Hash Validation (parseScryptHash & verifyPassword)
// ---------------------------------------------------------------------------

test("Strict Stored-Hash Validation: Rejection of invalid versions and structures", () => {
  const validSalt = "a".repeat(32);
  const validKey = "b".repeat(128);

  // Unsupported version (v=2)
  assert.strictEqual(parseScryptHash(`$scrypt$v=2$N=16384,r=8,p=5$${validSalt}$${validKey}`), null);
  // Missing version prefix
  assert.strictEqual(parseScryptHash(`$argon2id$v=1$N=16384,r=8,p=5$${validSalt}$${validKey}`), null);
  // Plain random string
  assert.strictEqual(parseScryptHash("not-a-valid-scrypt-hash"), null);
});

test("Strict Stored-Hash Validation: Rejection of non-power-of-two N and out-of-bound N", () => {
  const validSalt = "a".repeat(32);
  const validKey = "b".repeat(128);

  // Non power of two (N=15000)
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=15000,r=8,p=5$${validSalt}$${validKey}`), null);
  // N below minN (1024)
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=512,r=8,p=5$${validSalt}$${validKey}`), null);
  // N above maxN (131072)
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=262144,r=8,p=5$${validSalt}$${validKey}`), null);
});

test("Strict Stored-Hash Validation: Rejection of unapproved parameter combinations", () => {
  const validSalt = "a".repeat(32);
  const validKey = "b".repeat(128);

  // Valid power of two but unapproved combination (N=4096, r=8, p=1 not in supported list)
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=4096,r=8,p=1$${validSalt}$${validKey}`), null);
  // Unapproved p=99
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=16384,r=8,p=99$${validSalt}$${validKey}`), null);
});

test("Strict Stored-Hash Validation: Acceptance of all approved OWASP configurations", () => {
  const validSalt = "a".repeat(32);
  const validKey = "b".repeat(128);

  for (const cfg of SUPPORTED_SCRYPT_CONFIGURATIONS) {
    const hash = `$scrypt$v=1$N=${cfg.N},r=${cfg.r},p=${cfg.p}$${validSalt}$${validKey}`;
    const parsed = parseScryptHash(hash);
    assert.ok(parsed, `Supported config N=${cfg.N}, r=${cfg.r}, p=${cfg.p} must parse successfully`);
    assert.strictEqual(parsed.N, cfg.N);
    assert.strictEqual(parsed.r, cfg.r);
    assert.strictEqual(parsed.p, cfg.p);
  }
});

test("Strict Stored-Hash Validation: Rejection of excessive memory cost (128 * N * r > 128 MB)", () => {
  const validSalt = "a".repeat(32);
  const validKey = "b".repeat(128);

  // N=131072, r=16: working memory = 128 * 131072 * 16 = 268,435,456 bytes (256 MB > 128MB ceiling)
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=131072,r=16,p=1$${validSalt}$${validKey}`), null);
});

test("Strict Stored-Hash Validation: Rejection of invalid salt and key encoding or lengths", () => {
  const validSalt = "a".repeat(32);
  const validKey = "b".repeat(128);

  // Salt too short (30 chars)
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=16384,r=8,p=5$${"a".repeat(30)}$${validKey}`), null);
  // Salt with non-hex characters
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=16384,r=8,p=5$${"z".repeat(32)}$${validKey}`), null);
  // Key too short (120 chars)
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=16384,r=8,p=5$${validSalt}$${"b".repeat(120)}`), null);
  // Key with non-hex characters
  assert.strictEqual(parseScryptHash(`$scrypt$v=1$N=16384,r=8,p=5$${validSalt}$${"g".repeat(128)}`), null);
});

test("Strict Stored-Hash Validation: verifyPassword rejects malformed hash without invoking scrypt", async () => {
  const malformedHash = "$scrypt$v=1$N=262144,r=8,p=5$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa$bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const result = await verifyPassword("anyPassword", malformedHash);
  assert.strictEqual(result.valid, false);
  assert.strictEqual(result.needsUpgrade, false);
  assert.strictEqual(result.algorithm, "invalid");
});

// ---------------------------------------------------------------------------
// 3. Real UserService JWT verification tests
// ---------------------------------------------------------------------------

test("JWT Security: Real UserService verifies newly issued 7-day token", async () => {
  const userService = new UserService();
  const userId = "123e4567-e89b-12d3-a456-426614174000";

  const token = JWT.sign({ id: userId }, env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: "7d",
  });

  const result = await userService.verifyAndDecodeUserToken(token);
  assert.strictEqual(result.id, userId, "Real UserService must decode valid token");
});

test("JWT Security: Real UserService rejects expired token", async () => {
  const userService = new UserService();
  const token = JWT.sign({ id: "user-123" }, env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: "-1s", // Expired
  });

  await assert.rejects(
    async () => {
      await userService.verifyAndDecodeUserToken(token);
    },
    (err: Error) => err.message === "Invalid or expired token",
    "Expired token must be rejected by UserService"
  );
});

test("JWT Security: Real UserService accepts legacy token within maxAge", async () => {
  const userService = new UserService();
  const userId = "legacy-user-active";

  const twoDaysAgo = Math.floor(Date.now() / 1000) - 2 * 24 * 3600;
  const token = JWT.sign({ id: userId, iat: twoDaysAgo }, env.JWT_SECRET, {
    algorithm: "HS256",
  });

  const result = await userService.verifyAndDecodeUserToken(token);
  assert.strictEqual(result.id, userId, "Legacy token within allowed age must verify");
});

test("JWT Security: Real UserService rejects legacy token exceeding maxAge", async () => {
  const userService = new UserService();
  const userId = "legacy-user-expired";

  const eightDaysAgo = Math.floor(Date.now() / 1000) - 8 * 24 * 3600;
  const token = JWT.sign({ id: userId, iat: eightDaysAgo }, env.JWT_SECRET, {
    algorithm: "HS256",
  });

  await assert.rejects(
    async () => {
      await userService.verifyAndDecodeUserToken(token);
    },
    (err: Error) => err.message === "Invalid or expired token",
    "Legacy token exceeding 7 days must be rejected (maxAge exceeded)"
  );
});

test("JWT Security: Real UserService rejects token issued in the future", async () => {
  const userService = new UserService();
  const userId = "future-user-invalid";

  const oneHourInFuture = Math.floor(Date.now() / 1000) + 3600;
  const token = JWT.sign({ id: userId, iat: oneHourInFuture }, env.JWT_SECRET, {
    algorithm: "HS256",
  });

  await assert.rejects(
    async () => {
      await userService.verifyAndDecodeUserToken(token);
    },
    (err: Error) => err.message === "Invalid or expired token",
    "Token with future iat timestamp must be rejected"
  );
});

test("JWT Security: Real UserService rejects legacy token without iat", async () => {
  const userService = new UserService();
  const userId = "legacy-user-no-iat";

  const token = JWT.sign({ id: userId }, env.JWT_SECRET, {
    algorithm: "HS256",
    noTimestamp: true,
  });

  await assert.rejects(
    async () => {
      await userService.verifyAndDecodeUserToken(token);
    },
    (err: Error) => err.message === "Invalid or expired token",
    "Token without iat must be rejected when maxAge is enforced"
  );
});

test("JWT Security: Real UserService rejects invalid signature", async () => {
  const userService = new UserService();
  const token = JWT.sign({ id: "user-123" }, "wrong-secret-key-1234567890123456", {
    algorithm: "HS256",
    expiresIn: "7d",
  });

  await assert.rejects(
    async () => {
      await userService.verifyAndDecodeUserToken(token);
    },
    (err: Error) => err.message === "Invalid or expired token"
  );
});

test("JWT Security: Real UserService rejects none algorithm", async () => {
  const userService = new UserService();
  const noneToken = JWT.sign({ id: "user-123" }, "", { algorithm: "none" });

  await assert.rejects(
    async () => {
      await userService.verifyAndDecodeUserToken(noneToken);
    },
    (err: Error) => err.message === "Invalid or expired token"
  );
});

test("JWT Security: Real UserService rejects malformed payload structure", async () => {
  const userService = new UserService();

  const tokenNoId = JWT.sign({ username: "john_doe" }, env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: "7d",
  });

  await assert.rejects(
    async () => {
      await userService.verifyAndDecodeUserToken(tokenNoId);
    },
    (err: Error) => err.message === "Invalid or expired token"
  );

  const tokenNumberId = JWT.sign({ id: 12345 }, env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: "7d",
  });

  await assert.rejects(
    async () => {
      await userService.verifyAndDecodeUserToken(tokenNumberId);
    },
    (err: Error) => err.message === "Invalid or expired token"
  );
});

// ---------------------------------------------------------------------------
// 4. Real UserService Sign-in, Timing Mitigation & Concurrency Tests
// ---------------------------------------------------------------------------

test("Real UserService: Sign-in with non-existent user throws generic error without enumeration", async () => {
  const originalSelect = db.select;
  try {
    db.select = (() => ({
      from: () => ({
        where: async () => [],
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "nonexistent@example.com",
          password: "SecretPassword123!",
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Non-existent user must throw generic error 'Invalid email address or password'"
    );
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Sign-in with incorrect password against scrypt hash throws identical generic error", async () => {
  const originalSelect = db.select;
  try {
    const { hash, salt } = await hashPassword("RealPassword123!");
    db.select = (() => ({
      from: () => ({
        where: async () => [
          {
            id: "user-uuid-1",
            email: "real@example.com",
            fullName: "Real User",
            password: hash,
            salt: salt,
          },
        ],
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "real@example.com",
          password: "WrongPassword456!",
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Wrong password must throw exact same generic error 'Invalid email address or password'"
    );
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Sign-in with incorrect password against legacy HMAC executes dummy verify and throws generic error", async () => {
  const originalSelect = db.select;
  try {
    const legacySalt = "a".repeat(32);
    const legacyHash = computeLegacyHash(legacySalt, "CorrectLegacyPassword123!");
    db.select = (() => ({
      from: () => ({
        where: async () => [
          {
            id: "legacy-user-1",
            email: "legacy@example.com",
            fullName: "Legacy User",
            password: legacyHash,
            salt: legacySalt,
          },
        ],
      }),
    })) as any;

    const userService = new UserService();
    const start = performance.now();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "legacy@example.com",
          password: "WrongPassword999!",
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Wrong password against legacy user must throw identical generic error"
    );
    const duration = performance.now() - start;
    assert.ok(
      duration >= 50,
      `Expected failure to take >= 50ms due to dummy scrypt verification, took ${duration.toFixed(2)}ms`
    );
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Sign-in with malformed legacy hash executes dummy verify and throws generic error", async () => {
  const originalSelect = db.select;
  try {
    db.select = (() => ({
      from: () => ({
        where: async () => [
          {
            id: "malformed-user-1",
            email: "malformed@example.com",
            fullName: "Malformed User",
            password: "not-a-valid-64-character-hex-hash",
            salt: "not-32-chars",
          },
        ],
      }),
    })) as any;

    const userService = new UserService();
    const start = performance.now();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "malformed@example.com",
          password: "AnyPassword123!",
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Malformed legacy hash must fail safely with generic error"
    );
    const duration = performance.now() - start;
    assert.ok(
      duration >= 50,
      `Expected malformed legacy failure to take >= 50ms due to dummy scrypt, took ${duration.toFixed(2)}ms`
    );
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Sign-in with missing credentials throws generic error", async () => {
  const originalSelect = db.select;
  try {
    db.select = (() => ({
      from: () => ({
        where: async () => [
          {
            id: "user-uuid-oauth",
            email: "oauth@example.com",
            fullName: "OAuth User",
            password: null,
            salt: null,
          },
        ],
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "oauth@example.com",
          password: "AnyPassword123!",
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Account without password must throw exact same generic error without revealing account existence"
    );
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Successful legacy login transparently upgrades hash in DB", async () => {
  const originalSelect = db.select;
  const originalUpdate = db.update;

  try {
    const plainPassword = "LegacyPasswordToUpgrade123!";
    const legacySalt = "1234567890abcdef1234567890abcdef";
    const legacyHash = computeLegacyHash(legacySalt, plainPassword);

    let updatedSetPayload: any = null;
    let updateExecuted = false;

    db.select = (() => ({
      from: () => ({
        where: async () => [
          {
            id: "legacy-user-uuid",
            email: "legacy@example.com",
            fullName: "Legacy User",
            password: legacyHash,
            salt: legacySalt,
          },
        ],
      }),
    })) as any;

    db.update = (() => ({
      set: (payload: any) => {
        updatedSetPayload = payload;
        return {
          where: () => ({
            returning: async () => {
              updateExecuted = true;
              return [{ id: "legacy-user-uuid" }];
            },
          }),
        };
      },
    })) as any;

    const userService = new UserService();
    const result = await userService.signInUserWithEmailAndPassword({
      email: "legacy@example.com",
      password: plainPassword,
    });

    assert.ok(result.token, "Must return session token on successful login");
    assert.strictEqual(result.id, "legacy-user-uuid");
    assert.strictEqual(updateExecuted, true, "Transparent upgrade query must be executed");
    assert.ok(updatedSetPayload.password.startsWith("$scrypt$v=1$N=16384,r=8,p=5$"), "Updated password must be scrypt hash with p=5");
    assert.strictEqual(updatedSetPayload.salt.length, 32, "Updated salt must be new 16-byte random salt");
  } finally {
    db.select = originalSelect;
    db.update = originalUpdate;
  }
});

test("Real UserService: Concurrent login with same password re-verifies fresh record and succeeds", async () => {
  const originalSelect = db.select;
  const originalUpdate = db.update;

  try {
    const plainPassword = "ConcurrentPassword123!";
    const legacySalt = "abcdef1234567890abcdef1234567890";
    const legacyHash = computeLegacyHash(legacySalt, plainPassword);
    const { hash: alreadyUpgradedHash, salt: alreadyUpgradedSalt } = await hashPassword(plainPassword);

    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            return [
              {
                id: "concurrent-user-uuid",
                email: "concurrent@example.com",
                fullName: "Concurrent User",
                password: legacyHash,
                salt: legacySalt,
              },
            ];
          }
          return [
            {
              id: "concurrent-user-uuid",
              email: "concurrent@example.com",
              fullName: "Concurrent User",
              password: alreadyUpgradedHash,
              salt: alreadyUpgradedSalt,
            },
          ];
        },
      }),
    })) as any;

    db.update = (() => ({
      set: () => ({
        where: () => ({
          returning: async () => [], // 0 rows updated
        }),
      }),
    })) as any;

    const userService = new UserService();
    const result = await userService.signInUserWithEmailAndPassword({
      email: "concurrent@example.com",
      password: plainPassword,
    });

    assert.ok(result.token, "Login must succeed when concurrent worker already upgraded same password");
    assert.strictEqual(result.id, "concurrent-user-uuid");
    assert.strictEqual(selectCount, 2, "Must have re-fetched fresh user record to verify");
  } finally {
    db.select = originalSelect;
    db.update = originalUpdate;
  }
});

test("Real UserService: Concurrent password reset during legacy login blocks token issuance", async () => {
  const originalSelect = db.select;
  const originalUpdate = db.update;

  try {
    const oldPassword = "OldPasswordBeforeReset123!";
    const newPassword = "NewPasswordAfterReset456!";
    const legacySalt = "11223344556677881122334455667788";
    const legacyHash = computeLegacyHash(legacySalt, oldPassword);
    const { hash: newPasswordHash, salt: newPasswordSalt } = await hashPassword(newPassword);

    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            return [
              {
                id: "reset-race-user-uuid",
                email: "victim@example.com",
                fullName: "Victim User",
                password: legacyHash,
                salt: legacySalt,
              },
            ];
          }
          return [
            {
              id: "reset-race-user-uuid",
              email: "victim@example.com",
              fullName: "Victim User",
              password: newPasswordHash,
              salt: newPasswordSalt,
            },
          ];
        },
      }),
    })) as any;

    db.update = (() => ({
      set: () => ({
        where: () => ({
          returning: async () => [],
        }),
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "victim@example.com",
          password: oldPassword,
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Sign-in with old password must be rejected when concurrent password change modified credentials"
    );

    assert.strictEqual(selectCount, 2, "Must have re-fetched fresh user record before throwing");
  } finally {
    db.select = originalSelect;
    db.update = originalUpdate;
  }
});

test("Real UserService: Case A - Database update error during legacy upgrade fails closed", async () => {
  const originalSelect = db.select;
  const originalUpdate = db.update;

  try {
    const plainPassword = "UpgradeErrorPassword123!";
    const legacySalt = "1234567890abcdef1234567890abcdef";
    const legacyHash = computeLegacyHash(legacySalt, plainPassword);

    db.select = (() => ({
      from: () => ({
        where: async () => [
          {
            id: "error-user-uuid",
            email: "error@example.com",
            fullName: "Error User",
            password: legacyHash,
            salt: legacySalt,
          },
        ],
      }),
    })) as any;

    // Simulate database error during update
    db.update = (() => ({
      set: () => ({
        where: () => ({
          returning: async () => {
            throw new Error("Connection terminated unexpectedly");
          },
        }),
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "error@example.com",
          password: plainPassword,
        });
      },
      (err: Error) => err.message === "Authentication failed due to database error. Please try again.",
      "Database upgrade failure must fail closed without issuing a JWT token"
    );
  } finally {
    db.select = originalSelect;
    db.update = originalUpdate;
  }
});

test("Real UserService: Case A - Fresh credential lookup returning null fails closed", async () => {
  const originalSelect = db.select;
  const originalUpdate = db.update;

  try {
    const plainPassword = "DeletedUserPassword123!";
    const legacySalt = "1234567890abcdef1234567890abcdef";
    const legacyHash = computeLegacyHash(legacySalt, plainPassword);

    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            return [
              {
                id: "deleted-user-uuid",
                email: "deleted@example.com",
                fullName: "Deleted User",
                password: legacyHash,
                salt: legacySalt,
              },
            ];
          }
          // User was deleted concurrently
          return [];
        },
      }),
    })) as any;

    db.update = (() => ({
      set: () => ({
        where: () => ({
          returning: async () => [],
        }),
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "deleted@example.com",
          password: plainPassword,
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Missing fresh record must fail closed"
    );
  } finally {
    db.select = originalSelect;
    db.update = originalUpdate;
  }
});

test("Real UserService: Case B - Concurrent password reset during current scrypt login blocks token issuance", async () => {
  const originalSelect = db.select;

  try {
    const oldPassword = "OldScryptPassword123!";
    const newPassword = "NewScryptPassword456!";
    const { hash: oldHash, salt: oldSalt } = await hashPassword(oldPassword);
    const { hash: newHash, salt: newSalt } = await hashPassword(newPassword);

    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            // First read: user has old scrypt hash
            return [
              {
                id: "case-b-user-uuid",
                email: "caseb@example.com",
                fullName: "Case B User",
                password: oldHash,
                salt: oldSalt,
              },
            ];
          }
          // Second check (credential confirmation right before token issue):
          // In DB, password was changed concurrently to newHash, so WHERE password = oldHash matches 0 rows!
          return [];
        },
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "caseb@example.com",
          password: oldPassword,
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Concurrent password change during current scrypt login must detect mismatch and reject login"
    );

    assert.strictEqual(selectCount, 2, "Must have performed post-verification credential confirmation query");
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Case B - Database error during credential confirmation fails closed", async () => {
  const originalSelect = db.select;

  try {
    const plainPassword = "ScryptPass123!";
    const { hash, salt } = await hashPassword(plainPassword);

    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            return [
              {
                id: "case-b-db-error-uuid",
                email: "caseb-error@example.com",
                fullName: "Case B Error User",
                password: hash,
                salt: salt,
              },
            ];
          }
          throw new Error("DB connection reset by peer");
        },
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "caseb-error@example.com",
          password: plainPassword,
        });
      },
      (err: Error) => err.message === "Authentication failed due to database error. Please try again.",
      "Database error during post-verification credential check must fail closed"
    );
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Case B - Current scrypt login succeeds when credentials match throughout", async () => {
  const originalSelect = db.select;

  try {
    const plainPassword = "ValidScryptPass123!";
    const { hash, salt } = await hashPassword(plainPassword);

    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            return [
              {
                id: "case-b-success-uuid",
                email: "caseb-success@example.com",
                fullName: "Case B Success User",
                password: hash,
                salt: salt,
              },
            ];
          }
          // Confirmation query matches
          return [{ id: "case-b-success-uuid" }];
        },
      }),
    })) as any;

    const userService = new UserService();
    const result = await userService.signInUserWithEmailAndPassword({
      email: "caseb-success@example.com",
      password: plainPassword,
    });

    assert.ok(result.token, "Must issue token when credentials match throughout");
    assert.strictEqual(result.id, "case-b-success-uuid");
    assert.strictEqual(selectCount, 2, "Both initial fetch and confirmation query must be executed");
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Old password never receives a token when credential change has already taken effect", async () => {
  const originalSelect = db.select;

  try {
    const oldPassword = "OutdatedPassword123!";
    const newPassword = "BrandNewPassword456!";
    // Database already stores the new password hash
    const { hash: newHash, salt: newSalt } = await hashPassword(newPassword);

    db.select = (() => ({
      from: () => ({
        where: async () => [
          {
            id: "revoked-creds-user",
            email: "revoked@example.com",
            fullName: "Revoked User",
            password: newHash,
            salt: newSalt,
          },
        ],
      }),
    })) as any;

    const userService = new UserService();
    let tokenIssued = false;
    await assert.rejects(
      async () => {
        const res = await userService.signInUserWithEmailAndPassword({
          email: "revoked@example.com",
          password: oldPassword,
        });
        if (res?.token) tokenIssued = true;
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Sign-in with old password after a credential change must fail with generic error"
    );

    assert.strictEqual(tokenIssued, false, "Token must NEVER be issued for an outdated password");
  } finally {
    db.select = originalSelect;
  }
});

test("Real UserService: Case A - Conditional legacy upgrade detects concurrent salt modification and safely re-verifies", async () => {
  const originalSelect = db.select;
  const originalUpdate = db.update;

  try {
    const plainPassword = "LegacySaltRacePassword123!";
    const oldSalt = "1111111111abcdef1111111111abcdef";
    const legacyHash = computeLegacyHash(oldSalt, plainPassword);

    const changedSalt = "2222222222abcdef2222222222abcdef";
    const newLegacyHash = computeLegacyHash(changedSalt, "NewDifferentPassword456!");

    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            // Initial read sees old credentials
            return [
              {
                id: "legacy-salt-race-uuid",
                email: "salt-race@example.com",
                fullName: "Salt Race User",
                password: legacyHash,
                salt: oldSalt,
              },
            ];
          }
          // Re-fetch sees modified salt and password
          return [
            {
              id: "legacy-salt-race-uuid",
              email: "salt-race@example.com",
              fullName: "Salt Race User",
              password: newLegacyHash,
              salt: changedSalt,
            },
          ];
        },
      }),
    })) as any;

    // The conditional update matches on id, password AND salt.
    // Since salt was changed concurrently in the DB, update matches 0 rows!
    db.update = (() => ({
      set: () => ({
        where: () => ({
          returning: async () => [], // 0 rows updated
        }),
      }),
    })) as any;

    const userService = new UserService();
    await assert.rejects(
      async () => {
        await userService.signInUserWithEmailAndPassword({
          email: "salt-race@example.com",
          password: plainPassword,
        });
      },
      (err: Error) => err.message === "Invalid email address or password",
      "When salt changes concurrently, update returns 0 rows and re-verification against changed salt fails"
    );

    assert.strictEqual(selectCount, 2, "Must re-fetch fresh user after conditional update fails");
  } finally {
    db.select = originalSelect;
    db.update = originalUpdate;
  }
});

test("Real UserService: Case B - Concurrent salt modification causes credential confirmation to fail closed", async () => {
  const originalSelect = db.select;

  try {
    const plainPassword = "CaseBSaltRacePassword123!";
    const { hash, salt } = await hashPassword(plainPassword);

    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            // Initial lookup returns existing scrypt user
            return [
              {
                id: "case-b-salt-race-uuid",
                email: "caseb-saltrace@example.com",
                fullName: "Case B Salt Race User",
                password: hash,
                salt: salt,
              },
            ];
          }
          // Confirmation query fails to find matching record because salt was rotated concurrently
          return [];
        },
      }),
    })) as any;

    const userService = new UserService();
    let tokenIssued = false;
    await assert.rejects(
      async () => {
        const res = await userService.signInUserWithEmailAndPassword({
          email: "caseb-saltrace@example.com",
          password: plainPassword,
        });
        if (res?.token) tokenIssued = true;
      },
      (err: Error) => err.message === "Invalid email address or password",
      "Confirmation check must fail closed if salt was modified concurrently"
    );

    assert.strictEqual(tokenIssued, false, "Token must NEVER be issued if salt was modified concurrently");
    assert.strictEqual(selectCount, 2, "Both initial lookup and confirmation query must be executed");
  } finally {
    db.select = originalSelect;
  }
});

// ---------------------------------------------------------------------------
// 5. Environment Schema Validation Tests
// ---------------------------------------------------------------------------

test("Environment Validation: COOKIE_SAME_SITE accepted values and default", () => {
  const laxResult = envSchema.safeParse({ JWT_SECRET: "test-secret-at-least-32-chars-ok", COOKIE_SAME_SITE: "lax" });
  assert.strictEqual(laxResult.success, true);
  if (laxResult.success) assert.strictEqual(laxResult.data.COOKIE_SAME_SITE, "lax");

  const strictResult = envSchema.safeParse({ JWT_SECRET: "test-secret-at-least-32-chars-ok", COOKIE_SAME_SITE: "strict" });
  assert.strictEqual(strictResult.success, true);
  if (strictResult.success) assert.strictEqual(strictResult.data.COOKIE_SAME_SITE, "strict");

  const noneResult = envSchema.safeParse({ JWT_SECRET: "test-secret-at-least-32-chars-ok", COOKIE_SAME_SITE: "none" });
  assert.strictEqual(noneResult.success, true);
  if (noneResult.success) assert.strictEqual(noneResult.data.COOKIE_SAME_SITE, "none");

  const defaultResult = envSchema.safeParse({ JWT_SECRET: "test-secret-at-least-32-chars-ok" });
  assert.strictEqual(defaultResult.success, true);
  if (defaultResult.success) assert.strictEqual(defaultResult.data.COOKIE_SAME_SITE, "lax");
});

test("Environment Validation: COOKIE_SAME_SITE rejects invalid values", () => {
  const invalidResult1 = envSchema.safeParse({ JWT_SECRET: "test-secret-at-least-32-chars-ok", COOKIE_SAME_SITE: "invalid" });
  assert.strictEqual(invalidResult1.success, false);

  const invalidResult2 = envSchema.safeParse({ JWT_SECRET: "test-secret-at-least-32-chars-ok", COOKIE_SAME_SITE: "true" });
  assert.strictEqual(invalidResult2.success, false);
});

test("Environment Validation: JWT_SECRET requirement checks", () => {
  const missingSecret = envSchema.safeParse({});
  assert.strictEqual(missingSecret.success, false);

  const emptySecret = envSchema.safeParse({ JWT_SECRET: "" });
  assert.strictEqual(emptySecret.success, false);
});

test("Environment Validation: JWT_SECRET in development allows shorter secret (< 32 chars)", () => {
  const devResult = envSchema.safeParse({
    NODE_ENV: "development",
    JWT_SECRET: "short-dev-secret",
  });
  assert.strictEqual(devResult.success, true, "Development environment must allow short secrets for local testing");
});

test("Environment Validation: JWT_SECRET in production rejects short secrets (< 32 chars)", () => {
  const prodShortResult = envSchema.safeParse({
    NODE_ENV: "production",
    JWT_SECRET: "valid-nonplaceholder-short-24c",
  });
  assert.strictEqual(prodShortResult.success, false, "Production environment must reject secrets under 32 chars");
  if (!prodShortResult.success) {
    const issues = prodShortResult.error.issues;
    assert.ok(
      issues.some((i) => i.message.includes("at least 32 characters long")),
      "Must fail minimum length check"
    );
    assert.ok(
      !issues.some((i) => i.message.includes("default placeholder")),
      "Must not trigger placeholder failure for non-placeholder secret"
    );
  }
});

test("Environment Validation: JWT_SECRET in production rejects default/insecure placeholders", () => {
  // Test placeholder of 32 characters or longer to independently prove placeholder rule works regardless of length
  const longPlaceholder = "your-secret-key-here-must-be-changed-in-production"; // 51 chars >= 32
  const longPlaceholderResult = envSchema.safeParse({
    NODE_ENV: "production",
    JWT_SECRET: longPlaceholder,
  });
  assert.strictEqual(longPlaceholderResult.success, false, "Must reject placeholder of 32+ characters");
  if (!longPlaceholderResult.success) {
    const issues = longPlaceholderResult.error.issues;
    assert.ok(
      issues.some((i) => i.message.includes("must not use a default placeholder")),
      "Must fail specifically on default placeholder check"
    );
    assert.ok(
      !issues.some((i) => i.message.includes("at least 32 characters long")),
      "Placeholder >= 32 chars must not fail length check"
    );
  }

  // Also verify additional known blocked placeholders
  const otherPlaceholders = [
    "change-this-default-jwt-secret-key-in-production",
    "default-insecure-jwt-secret-placeholder-32chars",
    "your-secret-key-here",
    "secret",
    "changeme",
  ];
  for (const placeholder of otherPlaceholders) {
    const result = envSchema.safeParse({
      NODE_ENV: "production",
      JWT_SECRET: placeholder,
    });
    assert.strictEqual(result.success, false, `Production must reject placeholder: ${placeholder}`);
  }
});

test("Environment Validation: JWT_SECRET in production accepts non-placeholder secret of at least 32 characters", () => {
  const validSecret = "c9f8e7d6b5a43210fedcba9876543210abcdef0123456789abcdef0123456789";
  const prodValidResult = envSchema.safeParse({
    NODE_ENV: "production",
    JWT_SECRET: validSecret,
  });
  assert.strictEqual(prodValidResult.success, true, "Production must accept valid non-placeholder secret >= 32 chars");
});

// ---------------------------------------------------------------------------
// 6. Production Error Logging Secret-Leak Prevention
// ---------------------------------------------------------------------------

test("Logging Security: Database error secrets in password upgrade & credential confirmation cannot reach production logs", async () => {
  const originalSelect = db.select;
  const originalUpdate = db.update;
  const originalLoggerError = logger.error;
  const prevNodeEnv = process.env.NODE_ENV;

  const loggedRecords: Array<{ message: unknown; meta: Record<string, unknown> | undefined }> = [];
  logger.error = ((message: unknown, meta?: unknown) => {
    loggedRecords.push({
      message,
      meta: typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined,
    });
    return logger;
  }) as typeof logger.error;

  const plainPassword = "UserSubmittedSecretPass!987";
  const legacySalt = "1234567890abcdef1234567890abcdef";
  const legacyHash = computeLegacyHash(legacySalt, plainPassword);
  const { hash: scryptHash, salt: scryptSalt } = await hashPassword(plainPassword);

  const dbSecret = "SuperSecretNeonPassword!2026";
  const connectionString = `postgres://dbadmin:${dbSecret}@ep-secret.neon.tech:5432/prod_db`;
  const sqlDetail = `Failed query: update "users" set "password" = $1, "salt" = $2 password="${plainPassword}"`;
  const taintedName = `PgError ${connectionString}`;
  const taintedCode = `ECONNREFUSED ${dbSecret}`;

  try {
    // Test across production, prod, unset NODE_ENV, and ALS production override while process.env is development
    const mutableEnv = process.env as Record<string, string | undefined>;
    const nonDevScenarios: Array<{ label: string; run: <T>(fn: () => Promise<T>) => Promise<T> }> = [
      {
        label: "NODE_ENV=production",
        run: async (fn) => {
          mutableEnv.NODE_ENV = "production";
          return fn();
        },
      },
      {
        label: "NODE_ENV=prod",
        run: async (fn) => {
          mutableEnv.NODE_ENV = "prod";
          return fn();
        },
      },
      {
        label: "NODE_ENV=undefined",
        run: async (fn) => {
          delete mutableEnv.NODE_ENV;
          return fn();
        },
      },
      {
        label: "ALS production override while process.env=development",
        run: async (fn) => {
          mutableEnv.NODE_ENV = "development";
          return runWithRuntimeNodeEnv("production", fn);
        },
      },
    ];

    const userService = new UserService();

    for (const scenario of nonDevScenarios) {
      loggedRecords.length = 0;

      // Case A: Legacy upgrade failure with tainted name/code and secret in message
      db.select = (() => ({
        from: () => ({
          where: async () => [
            {
              id: "11111111-1111-4111-a111-111111111111",
              email: "upgrade-secret@example.com",
              fullName: "Secret Test",
              password: legacyHash,
              salt: legacySalt,
            },
          ],
        }),
      })) as any;
      db.update = (() => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              const err = new Error(`${sqlDetail} ${connectionString}`);
              err.name = taintedName;
              (err as { code?: unknown }).code = taintedCode;
              throw err;
            },
          }),
        }),
      })) as any;

      await scenario.run(async () => {
        await assert.rejects(
          () =>
            userService.signInUserWithEmailAndPassword({
              email: "upgrade-secret@example.com",
              password: plainPassword,
            }),
          (err: Error) => err.message === "Authentication failed due to database error. Please try again.",
        );
      });

      // Case B: Scrypt credential confirmation failure with valid bounded errorName/errorCode and secret in message
      let selectCount = 0;
      db.select = (() => ({
        from: () => ({
          where: async () => {
            selectCount++;
            if (selectCount === 1) {
              return [
                {
                  id: "22222222-2222-4222-a222-222222222222",
                  email: "scrypt-secret@example.com",
                  fullName: "Scrypt Secret Test",
                  password: scryptHash,
                  salt: scryptSalt,
                },
              ];
            }
            const err = new Error(`${sqlDetail} ${connectionString}`);
            err.name = "DatabaseConnectionError";
            (err as { code?: unknown }).code = "57P01";
            throw err;
          },
        }),
      })) as any;

      await scenario.run(async () => {
        await assert.rejects(
          () =>
            userService.signInUserWithEmailAndPassword({
              email: "scrypt-secret@example.com",
              password: plainPassword,
            }),
          (err: Error) => err.message === "Authentication failed due to database error. Please try again.",
        );
      });

      assert.strictEqual(loggedRecords.length, 2, `Expected 2 error logs for ${scenario.label}`);
      const serializedLogs = JSON.stringify(loggedRecords);
      for (const forbidden of [
        dbSecret,
        "postgres://",
        "neon.tech",
        "Failed query",
        plainPassword,
        legacyHash,
        legacySalt,
        scryptHash,
        scryptSalt,
      ]) {
        assert.strictEqual(
          serializedLogs.includes(forbidden),
          false,
          `Production log leaked "${forbidden}" under ${scenario.label}`,
        );
      }

      // Assert safe structured metadata & bounded error classification
      assert.strictEqual(loggedRecords[0]?.meta?.event, "password_upgrade_db_error");
      assert.strictEqual(loggedRecords[0]?.meta?.errorName, "Error");
      assert.strictEqual(loggedRecords[0]?.meta?.errorCode, undefined);
      assert.strictEqual("error" in (loggedRecords[0]?.meta ?? {}), false);
      assert.strictEqual("errorMessage" in (loggedRecords[0]?.meta ?? {}), false);

      assert.strictEqual(loggedRecords[1]?.meta?.event, "credential_confirmation_db_error");
      assert.strictEqual(loggedRecords[1]?.meta?.errorName, "DatabaseConnectionError");
      assert.strictEqual(loggedRecords[1]?.meta?.errorCode, "57P01");
      assert.strictEqual("error" in (loggedRecords[1]?.meta ?? {}), false);
      assert.strictEqual("errorMessage" in (loggedRecords[1]?.meta ?? {}), false);
    }

    // In explicitly known development runtime, diagnostic errorMessage is included
    loggedRecords.length = 0;
    let devSelectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          devSelectCount++;
          if (devSelectCount === 1) {
            return [
              {
                id: "33333333-3333-4333-a333-333333333333",
                email: "dev-diag@example.com",
                fullName: "Dev Diag",
                password: scryptHash,
                salt: scryptSalt,
              },
            ];
          }
          const err = new Error("Connection refused at localhost:5432");
          err.name = "DatabaseConnectionError";
          (err as { code?: unknown }).code = "ECONNREFUSED";
          throw err;
        },
      }),
    })) as any;

    await runWithRuntimeNodeEnv("development", async () => {
      await assert.rejects(
        () =>
          userService.signInUserWithEmailAndPassword({
            email: "dev-diag@example.com",
            password: plainPassword,
          }),
        (err: Error) => err.message === "Authentication failed due to database error. Please try again.",
      );
    });

    assert.strictEqual(loggedRecords.length, 1);
    assert.strictEqual(loggedRecords[0]?.meta?.errorName, "DatabaseConnectionError");
    assert.strictEqual(loggedRecords[0]?.meta?.errorCode, "ECONNREFUSED");
    assert.strictEqual(loggedRecords[0]?.meta?.errorMessage, "Connection refused at localhost:5432");
  } finally {
    db.select = originalSelect;
    db.update = originalUpdate;
    logger.error = originalLoggerError;
    if (prevNodeEnv === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  }
});

test("Logging Security: Environment precedence always fails closed on production/preview/unset/conflicting indicators", async () => {
  const originalSelect = db.select;
  const originalLoggerError = logger.error;
  const mutableEnv = process.env as Record<string, string | undefined>;
  const prevNodeEnv = mutableEnv.NODE_ENV;
  const prevVercelEnv = mutableEnv.VERCEL_ENV;

  const loggedRecords: Array<{ message: unknown; meta: Record<string, unknown> | undefined }> = [];
  logger.error = ((message: unknown, meta?: unknown) => {
    loggedRecords.push({
      message,
      meta: typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>) : undefined,
    });
    return logger;
  }) as typeof logger.error;

  const plainPassword = "PrecedenceSecretPass!123";
  const { hash: scryptHash, salt: scryptSalt } = await hashPassword(plainPassword);
  const secretMsg = "postgres://admin:TopSecretPrecedence!@db.internal:5432/prod";
  const userService = new UserService();

  function installConfirmationDbError() {
    let selectCount = 0;
    db.select = (() => ({
      from: () => ({
        where: async () => {
          selectCount++;
          if (selectCount === 1) {
            return [
              {
                id: "44444444-4444-4444-a444-444444444444",
                email: "precedence@example.com",
                fullName: "Precedence Test",
                password: scryptHash,
                salt: scryptSalt,
              },
            ];
          }
          const err = new Error(secretMsg);
          err.name = "DatabaseConnectionError";
          (err as { code?: unknown }).code = "ECONNREFUSED";
          throw err;
        },
      }),
    })) as any;
  }

  try {
    const failClosedCases: Array<{ label: string; run: () => Promise<void> }> = [
      {
        label: "VERCEL_ENV=production with ALS development",
        run: async () => {
          mutableEnv.VERCEL_ENV = "production";
          mutableEnv.NODE_ENV = "development";
          await runWithRuntimeNodeEnv("development", () =>
            userService.signInUserWithEmailAndPassword({ email: "precedence@example.com", password: plainPassword }),
          );
        },
      },
      {
        label: "NODE_ENV=production with ALS development",
        run: async () => {
          delete mutableEnv.VERCEL_ENV;
          mutableEnv.NODE_ENV = "production";
          await runWithRuntimeNodeEnv("development", () =>
            userService.signInUserWithEmailAndPassword({ email: "precedence@example.com", password: plainPassword }),
          );
        },
      },
      {
        label: "VERCEL_ENV=preview with explicit NODE_ENV=development",
        run: async () => {
          mutableEnv.VERCEL_ENV = "preview";
          mutableEnv.NODE_ENV = "development";
          await userService.signInUserWithEmailAndPassword({ email: "precedence@example.com", password: plainPassword });
        },
      },
      {
        label: "unset NODE_ENV and unset VERCEL_ENV",
        run: async () => {
          delete mutableEnv.VERCEL_ENV;
          delete mutableEnv.NODE_ENV;
          await userService.signInUserWithEmailAndPassword({ email: "precedence@example.com", password: plainPassword });
        },
      },
      {
        label: "conflicting process.env.NODE_ENV=test and ALS development",
        run: async () => {
          delete mutableEnv.VERCEL_ENV;
          mutableEnv.NODE_ENV = "test";
          await runWithRuntimeNodeEnv("development", () =>
            userService.signInUserWithEmailAndPassword({ email: "precedence@example.com", password: plainPassword }),
          );
        },
      },
      {
        label: "conflicting process.env.NODE_ENV=development and ALS test",
        run: async () => {
          delete mutableEnv.VERCEL_ENV;
          mutableEnv.NODE_ENV = "development";
          await runWithRuntimeNodeEnv("test", () =>
            userService.signInUserWithEmailAndPassword({ email: "precedence@example.com", password: plainPassword }),
          );
        },
      },
      {
        label: "conflicting process.env.NODE_ENV=development and ALS production",
        run: async () => {
          delete mutableEnv.VERCEL_ENV;
          mutableEnv.NODE_ENV = "development";
          await runWithRuntimeNodeEnv("production", () =>
            userService.signInUserWithEmailAndPassword({ email: "precedence@example.com", password: plainPassword }),
          );
        },
      },
    ];

    for (const c of failClosedCases) {
      loggedRecords.length = 0;
      installConfirmationDbError();
      await assert.rejects(
        c.run,
        (err: Error) => err.message === "Authentication failed due to database error. Please try again.",
      );
      assert.strictEqual(loggedRecords.length, 1, `Expected 1 error log for ${c.label}`);
      assert.strictEqual(
        "errorMessage" in (loggedRecords[0]?.meta ?? {}),
        false,
        `errorMessage must be omitted for ${c.label}`,
      );
      assert.strictEqual(
        JSON.stringify(loggedRecords).includes("TopSecretPrecedence!"),
        false,
        `Secret leaked in logs for ${c.label}`,
      );
      assert.strictEqual(loggedRecords[0]?.meta?.errorName, "DatabaseConnectionError");
      assert.strictEqual(loggedRecords[0]?.meta?.errorCode, "ECONNREFUSED");
    }

    // Normal explicit development environment enables diagnostic errorMessage
    loggedRecords.length = 0;
    delete mutableEnv.VERCEL_ENV;
    mutableEnv.NODE_ENV = "development";
    installConfirmationDbError();
    await assert.rejects(
      () =>
        userService.signInUserWithEmailAndPassword({
          email: "precedence@example.com",
          password: plainPassword,
        }),
      (err: Error) => err.message === "Authentication failed due to database error. Please try again.",
    );
    assert.strictEqual(loggedRecords.length, 1);
    assert.strictEqual(loggedRecords[0]?.meta?.errorName, "DatabaseConnectionError");
    assert.strictEqual(loggedRecords[0]?.meta?.errorCode, "ECONNREFUSED");
    assert.strictEqual(loggedRecords[0]?.meta?.errorMessage, secretMsg);
  } finally {
    db.select = originalSelect;
    logger.error = originalLoggerError;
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
