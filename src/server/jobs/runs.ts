import { desc, eq, sql } from "drizzle-orm";
import { now } from "../clock";
import { db } from "../db/client";
import { jobRuns } from "../db/schema";

export type JobStats = Record<string, number>;

/** A run that did part of its work: what it managed is recorded with the error. */
export class PartialRunError extends Error {
  constructor(
    message: string,
    public stats: JobStats,
  ) {
    super(message);
  }
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 2000);

/**
 * Run a background task and record it in job_runs (start, finish, stats or
 * error), so Stan systemu shows when it last ran and whether it failed.
 */
export async function recordJobRun<T extends JobStats>(name: string, run: () => Promise<T>): Promise<T> {
  const [row] = await db.insert(jobRuns).values({ name, startedAt: now() }).returning({ id: jobRuns.id });
  try {
    const stats = await run();
    await db.update(jobRuns).set({ finishedAt: now(), stats }).where(eq(jobRuns.id, row.id));
    return stats;
  } catch (err) {
    const stats = err instanceof PartialRunError ? err.stats : {};
    await db.update(jobRuns).set({ finishedAt: now(), stats, error: errorText(err) }).where(eq(jobRuns.id, row.id));
    throw err;
  }
}

/** The latest run of every job name. */
export async function lastJobRuns() {
  return db
    .selectDistinctOn([jobRuns.name])
    .from(jobRuns)
    .orderBy(jobRuns.name, desc(jobRuns.startedAt));
}

/** The latest run of one job name that finished without an error. */
export async function lastSuccessfulRun(name: string) {
  const [row] = await db
    .select()
    .from(jobRuns)
    .where(sql`${jobRuns.name} = ${name} and ${jobRuns.finishedAt} is not null and ${jobRuns.error} is null`)
    .orderBy(desc(jobRuns.startedAt))
    .limit(1);
  return row ?? null;
}
