import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "./env";

export const DEFAULT_PG_CONNECTION_TIMEOUT_MS = 3000;

export interface CreatePgDatabaseOptions {
  connectionTimeoutMillis?: number;
  queryTimeoutMs?: number;
  max?: number;
}

export function createPgDatabase(
  connectionString: string,
  options: CreatePgDatabaseOptions = {},
) {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis:
      options.connectionTimeoutMillis ?? DEFAULT_PG_CONNECTION_TIMEOUT_MS,
    ...(options.queryTimeoutMs !== undefined
      ? { query_timeout: options.queryTimeoutMs }
      : {}),
    ...(options.max !== undefined ? { max: options.max } : {}),
  });
  return {
    db: drizzle(pool),
    pool,
  };
}

export const { db } = createPgDatabase(env.DATABASE_URL);
export * from "drizzle-orm";
export default db;
