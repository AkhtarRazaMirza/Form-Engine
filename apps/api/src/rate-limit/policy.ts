import type { RateLimitTier } from "./keys";
import type { ApiEnv } from "../env";

export const ONE_MINUTE_MS = 60 * 1000;
export const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
export const ONE_HOUR_MS = 60 * 60 * 1000;

export interface TierLimitPolicy {
  tier: RateLimitTier;
  limit: number;
  windowMs: number;
}

export interface RateLimitPolicyConfig {
  apiGeneralAuth: TierLimitPolicy;
  apiGeneralAnon: TierLimitPolicy;
  authLogin: TierLimitPolicy;
  authLoginPair: TierLimitPolicy;
  authLoginPairEnabled: boolean;
  authWriteStrict: TierLimitPolicy;
  publicSubmitPerForm: TierLimitPolicy;
  publicSubmitGlobal: TierLimitPolicy;
  publicReadAnon: TierLimitPolicy;
  publicReadAuth: TierLimitPolicy;
  expensiveOps: TierLimitPolicy;
}

export const DEFAULT_POLICY_LIMITS = {
  apiGeneralAuth: 240,
  apiGeneralAnon: 90,
  authLogin: 10,
  authLoginPair: 8,
  authWriteStrict: 5,
  publicSubmitPerForm: 20,
  publicSubmitGlobal: 60,
  publicReadAnon: 60,
  publicReadAuth: 180,
  expensiveOps: 30,
} as const;

export function buildPolicyConfig(env: ApiEnv): RateLimitPolicyConfig {
  const overrides = env.RATE_LIMIT_LIMITS;
  return {
    apiGeneralAuth: {
      tier: "apiGeneral",
      limit: overrides.apiGeneralAuth ?? DEFAULT_POLICY_LIMITS.apiGeneralAuth,
      windowMs: ONE_MINUTE_MS,
    },
    apiGeneralAnon: {
      tier: "apiGeneral",
      limit: overrides.apiGeneralAnon ?? DEFAULT_POLICY_LIMITS.apiGeneralAnon,
      windowMs: ONE_MINUTE_MS,
    },
    authLogin: {
      tier: "authLogin",
      limit: overrides.authLogin ?? DEFAULT_POLICY_LIMITS.authLogin,
      windowMs: FIFTEEN_MINUTES_MS,
    },
    authLoginPair: {
      tier: "authLoginPair",
      limit: overrides.authLoginPair ?? DEFAULT_POLICY_LIMITS.authLoginPair,
      windowMs: FIFTEEN_MINUTES_MS,
    },
    authLoginPairEnabled: env.RATE_LIMIT_AUTH_LOGIN_PAIR_ENABLED,
    authWriteStrict: {
      tier: "authWriteStrict",
      limit: overrides.authWriteStrict ?? DEFAULT_POLICY_LIMITS.authWriteStrict,
      windowMs: ONE_HOUR_MS,
    },
    publicSubmitPerForm: {
      tier: "publicSubmitPerForm",
      limit: overrides.publicSubmitPerForm ?? DEFAULT_POLICY_LIMITS.publicSubmitPerForm,
      windowMs: FIFTEEN_MINUTES_MS,
    },
    publicSubmitGlobal: {
      tier: "publicSubmitGlobal",
      limit: overrides.publicSubmitGlobal ?? DEFAULT_POLICY_LIMITS.publicSubmitGlobal,
      windowMs: FIFTEEN_MINUTES_MS,
    },
    publicReadAnon: {
      tier: "publicRead",
      limit: overrides.publicReadAnon ?? DEFAULT_POLICY_LIMITS.publicReadAnon,
      windowMs: ONE_MINUTE_MS,
    },
    publicReadAuth: {
      tier: "publicRead",
      limit: overrides.publicReadAuth ?? DEFAULT_POLICY_LIMITS.publicReadAuth,
      windowMs: ONE_MINUTE_MS,
    },
    expensiveOps: {
      tier: "expensiveOps",
      limit: overrides.expensiveOps ?? DEFAULT_POLICY_LIMITS.expensiveOps,
      windowMs: ONE_MINUTE_MS,
    },
  };
}

export type CanonicalProcedure =
  | "auth.signInUserWithEmailAndPassword"
  | "auth.createUserWithEmailAndPassword"
  | "auth.getLoggedInUserInfo"
  | "auth.signOut"
  | "auth.updateProfile"
  | "form.createForm"
  | "form.listForms"
  | "form.getFields"
  | "form.createField"
  | "form.updateField"
  | "form.deleteField"
  | "form.getForm"
  | "form.submitForm"
  | "form.getFormSubmissions"
  | "form.updateForm"
  | "form.deleteForm"
  | "form.duplicateForm"
  | "form.reorderFields"
  | "form.getDashboardStats"
  | "form.getRecentSubmissions";

export const EXPENSIVE_PROCEDURES = new Set<CanonicalProcedure>([
  "form.duplicateForm",
  "form.deleteForm",
  "form.createForm",
  "form.getFormSubmissions",
  "form.getDashboardStats",
  "form.listForms",
  "form.getRecentSubmissions",
  "auth.updateProfile",
]);

