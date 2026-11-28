import { z } from "zod";
import { parseAllowedOriginsList, parseStrictOrigin } from "./cors";
import { parseTrustProxy } from "./proxy";
import {
  KEY_VERSION_REGEX,
  generateEphemeralDevSecret,
  inferPreviousKeyVersion,
  validateRateLimitSecret,
} from "./rate-limit/keys";

const optionalOriginSchema = z
  .string()
  .optional()
  .transform((val, ctx) => {
    if (!val || val.trim() === "") return undefined;
    try {
      return parseStrictOrigin(val);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : "Invalid WEB_ORIGIN",
      });
      return z.NEVER;
    }
  });

const allowedOriginsSchema = z
  .string()
  .optional()
  .transform((val, ctx) => {
    try {
      return parseAllowedOriginsList(val);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : "Invalid ALLOWED_ORIGINS",
      });
      return z.NEVER;
    }
  });

const trustProxySchema = z
  .string()
  .optional()
  .transform((val, ctx) => {
    try {
      return parseTrustProxy(val);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : "Invalid TRUST_PROXY",
      });
      return z.NEVER;
    }
  });

function parseOptionalBooleanFlag(
  raw: string | undefined,
  envName: string,
  defaultValue: boolean,
): boolean {
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(`${envName} configuration error: expected "true" or "false"`);
}

