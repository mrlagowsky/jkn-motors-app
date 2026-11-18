import { sql } from "drizzle-orm";
import { fromDrizzle, PgBoss, type SendOptions } from "pg-boss";
import type { Tx } from "../db/client";
import { env } from "../env";
import { queueDefinitions, type JobPayloads, type QueueName } from "./queues";

export const BOSS_SCHEMA = "pgboss";

const g = globalThis as unknown as { __jknBoss?: Promise<PgBoss>; __jknBossInstance?: PgBoss };

/**
 * Send-only pg-boss instance for the web process. It does not run maintenance,
 * schedules or migrations: the worker and `npm run db:migrate` own those.
 *
 * A failed start (PostgreSQL restarting, the job schema not installed yet) is
 * not kept: the next enqueue starts it again instead of failing every request
 * until the web server is restarted.
 */
export function getProducer(): Promise<PgBoss> {
  if (!g.__jknBoss) {
    if (!g.__jknBossInstance) {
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
      g.__jknBossInstance = boss;
    }
    // pg-boss allows start() again on the same instance after a failure.
    const started = g.__jknBossInstance.start({ attempts: 3 });
    g.__jknBoss = started;
    started.catch((err) => {
      console.error("[pg-boss producer] start failed, will retry on the next enqueue:", err instanceof Error ? err.message : err);
      if (g.__jknBoss === started) g.__jknBoss = undefined;
    });
  }
  return g.__jknBoss;
}

export async function stopProducer() {
  const boss = g.__jknBossInstance;
  g.__jknBoss = undefined;
  g.__jknBossInstance = undefined;
  if (boss) await boss.stop({ graceful: false, close: true });
}

/** The queue(s) whose payload type is T: an explicit `enqueue<Payload>(…)` must name one of them. */
type QueueFor<T> = { [Q in QueueName]: JobPayloads[Q] extends T ? Q : never }[QueueName];

/**
 * Enqueue a job. Pass `tx` to enqueue inside a Drizzle transaction, so the job
 * exists only if the transaction commits (no lost or phantom sends). The
 * payload must match the queue (src/server/jobs/queues.ts JobPayloads).
 * Resolves to the job id, or null when the queue's policy dropped it as a duplicate.
 */
export async function enqueue<T extends JobPayloads[Q], Q extends QueueName = QueueFor<T>>(
  queue: Q,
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
  await declareQueues(boss);
  await boss.stop({ graceful: false });
}

/** Create missing queues and bring existing ones to their current definition. */
export async function declareQueues(boss: PgBoss, opts: { createOnly?: boolean } = {}) {
  for (const { name, ...definition } of queueDefinitions()) {
    if (!(await boss.getQueue(name))) {
      await boss.createQueue(name, definition);
    } else if (!opts.createOnly) {
      // A queue's policy and partitioning are fixed when it is created.
      const { policy: _policy, partition: _partition, ...options } = definition;
      await boss.updateQueue(name, options);
    }
  }
}
