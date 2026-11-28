import { AsyncLocalStorage } from "node:async_hooks";
import winston from "winston";
import { env } from "./env";

type LoggerLevel = "error" | "info" | "debug";

const level: LoggerLevel =
  env.LOGGER_LEVEL ?? (env.NODE_ENV === "development" ? "debug" : "error");

const isDevelopment = env.NODE_ENV === "development";

const format = isDevelopment
  ? winston.format.combine(
      winston.format.colorize(),
      winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
      winston.format.printf(({ timestamp, level, message, ...meta }) => {
        const metaString = Object.keys(meta).length
          ? `\n${JSON.stringify(meta, null, 2)}`
          : "";
        return `${timestamp} [${level}]: ${message}${metaString}`;
      }),
    )
  : winston.format.combine(winston.format.timestamp(), winston.format.json());

export const logger = winston.createLogger({
  level: level,
  format: format,
  transports: [new winston.transports.Console()],
});

const runtimeNodeEnvStorage = new AsyncLocalStorage<string>();

export function runWithRuntimeNodeEnv<T>(nodeEnv: string, fn: () => T): T {
  return runtimeNodeEnvStorage.run(nodeEnv, fn);
}

export function getRuntimeNodeEnv(): string | undefined {
  return runtimeNodeEnvStorage.getStore();
}

export interface DevelopmentRuntimeOptions {
  runtimeNodeEnv?: string;
  startupNodeEnv?: string;
  deploymentEnv?: string;
}

/**
 * Only treat the runtime as development when process.env.NODE_ENV is explicitly
 * "development" and all other available environment indicators are consistent with it.
 * Explicit production/preview/unknown deployment indicators, schema defaults when
 * process.env.NODE_ENV is unset, and conflicting, empty, test, or ambiguous values
 * always fail closed.
 */
export function isDevelopmentRuntime(options?: DevelopmentRuntimeOptions): boolean {
  const processNodeEnv = process.env.NODE_ENV;
  if (processNodeEnv !== "development") {
    return false;
  }

  const processVercelEnv = process.env.VERCEL_ENV;
  if (processVercelEnv !== undefined && processVercelEnv !== "development") {
    return false;
  }

  const explicitVercelEnv = options?.deploymentEnv;
  if (explicitVercelEnv !== undefined && explicitVercelEnv !== "development") {
    return false;
  }

  const startupNodeEnv = options?.startupNodeEnv;
  if (startupNodeEnv !== undefined && startupNodeEnv !== "development") {
    return false;
  }

  const alsNodeEnv = getRuntimeNodeEnv();
  if (alsNodeEnv !== undefined && alsNodeEnv !== "development") {
    return false;
  }

  const explicitRuntimeNodeEnv = options?.runtimeNodeEnv;
  if (explicitRuntimeNodeEnv !== undefined && explicitRuntimeNodeEnv !== "development") {
    return false;
  }

  return true;
}

const ALLOWED_ERROR_NAMES = new Set<string>([
  // Standard JavaScript built-in error names
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
  "AbortError",
  "DOMException",
  "TimeoutError",
  // Framework / transport / validation / auth error names
  "TRPCError",
  "ZodError",
  "PayloadTooLargeError",
  "UnsupportedMediaTypeError",
  "BadRequestError",
  "HttpError",
  "JsonWebTokenError",
  "TokenExpiredError",
  "NotBeforeError",
  // Explicitly approved database & application error names
  "DatabaseError",
  "DatabaseConnectionError",
  "DatabaseQueryError",
  "PoolDriverError",
  "DrizzleQueryError",
  "FormServiceError",
  "FormFieldServiceError",
  "SubmissionValidationError",
  "RateLimitStoreTimeoutError",
]);

// Standard 2-character PostgreSQL SQLSTATE error classes (Appendix A)
const VALID_PG_SQLSTATE_CLASSES = new Set<string>([
  "00", "01", "02", "03", "08", "09", "0A", "0B", "0F", "0L", "0P", "0Z",
  "20", "21", "22", "23", "24", "25", "26", "27", "28", "2B", "2D", "2F",
  "34", "38", "39", "3B", "3D", "3F",
  "40", "42", "44",
  "53", "54", "55", "57", "58",
  "72", "F0", "HV", "P0", "XX",
]);

const PG_SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;

const ALLOWED_NODE_ERROR_CODES = new Set<string>([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "EACCES",
  "EPERM",
  "ENOENT",
  "EEXIST",
  "EMFILE",
  "ENFILE",
  "ENOBUFS",
  "ERR_INVALID_ARG_TYPE",
  "ERR_INVALID_ARG_VALUE",
  "ERR_HTTP_HEADERS_SENT",
  "ERR_STREAM_PREMATURE_CLOSE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

const ALLOWED_APP_ERROR_CODES = new Set<string>([
  "INTERNAL_SERVER_ERROR",
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "TOO_MANY_REQUESTS",
  "SERVICE_UNAVAILABLE",
  "UNSUPPORTED_MEDIA_TYPE",
  "TIMEOUT",
  "PARSE_ERROR",
  "FORM_NOT_FOUND",
  "FORM_NOT_PUBLISHED",
  "VALIDATION_ERROR",
]);

function isAllowedErrorCode(code: unknown): code is string {
  if (typeof code !== "string") {
    return false;
  }
  if (ALLOWED_NODE_ERROR_CODES.has(code) || ALLOWED_APP_ERROR_CODES.has(code)) {
    return true;
  }
  return PG_SQLSTATE_PATTERN.test(code) && VALID_PG_SQLSTATE_CLASSES.has(code.slice(0, 2));
}

export interface SafeErrorMetadata {
  errorName: string;
  errorCode?: string;
}

/**
 * Extracts an allowlist-validated error name safe for structured logging.
 * Rejects arbitrary strings, secrets, and unapproved caller fallback values.
 */
export function getSafeErrorName(error: unknown, fallback = "Error"): string {
  const safeFallback =
    typeof fallback === "string" && ALLOWED_ERROR_NAMES.has(fallback) ? fallback : "Error";
  if (error instanceof Error && ALLOWED_ERROR_NAMES.has(error.name)) {
    return error.name;
  }
  return safeFallback;
}

/**
 * Extracts an allowlist-validated error code safe for structured logging.
 * Accepts approved PostgreSQL SQLSTATE, Node.js, and application error codes only.
 */
export function getSafeErrorCode(error: unknown, fallback?: string): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const rawCode = (error as { code?: unknown }).code;
    if (isAllowedErrorCode(rawCode)) {
      return rawCode;
    }
  }
  return isAllowedErrorCode(fallback) ? fallback : undefined;
}

export function getSafeErrorMetadata(
  error: unknown,
  options?: { fallbackName?: string; fallbackCode?: string },
): SafeErrorMetadata {
  const errorName = getSafeErrorName(error, options?.fallbackName ?? "Error");
  const errorCode = getSafeErrorCode(error, options?.fallbackCode);
  return errorCode !== undefined ? { errorName, errorCode } : { errorName };
}
