import type { CorsOptions } from "cors";

export type ApiNodeEnv = "development" | "prod" | "production";

/**
 * Validates and normalizes a single CORS origin string at startup.
 * Accepts only http/https origins with no path, query, fragment, credentials, or wildcards.
 */
export function parseStrictOrigin(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("CORS origin configuration error: origin must not be empty");
  }
  if (trimmed.includes("*")) {
    throw new Error("CORS origin configuration error: wildcard origins are not allowed");
  }
  if (trimmed.includes("?") || trimmed.includes("#")) {
    throw new Error(
      "CORS origin configuration error: origin must not contain query strings or fragments",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("CORS origin configuration error: malformed origin URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("CORS origin configuration error: origin must use http or https");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("CORS origin configuration error: origin must not contain credentials");
  }
  if (parsed.pathname !== "/") {
    throw new Error("CORS origin configuration error: origin must not contain a path");
  }
  if (!parsed.origin || parsed.origin === "null") {
    throw new Error("CORS origin configuration error: invalid origin");
  }

  return parsed.origin;
}

/**
 * Parses a comma-separated list of CORS origins (e.g. ALLOWED_ORIGINS).
 */
export function parseAllowedOriginsList(raw: string | undefined): string[] {
  if (!raw || raw.trim() === "") return [];
  const entries = raw.split(",");
  const normalized = new Set<string>();
  for (const entry of entries) {
    normalized.add(parseStrictOrigin(entry));
  }
  return Array.from(normalized);
}

/**
 * Builds the exact origin allowlist from validated WEB_ORIGIN and ALLOWED_ORIGINS.
 */
export function buildCorsAllowlist(opts: {
  webOrigin?: string;
  allowedOrigins?: readonly string[];
}): Set<string> {
  const allowlist = new Set<string>();
  if (opts.webOrigin) {
    allowlist.add(parseStrictOrigin(opts.webOrigin));
  }
  for (const origin of opts.allowedOrigins ?? []) {
    allowlist.add(parseStrictOrigin(origin));
  }
  return allowlist;
}

/**
 * Allows exact http://localhost:<port> and http://127.0.0.1:<port> origins
 * exclusively when running in development mode.
 */
export function isDevelopmentLocalhostOrigin(origin: string): boolean {
  if (!origin || origin.includes("*") || origin.includes("?") || origin.includes("#")) {
    return false;
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:") return false;
    if (parsed.username !== "" || parsed.password !== "") return false;
    if (parsed.pathname !== "/") return false;
    if (parsed.origin !== origin) return false;
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

export function createCorsOptions(opts: {
  allowlist: ReadonlySet<string>;
  nodeEnv: ApiNodeEnv;
}): CorsOptions {
  const isDevelopment = opts.nodeEnv === "development";

  return {
    origin: (origin, callback) => {
      // Preserve non-browser server-to-server and CLI requests without an Origin header.
      if (!origin) {
        return callback(null, true);
      }

      if (opts.allowlist.has(origin)) {
        return callback(null, origin);
      }

      if (isDevelopment && isDevelopmentLocalhostOrigin(origin)) {
        return callback(null, origin);
      }

      // Disallowed browser origins receive no Access-Control-Allow-Origin header.
      return callback(null, false);
    },
    credentials: true,
  };
}