function parseOptionalPositiveInt(
  raw: string | undefined,
  envName: string,
): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`${envName} configuration error: expected a positive integer`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${envName} configuration error: expected a positive integer`);
  }
  return parsed;
}

const envSchema = z.object({
  PORT: z.string().optional(),
  NODE_ENV: z.enum(["development", "prod", "production"]).default("development"),
  VERCEL_ENV: z.string().optional(),
  BASE_URL: z.string().default("http://localhost:8000"),
  WEB_ORIGIN: optionalOriginSchema,
  /** Comma-separated list of additional exact allowed CORS origins (e.g. "https://app.example.com,https://admin.example.com"). */
  ALLOWED_ORIGINS: allowedOriginsSchema,
  /** Reverse proxy trust setting: "false", "0", or integer hop count 1..5. Defaults safely to false. */
  TRUST_PROXY: trustProxySchema,
  RATE_LIMIT_KEY_SECRET: z.string().optional(),
  RATE_LIMIT_KEY_VERSION: z.string().optional(),
  RATE_LIMIT_KEY_SECRET_PREVIOUS: z.string().optional(),
  RATE_LIMIT_KEY_PREVIOUS_VERSION: z.string().optional(),
  RATE_LIMIT_STORE: z.enum(["postgres", "memory"]).optional(),
  RATE_LIMIT_ENFORCE: z.string().optional(),
  RATE_LIMIT_ALLOW_SHADOW_IN_PROD: z.string().optional(),
  RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED: z.string().optional(),
  RATE_LIMIT_API_GENERAL_AUTH_MAX: z.string().optional(),
  RATE_LIMIT_API_GENERAL_ANON_MAX: z.string().optional(),
  RATE_LIMIT_AUTH_LOGIN_MAX: z.string().optional(),
  RATE_LIMIT_AUTH_LOGIN_PAIR_MAX: z.string().optional(),
  RATE_LIMIT_AUTH_WRITE_STRICT_MAX: z.string().optional(),
  RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX: z.string().optional(),
  RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX: z.string().optional(),
  RATE_LIMIT_PUBLIC_READ_ANON_MAX: z.string().optional(),
  RATE_LIMIT_PUBLIC_READ_AUTH_MAX: z.string().optional(),
  RATE_LIMIT_EXPENSIVE_OPS_MAX: z.string().optional(),
});

export function createEnv(rawEnv: NodeJS.ProcessEnv) {
  const defaultBaseUrl = rawEnv.VERCEL_URL
    ? `https://${rawEnv.VERCEL_URL}`
    : "http://localhost:8000";
  const schema = envSchema.extend({
    BASE_URL: z.string().default(defaultBaseUrl),
  });
  const safeParseResult = schema.safeParse(rawEnv);
  if (!safeParseResult.success) throw new Error(safeParseResult.error.message);

  const parsed = safeParseResult.data;
  const isProduction =
    parsed.NODE_ENV === "production" ||
    parsed.NODE_ENV === "prod" ||
    rawEnv.VERCEL_ENV === "production";

  const storeMode: "postgres" | "memory" =
    parsed.RATE_LIMIT_STORE ?? (isProduction ? "postgres" : "memory");

  if (isProduction && storeMode !== "postgres") {
    throw new Error(
      "RATE_LIMIT_STORE configuration error: MemoryStore is forbidden in production",
    );
  }

  const keyVersion = (parsed.RATE_LIMIT_KEY_VERSION ?? "v1").trim();
  if (!KEY_VERSION_REGEX.test(keyVersion)) {
    throw new Error(
      'RATE_LIMIT_KEY_VERSION configuration error: expected version tag like "v1" or "v2"',
    );
  }

  const jwtSecret = rawEnv.JWT_SECRET;
  const rawSecret = parsed.RATE_LIMIT_KEY_SECRET;
  let rateLimitKeySecret: string;

  if (rawSecret !== undefined && rawSecret !== "") {
    validateRateLimitSecret(rawSecret, {
      envName: "RATE_LIMIT_KEY_SECRET",
      jwtSecret,
    });
    rateLimitKeySecret = rawSecret;
  } else if (isProduction || storeMode === "postgres") {
    throw new Error(
      "RATE_LIMIT_KEY_SECRET configuration error: required in production and when using postgres rate-limit store",
    );
  } else {
    rateLimitKeySecret = generateEphemeralDevSecret();
  }

  const rawPreviousSecret = parsed.RATE_LIMIT_KEY_SECRET_PREVIOUS;
  let rateLimitKeySecretPrevious: string | undefined;
  let rateLimitKeyPreviousVersion: string | undefined;

  if (rawPreviousSecret !== undefined && rawPreviousSecret !== "") {
    validateRateLimitSecret(rawPreviousSecret, {
      envName: "RATE_LIMIT_KEY_SECRET_PREVIOUS",
      jwtSecret,
      otherRateLimitSecret: rateLimitKeySecret,
    });
    rateLimitKeySecretPrevious = rawPreviousSecret;

    const explicitPrevVersion = parsed.RATE_LIMIT_KEY_PREVIOUS_VERSION?.trim();
    const resolvedPrevVersion =
      explicitPrevVersion && explicitPrevVersion !== ""
        ? explicitPrevVersion
        : inferPreviousKeyVersion(keyVersion);

    if (!resolvedPrevVersion || !KEY_VERSION_REGEX.test(resolvedPrevVersion)) {
      throw new Error(
        "RATE_LIMIT_KEY_PREVIOUS_VERSION configuration error: must be provided as a valid version tag when rotating from non-numeric or v1 key version",
      );
    }
    if (resolvedPrevVersion === keyVersion) {
      throw new Error(
        "RATE_LIMIT_KEY_PREVIOUS_VERSION configuration error: must differ from RATE_LIMIT_KEY_VERSION",
      );
    }
    rateLimitKeyPreviousVersion = resolvedPrevVersion;
  }

  const rateLimitEnforce = parseOptionalBooleanFlag(
    parsed.RATE_LIMIT_ENFORCE,
    "RATE_LIMIT_ENFORCE",
    true,
  );
  const allowShadowInProd = parseOptionalBooleanFlag(
    parsed.RATE_LIMIT_ALLOW_SHADOW_IN_PROD,
    "RATE_LIMIT_ALLOW_SHADOW_IN_PROD",
    false,
  );

  if (isProduction && !rateLimitEnforce && !allowShadowInProd) {
    throw new Error(
      "RATE_LIMIT_ENFORCE configuration error: disabling enforcement in production requires explicit RATE_LIMIT_ALLOW_SHADOW_IN_PROD=true",
    );
  }

  const authLoginPairEnabled = parseOptionalBooleanFlag(
    parsed.RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED,
    "RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED",
    true,
  );

  return {
    PORT: parsed.PORT,
    NODE_ENV: parsed.NODE_ENV,
    VERCEL_ENV: parsed.VERCEL_ENV,
    BASE_URL: parsed.BASE_URL,
    WEB_ORIGIN: parsed.WEB_ORIGIN,
    ALLOWED_ORIGINS: parsed.ALLOWED_ORIGINS,
    TRUST_PROXY: parsed.TRUST_PROXY,
    RATE_LIMIT_KEY_SECRET: rateLimitKeySecret,
    RATE_LIMIT_KEY_VERSION: keyVersion,
    RATE_LIMIT_KEY_SECRET_PREVIOUS: rateLimitKeySecretPrevious,
    RATE_LIMIT_KEY_PREVIOUS_VERSION: rateLimitKeyPreviousVersion,
    RATE_LIMIT_STORE: storeMode,
    RATE_LIMIT_ENFORCE: rateLimitEnforce,
    RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED: authLoginPairEnabled,
    RATE_LIMIT_LIMITS: {
      apiGeneralAuth: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_API_GENERAL_AUTH_MAX,
        "RATE_LIMIT_API_GENERAL_AUTH_MAX",
      ),
      apiGeneralAnon: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_API_GENERAL_ANON_MAX,
        "RATE_LIMIT_API_GENERAL_ANON_MAX",
      ),
      authLogin: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_AUTH_LOGIN_MAX,
        "RATE_LIMIT_AUTH_LOGIN_MAX",
      ),
      authLoginPair: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_AUTH_LOGIN_PAIR_MAX,
        "RATE_LIMIT_AUTH_LOGIN_PAIR_MAX",
      ),
      authWriteStrict: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_AUTH_WRITE_STRICT_MAX,
        "RATE_LIMIT_AUTH_WRITE_STRICT_MAX",
      ),
      publicSubmitPerForm: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX,
        "RATE_LIMIT_PUBLIC_SUBMIT_PER_FORM_MAX",
      ),
      publicSubmitGlobal: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX,
        "RATE_LIMIT_PUBLIC_SUBMIT_GLOBAL_MAX",
      ),
      publicReadAnon: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_PUBLIC_READ_ANON_MAX,
        "RATE_LIMIT_PUBLIC_READ_ANON_MAX",
      ),
      publicReadAuth: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_PUBLIC_READ_AUTH_MAX,
        "RATE_LIMIT_PUBLIC_READ_AUTH_MAX",
      ),
      expensiveOps: parseOptionalPositiveInt(
        parsed.RATE_LIMIT_EXPENSIVE_OPS_MAX,
        "RATE_LIMIT_EXPENSIVE_OPS_MAX",
      ),
    },
  };
}

export type ApiEnv = ReturnType<typeof createEnv>;
export const env = createEnv(process.env);
