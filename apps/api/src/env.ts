import { z } from "zod";
import { parseAllowedOriginsList, parseStrictOrigin } from "./cors";
import { parseTrustProxy } from "./proxy";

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

const envSchema = z.object({
  PORT: z.string().optional(),
  NODE_ENV: z.enum(["development", "prod", "production"]).default("development"),
  BASE_URL: z.string().default("http://localhost:8000"),
  WEB_ORIGIN: optionalOriginSchema,
  /** Comma-separated list of additional exact allowed CORS origins (e.g. "https://app.example.com,https://admin.example.com"). */
  ALLOWED_ORIGINS: allowedOriginsSchema,
  /** Reverse proxy trust setting: "false", "0", or integer hop count 1..5. Defaults safely to false. */
  TRUST_PROXY: trustProxySchema,
});

export function createEnv(env: NodeJS.ProcessEnv) {
  const defaultBaseUrl = env.VERCEL_URL ? `https://${env.VERCEL_URL}` : "http://localhost:8000";
  const schema = envSchema.extend({
    BASE_URL: z.string().default(defaultBaseUrl),
  });
  const safeParseResult = schema.safeParse(env);
  if (!safeParseResult.success) throw new Error(safeParseResult.error.message);
  return safeParseResult.data;
}

export type ApiEnv = ReturnType<typeof createEnv>;
export const env = createEnv(process.env);