function toAsciiLowerCase(value: string): string {
  return value.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

function buildOpenApiRouteKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${toAsciiLowerCase(normalizeSubpath(path))}`;
}

const OPENAPI_ROUTE_ENTRIES: ReadonlyArray<readonly [string, string, CanonicalProcedure]> = [
  ["POST", "/authentication/signInUserWithEmailAndPassword", "auth.signInUserWithEmailAndPassword"],
  ["POST", "/authentication/createUserWithEmailAndPassword", "auth.createUserWithEmailAndPassword"],
  ["POST", "/authentication/getLoggedInUserInfo", "auth.getLoggedInUserInfo"],
  ["POST", "/authentication/signOut", "auth.signOut"],
  ["POST", "/authentication/updateProfile", "auth.updateProfile"],
  ["POST", "/form/createForm", "form.createForm"],
  ["POST", "/form/listForms", "form.listForms"],
  ["POST", "/form/getFields", "form.getFields"],
  ["POST", "/form/createField", "form.createField"],
  ["POST", "/form/updateField", "form.updateField"],
  ["POST", "/form/deleteField", "form.deleteField"],
  ["GET", "/form/getForm", "form.getForm"],
  ["POST", "/form/submitForm", "form.submitForm"],
  ["GET", "/form/getFormSubmissions", "form.getFormSubmissions"],
  ["POST", "/form/updateForm", "form.updateForm"],
  ["POST", "/form/deleteForm", "form.deleteForm"],
  ["POST", "/form/duplicateForm", "form.duplicateForm"],
  ["POST", "/form/reorderFields", "form.reorderFields"],
  ["GET", "/form/getDashboardStats", "form.getDashboardStats"],
  ["GET", "/form/getRecentSubmissions", "form.getRecentSubmissions"],
];

// trpc-to-openapi matches OpenAPI paths with case-insensitive regexes (`new RegExp(..., "i")`).
// Store normalized lowercase route keys so canonical, lowercase, and mixed-case paths resolve identically.
const OPENAPI_ROUTE_MAP = new Map<string, CanonicalProcedure>(
  OPENAPI_ROUTE_ENTRIES.map(([method, path, procedure]) => [
    buildOpenApiRouteKey(method, path),
    procedure,
  ]),
);

const TRPC_PROCEDURES = new Set<CanonicalProcedure>([
  "auth.signInUserWithEmailAndPassword",
  "auth.createUserWithEmailAndPassword",
  "auth.getLoggedInUserInfo",
  "auth.signOut",
  "auth.updateProfile",
  "form.createForm",
  "form.listForms",
  "form.getFields",
  "form.createField",
  "form.updateField",
  "form.deleteField",
  "form.getForm",
  "form.submitForm",
  "form.getFormSubmissions",
  "form.updateForm",
  "form.deleteForm",
  "form.duplicateForm",
  "form.reorderFields",
  "form.getDashboardStats",
  "form.getRecentSubmissions",
]);

export type PathResolutionResult =
  | { status: "matched"; procedure: CanonicalProcedure }
  | { status: "unmatched" }
  | { status: "malformed" };

function normalizeSubpath(rawPath: string): string {
  const withoutTrailing = rawPath.replace(/\/+$/, "");
  return withoutTrailing === "" ? "/" : withoutTrailing;
}

const ENCODED_SEPARATOR_PATTERN = /%(?:2f|5c)/i;
const DOUBLE_ENCODED_PERCENT_PATTERN = /%25/i;

function hasControlOrWhitespaceChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || /\s/.test(value[i]!)) {
      return true;
    }
  }
  return false;
}

export function inspectCanonicalProcedurePath(
  mount: "trpc" | "api",
  method: string,
  subPath: string,
): PathResolutionResult {
  if (
    subPath.includes("\\") ||
    subPath.includes("\0") ||
    ENCODED_SEPARATOR_PATTERN.test(subPath)
  ) {
    return { status: "malformed" };
  }

  if (mount === "trpc") {
    if (subPath === "" || subPath === "/") {
      return { status: "unmatched" };
    }

    const withoutLeading = subPath.startsWith("/") ? subPath.slice(1) : subPath;
    // tRPC's Express adapter slices after the last "/", so nested paths, empty
    // segments, or trailing slashes must be rejected before routing.
    if (withoutLeading === "" || withoutLeading.includes("/")) {
      return { status: "malformed" };
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(withoutLeading);
    } catch {
      return { status: "malformed" };
    }

    if (
      decoded === "" ||
      decoded.includes("%") ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      hasControlOrWhitespaceChar(decoded)
    ) {
      return { status: "malformed" };
    }

    const candidate = decoded as CanonicalProcedure;
    return TRPC_PROCEDURES.has(candidate)
      ? { status: "matched", procedure: candidate }
      : { status: "unmatched" };
  }

  if (subPath.includes("//") || DOUBLE_ENCODED_PERCENT_PATTERN.test(subPath)) {
    return { status: "malformed" };
  }

  try {
    decodeURIComponent(subPath);
  } catch {
    return { status: "malformed" };
  }

  const key = buildOpenApiRouteKey(method, subPath);
  const procedure = OPENAPI_ROUTE_MAP.get(key);
  return procedure
    ? { status: "matched", procedure }
    : { status: "unmatched" };
}

export function resolveCanonicalProcedure(
  mount: "trpc" | "api",
  method: string,
  subPath: string,
): CanonicalProcedure | null {
  const resolution = inspectCanonicalProcedurePath(mount, method, subPath);
  return resolution.status === "matched" ? resolution.procedure : null;
}
