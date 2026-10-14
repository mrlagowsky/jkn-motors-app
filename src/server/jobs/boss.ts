import { sql } from "drizzle-orm";
import { fromDrizzle, PgBoss, type SendOptions } from "pg-boss";
import type { Tx } from "../db/client";
import { env } from "../env";
import { QUEUE_DEFINITIONS, type QueueName } from "./queues";

export const BOSS_SCHEMA = "pgboss";

const g = globalThis as unknown as { __jknBoss?: Promise<PgBoss> };

/**
 * Send-only pg-boss instance for the web process. It does not run maintenance,
 * schedules or migrations: the worker and `npm run db:migrate` own those.
 */
export function getProducer(): Promise<PgBoss> {
  if (!g.__jknBoss) {
    const boss = new PgBoss({
      connectionString: env().DATABASE_URL,
      schema: BOSS_SCHEMA,
      supervise: false,
      schedule: false,
      migrate: false,
      max: 3,
      application_name: "jkn-web",
    });
    boss.on("error", (err) => console.error("[pg-boss producer]", err));
    g.__jknBoss = boss.start();
  }
  return g.__jknBoss;
}

export async function stopProducer() {
  const pending = g.__jknBoss;
  g.__jknBoss = undefined;
  if (pending) await (await pending).stop({ graceful: false, close: true });
}

/**
 * Enqueue a job. Pass `tx` to enqueue inside a Drizzle transaction, so the job
 * exists only if the transaction commits (no lost or phantom sends).
 */
export async function enqueue<T extends object>(
  queue: QueueName,
  data: T,
  opts: { tx?: Tx } & SendOptions = {},
) {
  const { tx, ...sendOptions } = opts;
  const boss = await getProducer();
  return boss.send(queue, data, tx ? { ...sendOptions, db: fromDrizzle(tx, sql) } : sendOptions);
}

/** Install or upgrade the pg-boss schema and declare all queues. Idempotent. */
export async function installJobSchema(connectionString: string) {
  const boss = new PgBoss({ connectionString, schema: BOSS_SCHEMA, supervise: false, schedule: false });
  boss.on("error", (err) => console.error("[pg-boss install]", err));
  await boss.start();
  for (const { name, ...options } of QUEUE_DEFINITIONS) {
    const existing = await boss.getQueue(name);
    if (existing) await boss.updateQueue(name, options);
    else await boss.createQueue(name, options);
  }
  await boss.stop({ graceful: false });
}
