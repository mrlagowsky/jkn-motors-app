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
    const pool = new Pool({
      connectionString: env().DATABASE_URL,
      max: 10,
      // Fail a query after 10 s instead of hanging while PostgreSQL is down or still starting.
      connectionTimeoutMillis: 10_000,
      // Who holds a connection, in pg_stat_activity: the worker sets JKN_DB_APP_NAME.
      application_name: process.env.JKN_DB_APP_NAME || (process.env.NEXT_RUNTIME ? "jkn-web" : "jkn-script"),
    });
    // An idle connection the server drops (PostgreSQL restarted) is reported here; without a
    // listener the 'error' event would crash the process. The pool replaces it on the next query.
    pool.on("error", (err) => console.error("[db] idle connection lost:", err.message));
    g.__jknPool = pool;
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
