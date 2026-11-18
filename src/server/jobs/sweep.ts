import { and, eq, lt, sql } from "drizzle-orm";
import type { PgBoss, SendOptions } from "pg-boss";
import { nextAllowedSendTime } from "@/lib/calendar";
import { refreshCampaignStatus } from "../campaigns/send";
import { now } from "../clock";
import { db } from "../db/client";
import { mediaAssets, outboundMessages } from "../db/schema";
import { getSettings } from "../settings/service";
import { BOSS_SCHEMA } from "./boss";
import { QUEUES, type JobPayloads, type QueueName } from "./queues";

/** A queued message this long past its send time with no job is stuck. */
export const STUCK_MESSAGE_MINUTES = 15;
/** Older than this, a stuck message is no longer worth sending late. */
export const STALE_MESSAGE_HOURS = 48;
/** A photo or video "processing" this long with no job is stuck. */
export const STUCK_MEDIA_MINUTES = 60;

/** No job of `queue` waiting, retrying or running whose payload names `id`. */
function noLiveJob(queue: QueueName, field: string, id: unknown) {
  return sql`not exists (
    select 1 from ${sql.identifier(BOSS_SCHEMA)}.job j
    where j.name = ${queue} and j.state in ('created', 'retry', 'active') and j.data ->> ${field} = (${id})::text
  )`;
}

/**
 * Outgoing messages and media processing exist as pg-boss jobs as well as
 * rows. A job can be lost (a restore without the pgboss schema, a job that
 * expired while the worker was down past its retries), leaving the row
 * "queued" or "processing" forever. This finds such rows and hands them to the
 * worker again. Late messages wait for the quiet-hours window; a sign-in code
 * is never sent late, and a message more than two days late is not sent:
 * marketing is cancelled, an operational message is marked failed so staff
 * see it in "Do kontaktu → Problemy".
 */
export async function recoverStuckWork(boss: Pick<PgBoss, "send">) {
  const at = now();
  const send = <Q extends QueueName>(queue: Q, data: JobPayloads[Q], options: SendOptions) => boss.send(queue, data, options);
  const stats = { requeuedMessages: 0, staleMessages: 0, requeuedMedia: 0 };

  const due = sql`coalesce(${outboundMessages.sendAfter}, ${outboundMessages.createdAt})`;
  const messages = await db
    .select({ id: outboundMessages.id, templateKey: outboundMessages.templateKey, kind: outboundMessages.kind, campaignId: outboundMessages.campaignId, due: sql<Date | string>`${due}` })
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.status, "queued"),
        sql`${due} < ${new Date(at.getTime() - STUCK_MESSAGE_MINUTES * 60_000)}`,
        noLiveJob(QUEUES.outboundSend, "outboundMessageId", outboundMessages.id),
      ),
    )
    .limit(500);

  const staleBefore = at.getTime() - STALE_MESSAGE_HOURS * 3_600_000;
  const quiet = await getSettings("quietHours");
  const campaigns = new Set<string>();
  for (const m of messages) {
    const stale = m.templateKey === "sign_in_code" || new Date(m.due).getTime() < staleBefore;
    if (!stale) {
      await send(QUEUES.outboundSend, { outboundMessageId: m.id }, { startAfter: nextAllowedSendTime(at, quiet) });
      stats.requeuedMessages++;
      continue;
    }
    const status = m.templateKey === "sign_in_code" || m.kind === "marketing" ? ("cancelled" as const) : ("failed" as const);
    const [updated] = await db
      .update(outboundMessages)
      .set({ status, error: "stale" })
      .where(and(eq(outboundMessages.id, m.id), eq(outboundMessages.status, "queued")))
      .returning({ id: outboundMessages.id });
    if (!updated) continue;
    stats.staleMessages++;
    if (m.campaignId) campaigns.add(m.campaignId);
  }
  for (const id of campaigns) await refreshCampaignStatus(id);

  const media = await db
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.status, "processing"),
        lt(mediaAssets.updatedAt, new Date(at.getTime() - STUCK_MEDIA_MINUTES * 60_000)),
        noLiveJob(QUEUES.mediaProcess, "assetId", mediaAssets.id),
      ),
    )
    .limit(200);
  for (const a of media) {
    await send(QUEUES.mediaProcess, { assetId: a.id }, { singletonKey: a.id });
    stats.requeuedMedia++;
  }
  return stats;
}

/** How many queued messages are overdue, and since when the oldest (Stan systemu, /api/health). */
export async function overdueMessages(olderThanMinutes: number) {
  const due = sql`coalesce(${outboundMessages.sendAfter}, ${outboundMessages.createdAt})`;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int`, oldest: sql<Date | string | null>`min(${due})` })
    .from(outboundMessages)
    .where(and(eq(outboundMessages.status, "queued"), sql`${due} < ${new Date(now().getTime() - olderThanMinutes * 60_000)}`));
  return { count: row?.n ?? 0, oldest: row?.oldest ? new Date(row.oldest) : null };
}
