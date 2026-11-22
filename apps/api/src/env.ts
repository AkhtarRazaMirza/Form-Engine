import { z } from "zod";

const envSchema = z.object({
  PORT: z.string().optional(),
  NODE_ENV: z.enum(["development", "prod", "production"]).default("development"),
  BASE_URL: z.string().default("http://localhost:8000"),
  WEB_ORIGIN: z.string().optional(),
});

function createEnv(env: NodeJS.ProcessEnv) {
  const defaultBaseUrl = env.VERCEL_URL ? `https://${env.VERCEL_URL}` : "http://localhost:8000";
  const schema = envSchema.extend({
    BASE_URL: z.string().default(defaultBaseUrl),
  });
  const safeParseResult = schema.safeParse(env);
  if (!safeParseResult.success) throw new Error(safeParseResult.error.message);
  return safeParseResult.data;
}

export const env = createEnv(process.env);
