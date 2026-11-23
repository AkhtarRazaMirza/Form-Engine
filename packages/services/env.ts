import { z } from "zod";

const insecurePlaceholders = [
  "your-secret-key-here",
  "secret",
  "changeme",
  "development-secret",
  "1234567890",
  "test-secret",
  "your-secret-key-here-must-be-changed-in-production",
  "change-this-default-jwt-secret-key-in-production",
  "default-insecure-jwt-secret-placeholder-32chars",
];

const envSchema = z
  .object({
    NODE_ENV: z.string().optional(),
    JWT_SECRET: z.string().min(1, "JWT_SECRET is required"),
    COOKIE_SAME_SITE: z.enum(["lax", "strict", "none"]).optional().default("lax"),
  })
  .superRefine((data, ctx) => {
    const isProduction =
      data.NODE_ENV === "production" ||
      data.NODE_ENV === "prod" ||
      (process.env.NODE_ENV as string) === "production" ||
      (process.env.NODE_ENV as string) === "prod" ||
      process.env.VERCEL_ENV === "production";

    if (isProduction) {
      if (data.JWT_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "In production, JWT_SECRET must be at least 32 characters long",
          path: ["JWT_SECRET"],
        });
      }
      if (insecurePlaceholders.includes(data.JWT_SECRET.toLowerCase())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "In production, JWT_SECRET must not use a default placeholder",
          path: ["JWT_SECRET"],
        });
      }
    }
  });

function createEnv(env: NodeJS.ProcessEnv) {
  const safeParseResult = envSchema.safeParse(env);
  if (!safeParseResult.success) throw new Error(safeParseResult.error.message);
  return safeParseResult.data;
}

export const env = createEnv(process.env);
export { envSchema, createEnv, insecurePlaceholders };
