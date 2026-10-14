import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { env } from "../env";
import * as schema from "./schema";

function createDb(pool: Pool) {
  return drizzle({ client: pool, schema, casing: "snake_case" });
}

export type Db = ReturnType<typeof createDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Anything that can run queries: the db itself or an open transaction. */
export type DbOrTx = Db | Tx;

// Reuse one pool across dev hot reloads.
const g = globalThis as unknown as { __jknPool?: Pool; __jknDb?: Db };

export function getPool(): Pool {
  if (!g.__jknPool) {
    g.__jknPool = new Pool({ connectionString: env().DATABASE_URL, max: 10 });
  }
  return g.__jknPool;
}

export function getDb(): Db {
  if (!g.__jknDb) g.__jknDb = createDb(getPool());
  return g.__jknDb;
}

/** Lazily-initialised database handle. */
export const db: Db = new Proxy({} as Db, {
  get(_target, prop) {
    const real = getDb() as unknown as Record<string | symbol, unknown>;
    const value = real[prop];
    return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(real) : value;
  },
});

export async function closeDb() {
  await g.__jknPool?.end();
  g.__jknPool = undefined;
  g.__jknDb = undefined;
}
