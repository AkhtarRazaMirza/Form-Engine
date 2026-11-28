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

const OPENAPI_ROUTE_MAP = new Map<string, CanonicalProcedure>([
  ["POST /authentication/signInUserWithEmailAndPassword", "auth.signInUserWithEmailAndPassword"],
  ["POST /authentication/createUserWithEmailAndPassword", "auth.createUserWithEmailAndPassword"],
  ["POST /authentication/getLoggedInUserInfo", "auth.getLoggedInUserInfo"],
  ["POST /authentication/signOut", "auth.signOut"],
  ["POST /authentication/updateProfile", "auth.updateProfile"],
  ["POST /form/createForm", "form.createForm"],
  ["POST /form/listForms", "form.listForms"],
  ["POST /form/getFields", "form.getFields"],
  ["POST /form/createField", "form.createField"],
  ["POST /form/updateField", "form.updateField"],
  ["POST /form/deleteField", "form.deleteField"],
  ["GET /form/getForm", "form.getForm"],
  ["POST /form/submitForm", "form.submitForm"],
  ["GET /form/getFormSubmissions", "form.getFormSubmissions"],
  ["POST /form/updateForm", "form.updateForm"],
  ["POST /form/deleteForm", "form.deleteForm"],
  ["POST /form/duplicateForm", "form.duplicateForm"],
  ["POST /form/reorderFields", "form.reorderFields"],
  ["GET /form/getDashboardStats", "form.getDashboardStats"],
  ["GET /form/getRecentSubmissions", "form.getRecentSubmissions"],
]);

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

function normalizeSubpath(rawPath: string): string {
  const withoutTrailing = rawPath.replace(/\/+$/, "");
  return withoutTrailing === "" ? "/" : withoutTrailing;
}

export function resolveCanonicalProcedure(
  mount: "trpc" | "api",
  method: string,
  subPath: string,
): CanonicalProcedure | null {
  const cleanPath = normalizeSubpath(subPath);
  if (mount === "trpc") {
    const candidate = cleanPath.replace(/^\/+/, "") as CanonicalProcedure;
    return TRPC_PROCEDURES.has(candidate) ? candidate : null;
  }

  const key = `${method.toUpperCase()} ${cleanPath}`;
  return OPENAPI_ROUTE_MAP.get(key) ?? null;
}
