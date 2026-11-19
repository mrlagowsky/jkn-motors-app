import { and, count, eq, isNull, sql } from "drizzle-orm";
import { recordAudit } from "../audit/log";
import { assertAdmin, assertRecentMfa, assertStaff, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db, getPool } from "../db/client";
import { mediaAssets, outboundMessages, users } from "../db/schema";
import { configProblems, env, isLive, type ConfigProblem } from "../env";
import { DomainError } from "../errors";
import { enqueue, getProducer } from "../jobs/boss";
import { QUEUES } from "../jobs/queues";
import { lastJobRuns, lastSuccessfulRun } from "../jobs/runs";
import { overdueMessages } from "../jobs/sweep";
import { storageDisk } from "../media/cleanup";
import { storageRoot } from "../media/storage";
import { channelLive, type Channel } from "../messaging/channels";
import { getSettings } from "../settings/service";
import { diskSpace, findBackupFile, listBackups, type BackupFile, type DiskSpace } from "./backup";
import { backupConfig, sameDisk, withTimeout } from "./backup-config";
import { APP_VERSION, workerHeartbeat } from "./heartbeat";
import { checkKey } from "./keycheck";
import { migrationStatus } from "./migrations";
import { getSystemState, type BackupLast } from "./state";
import { readSupervisorStatus, requestRestart, supervisorAlive } from "./supervisor-control";

/**
 * Panel techniczny (admin: Stan and Kopie zapasowe), the staff home banner
 * and /api/health: is the worker alive, can messages leave, is there a recent
 * backup, is the configuration safe, is the supervisor running. Thresholds
 * are here; the screens only translate the codes.
 */

export type Level = "ok" | "warning" | "error";

/** A queued message overdue this long is a warning (the worker may be down or a provider failing)… */
export const MESSAGE_OVERDUE_WARN_MINUTES = 10;
/** …and this long, an error. */
export const MESSAGE_OVERDUE_ERROR_MINUTES = 60;
/** The last good backup older than this is a warning (a nightly run was missed)… */
export const BACKUP_WARN_HOURS = 26;
/** …and older than this, an error. */
export const BACKUP_STALE_HOURS = 48;
/** The daily reminder run (job_runs "reminders.daily") older than this did not run (spec §14). */
export const DAILY_RUN_STALE_HOURS = 26;
/** A photo or video still "processing" after this long is stuck. */
export const MEDIA_STUCK_MINUTES = 30;
const GB = 1024 ** 3;
export const DISK_FREE_ERROR_BYTES = 2 * GB;
export const DISK_FREE_WARN_BYTES = 10 * GB;

const worst = (...levels: Level[]): Level => (levels.includes("error") ? "error" : levels.includes("warning") ? "warning" : "ok");
const hoursSince = (at: Date, iso: string) => (at.getTime() - new Date(iso).getTime()) / 3_600_000;

export type BackupProblem = "missing" | "failed" | "stale" | "late";

/** Verdict on the latest backup: none, failed, more than 48 h old (errors), or a missed night (warning). */
export function backupVerdict(last: BackupLast | null, at: Date): { level: Level; problem: BackupProblem | null; ageHours: number | null } {
  if (!last) return { level: "error", problem: "missing", ageHours: null };
  const ageHours = Math.max(0, hoursSince(at, last.at));
  if (!last.ok) return { level: "error", problem: "failed", ageHours };
  if (ageHours > BACKUP_STALE_HOURS) return { level: "error", problem: "stale", ageHours };
  if (ageHours > BACKUP_WARN_HOURS) return { level: "warning", problem: "late", ageHours };
  return { level: "ok", problem: null, ageHours };
}

/**
 * Verdict on the second copy of the latest backup: a warning when it failed
 * (the backup itself is fine), nothing to say when it is off, the backup
 * failed (that is the error) or the result predates second copies.
 */
export function mirrorVerdict(last: BackupLast | null): { level: Level; problem: "failed" | null } {
  if (!last?.ok || !last.mirror || last.mirror.ok) return { level: "ok", problem: null };
  return { level: "warning", problem: "failed" };
}

/** The supervisor (npm run serve, src/server/system/supervisor-control.ts) as Panel techniczny shows it. */
export function supervisorView(live = isLive()) {
  const status = readSupervisorStatus();
  const alive = supervisorAlive(status);
  const unplannedRestarts = alive ? status.web.restarts + status.worker.restarts : 0;
  let level: Level;
  if (!alive) {
    // In a live install the app should always run under the supervisor: without it nothing restarts it.
    level = live ? "warning" : "ok";
  } else if (status.state === "blocked") {
    level = "error";
  } else if (status.state !== "running" || status.web.state === "crashed" || status.worker.state === "crashed" || unplannedRestarts > 0) {
    level = "warning";
  } else {
    level = "ok";
  }
  return { alive, status: alive ? status : null, unplannedRestarts, level };
}

export type SupervisorView = ReturnType<typeof supervisorView>;

/** Free space on the storage disk: below 2 GB an error, below 10 GB (or 10 %) a warning. */
export function diskLevel(disk: { freeBytes: number; totalBytes: number } | null): Level {
  if (!disk) return "warning";
  if (disk.freeBytes < DISK_FREE_ERROR_BYTES) return "error";
  if (disk.freeBytes < DISK_FREE_WARN_BYTES || disk.freeBytes < disk.totalBytes * 0.1) return "warning";
  return "ok";
}

/** Migrations this program ships against those the database applied (null when it can't be read). */
async function migrations() {
  try {
    const m = await migrationStatus(getPool());
    const level: Level = m.pending.length > 0 || m.issues.some((i) => i.level === "error") ? "error" : m.issues.length > 0 ? "warning" : "ok";
    return { current: m.current?.tag ?? null, pending: m.pending.map((p) => p.tag), issues: m.issues, level };
  } catch (err) {
    console.error("[status] migrations not readable", err);
    return null;
  }
}

function channelView(channel: Channel) {
  const e = env();
  const provider = channel === "sms" ? e.SMS_PROVIDER : channel === "email" ? e.EMAIL_PROVIDER : e.PUSH_PROVIDER;
  const live = channelLive(channel);
  const testMode = channel === "sms" && e.SMS_PROVIDER === "smsapi" && e.SMSAPI_TEST === "on";
  const fake = provider === "fake" || (channel === "push" && (!e.VAPID_PUBLIC_KEY || !e.VAPID_PRIVATE_KEY));
  // Push is optional (it needs the customer to turn it on); SMS and e-mail carry sign-in codes.
  const level: Level = !live ? (channel === "push" ? "warning" : "error") : testMode ? "warning" : "ok";
  return { channel, provider, live, fake, testMode, level, from: channel === "email" ? (e.EMAIL_FROM ?? null) : null };
}

/** Everything Stan systemu shows. Admins only. */
export async function systemStatus(actor: Actor) {
  assertAdmin(actor);
  const at = now();
  const e = env();

  const [heartbeat, backupLast, backupSettings, key, schema, pg, overdue, failed, media, jobs, measured, disk] = await Promise.all([
    workerHeartbeat(),
    getSystemState("backup.last"),
    backupConfig(),
    checkKey().catch(() => "missing" as const),
    migrations(),
    db.execute<{ version: string; size: string | number }>(
      sql`select current_setting('server_version') as version, pg_database_size(current_database()) as size`,
    ),
    overdueMessages(MESSAGE_OVERDUE_WARN_MINUTES),
    db.select({ n: count() }).from(outboundMessages).where(and(eq(outboundMessages.status, "failed"), isNull(outboundMessages.handledAt))),
    db
      .select({
        failed7d: sql<number>`count(*) filter (where ${mediaAssets.status} = 'failed' and ${mediaAssets.updatedAt} >= ${new Date(at.getTime() - 7 * 86_400_000)})::int`,
        stuck: sql<number>`count(*) filter (where ${mediaAssets.status} = 'processing' and ${mediaAssets.updatedAt} < ${new Date(at.getTime() - MEDIA_STUCK_MINUTES * 60_000)})::int`,
      })
      .from(mediaAssets)
      .where(sql`${mediaAssets.status} in ('failed', 'processing')`),
    lastJobRuns(),
    lastSuccessfulRun(QUEUES.maintenance),
    storageDisk(),
  ]);

  const worker = { ...heartbeat, level: (heartbeat.alive ? "ok" : "error") as Level };

  const channels = (["sms", "email", "push"] as const).map(channelView);
  const overdueLevel: Level =
    overdue.oldest && at.getTime() - overdue.oldest.getTime() > MESSAGE_OVERDUE_ERROR_MINUTES * 60_000 ? "error" : overdue.count > 0 ? "warning" : "ok";
  const messagesLevel = worst(...channels.map((c) => c.level), overdueLevel, (failed[0]?.n ?? 0) > 0 ? "warning" : "ok");

  const verdict = backupVerdict(backupLast, at);
  const mirror = mirrorVerdict(backupLast);
  const backup = {
    last: backupLast,
    ...verdict,
    /** The latest backup alone; `level` below also counts its second copy. */
    verdict,
    mirror,
    config: backupSettings,
    dir: backupSettings.dir,
    dailyAt: backupSettings.dailyAt,
    keep: backupSettings.keep,
    level: worst(verdict.level, mirror.level),
  };
  const supervisor = supervisorView();

  const database = {
    postgres: pg.rows[0]?.version ?? null,
    sizeBytes: pg.rows[0] ? Number(pg.rows[0].size) : null,
    migrations: schema,
    keyCheck: key,
    level: worst(schema?.level ?? "warning", key === "mismatch" ? "error" : key === "missing" ? "warning" : "ok"),
  };

  const storage = {
    root: storageRoot(),
    disk,
    usedBytes: measured?.stats.storageBytes ?? null,
    measuredAt: measured?.startedAt ?? null,
    level: diskLevel(disk),
  };

  const reminderRun = jobs.find((j) => j.name === QUEUES.remindersDaily) ?? null;
  const dailyRunLate = !reminderRun || at.getTime() - reminderRun.startedAt.getTime() > DAILY_RUN_STALE_HOURS * 3_600_000;
  const jobsView = {
    runs: jobs,
    dailyRunLate,
    level: worst(jobs.some((j) => j.error) ? "warning" : "ok", dailyRunLate && heartbeat.heartbeat ? "warning" : "ok"),
  };

  const mediaView = {
    failed7d: media[0]?.failed7d ?? 0,
    stuck: media[0]?.stuck ?? 0,
    // Without FFmpeg videos are kept as uploaded (they may not play everywhere).
    ffmpeg: heartbeat.heartbeat?.ffmpeg ?? null,
    level: worst((media[0]?.stuck ?? 0) > 0 ? "error" : "ok", (media[0]?.failed7d ?? 0) > 0 || heartbeat.heartbeat?.ffmpeg === false ? "warning" : "ok"),
  };

  // A folder saved in the panel is always a full path: BACKUP_DIR in .env no longer applies.
  const config: ConfigProblem[] = configProblems().filter((p) => !(p.code === "backup_dir_relative" && backupSettings.source === "panel"));
  const configLevel = worst(...config.map((p) => p.level));

  return {
    at,
    live: isLive(),
    demo: e.DEMO_MODE === "on",
    versions: { app: APP_VERSION, worker: heartbeat.heartbeat?.version ?? null, node: process.version, postgres: database.postgres },
    supervisor,
    worker,
    messages: {
      channels,
      overdue,
      overdueLevel,
      failedUnhandled: failed[0]?.n ?? 0,
      level: messagesLevel,
    },
    backup,
    database,
    storage,
    media: mediaView,
    jobs: jobsView,
    config: { problems: config, level: configLevel },
    level: worst(supervisor.level, worker.level, messagesLevel, backup.level, database.level, storage.level, mediaView.level, jobsView.level, configLevel),
  };
}

export type SystemStatus = Awaited<ReturnType<typeof systemStatus>>;

/**
 * The staff home banner. Everyone learns that messages may not go out (the
 * worker is down, or SMS / e-mail isn't connected); admins also see
 * configuration errors and backup problems, with a link to Stan systemu.
 */
export async function systemAlerts(actor: Actor) {
  assertStaff(actor);
  const heartbeat = await workerHeartbeat();
  const workerDown = !heartbeat.alive;
  const smsOff = !channelLive("sms");
  const emailOff = !channelLive("email");
  const messagesBlocked = smsOff || emailOff;
  if (actor.user.role !== "admin") return { workerDown, messagesBlocked, admin: null };
  const backup = backupVerdict(await getSystemState("backup.last"), now());
  return {
    workerDown,
    messagesBlocked,
    admin: {
      smsOff,
      emailOff,
      configErrors: configProblems().filter((p) => p.level === "error").length,
      backup: backup.level === "error" ? backup.problem : null,
    },
  };
}

export type HealthProblem = "database" | "worker_down" | "messages_overdue" | "queue_unavailable" | "backup_missing" | "backup_failed" | "backup_stale";

/**
 * /api/health for an uptime monitor: no personal data, only verdicts and
 * ages. "ok" when the database answers, the worker wrote a heartbeat in the
 * last 5 minutes, no message waits more than 10 minutes past its send time,
 * the job queue starts and the last backup is good and under 48 hours old.
 */
export async function healthCheck() {
  const at = now();
  try {
    await db.execute(sql`select 1`);
  } catch {
    return { ok: false, problems: ["database"] as HealthProblem[], checks: {} };
  }
  const [heartbeat, overdue, last, queue] = await Promise.all([
    workerHeartbeat(),
    overdueMessages(MESSAGE_OVERDUE_WARN_MINUTES),
    getSystemState("backup.last"),
    Promise.race([
      getProducer().then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000).unref()),
    ]).catch(() => false),
  ]);
  const backup = backupVerdict(last, at);
  const problems: HealthProblem[] = [];
  if (!heartbeat.alive) problems.push("worker_down");
  if (overdue.count > 0) problems.push("messages_overdue");
  if (!queue) problems.push("queue_unavailable");
  if (backup.level === "error" && backup.problem) problems.push(`backup_${backup.problem}` as HealthProblem);
  return {
    ok: problems.length === 0,
    problems,
    checks: {
      workerHeartbeatAgeSeconds: heartbeat.ageMs === null ? null : Math.round(heartbeat.ageMs / 1000),
      oldestOverdueMessageAgeSeconds: overdue.oldest ? Math.round((at.getTime() - overdue.oldest.getTime()) / 1000) : null,
      lastBackupAgeHours: backup.ageHours === null ? null : Math.round(backup.ageHours * 10) / 10,
    },
  };
}

/**
 * "Zrób kopię teraz": queue a backup for the worker. False when one is
 * already waiting or running (the queue keeps one at a time).
 */
export async function requestBackup(actor: Actor): Promise<boolean> {
  assertAdmin(actor);
  return db.transaction(async (tx) => {
    const id = await enqueue(QUEUES.systemBackup, { reason: "manual" }, { tx });
    if (id) await recordAudit(tx, auditContext(actor), { entity: "system", entityId: id, action: "backup_requested" });
    return id !== null;
  });
}

/** A backup folder that doesn't answer in this long (USB disk unplugged, NAS off) is shown as unreadable instead of holding up the page. */
export const FOLDER_READ_TIMEOUT_MS = 5_000;

export type BackupFolderView = {
  dir: string;
  /** False: the folder could not be read (no access, unplugged, not answering). */
  readable: boolean;
  files: BackupFile[];
  disk: DiskSpace | null;
};

async function folderView(dir: string): Promise<BackupFolderView> {
  const unreadable = { readable: false, files: [] as BackupFile[] };
  const [listing, disk] = await Promise.all([
    withTimeout(
      listBackups(dir).then((files) => ({ readable: true, files })),
      FOLDER_READ_TIMEOUT_MS,
      unreadable,
    ).catch((err: unknown) => {
      console.warn(`[backup] cannot read ${dir}: ${err instanceof Error ? err.message : String(err)}`);
      return unreadable;
    }),
    withTimeout(diskSpace(dir), FOLDER_READ_TIMEOUT_MS, null),
  ]);
  return { dir, ...listing, disk };
}

/** Everything Panel techniczny → Kopie zapasowe shows. Admins only. */
export async function backupOverview(actor: Actor) {
  assertAdmin(actor);
  const at = now();
  const config = await backupConfig();
  const [last, main, mirror, heartbeat, editor] = await Promise.all([
    getSystemState("backup.last"),
    folderView(config.dir),
    config.mirrorDir ? folderView(config.mirrorDir) : Promise.resolve(null),
    workerHeartbeat(),
    config.updatedBy
      ? db.select({ firstName: users.firstName, lastName: users.lastName }).from(users).where(eq(users.id, config.updatedBy)).limit(1)
      : Promise.resolve([]),
  ]);
  const verdict = backupVerdict(last, at);
  const mirrorResult = mirrorVerdict(last);
  return {
    at,
    config,
    updatedByName: editor[0] ? `${editor[0].firstName} ${editor[0].lastName}`.trim() : null,
    /** The second copy sits on the same disk as the backups: no protection from a dead disk. */
    mirrorSameDisk: config.mirrorDir ? sameDisk(config.dir, config.mirrorDir) : false,
    last,
    verdict,
    mirrorVerdict: mirrorResult,
    level: worst(verdict.level, mirrorResult.level),
    main,
    mirror,
    workerAlive: heartbeat.alive,
  };
}

export type BackupOverview = Awaited<ReturnType<typeof backupOverview>>;

/**
 * "Pobierz": one backup file for download (admin, 2FA confirmed recently),
 * from the backup folder or the second copy. The name must be exactly a
 * backup file name in that folder; anything else is not found. Audited.
 */
export async function openBackupDownload(actor: Actor, input: { file: string; copy: "main" | "mirror" }): Promise<{ path: string; file: string; bytes: number }> {
  assertAdmin(actor);
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);
  const config = await backupConfig();
  const folder = input.copy === "mirror" ? config.mirrorDir : config.dir;
  const found = folder ? await findBackupFile(folder, input.file) : null;
  if (!found) throw new DomainError("not_found");
  // A full copy of every customer's data leaving the server.
  await recordAudit(db, auditContext(actor), {
    entity: "system",
    entityId: input.file,
    action: "backup_downloaded",
    after: { file: input.file, copy: input.copy, folder, bytes: found.bytes },
  });
  return { path: found.path, file: input.file, bytes: found.bytes };
}

/** The supervisor alone, for the restart confirmation. Admins only. */
export function appServerStatus(actor: Actor): SupervisorView {
  assertAdmin(actor);
  return supervisorView();
}

/** What the supervisor logs as the reason (plain English, like its other reasons). */
export const RESTART_REASON = "restart requested in the admin panel";

/**
 * "Uruchom ponownie aplikację" (admin, 2FA confirmed recently): ask the
 * supervisor to restart the web app and the worker. Audited; "invalid_state"
 * when no supervisor runs (npm run dev, a demo started by hand) — nothing is
 * written then.
 */
export async function requestAppRestart(actor: Actor): Promise<void> {
  assertAdmin(actor);
  const { stepUpMinutes } = await getSettings("auth");
  assertRecentMfa(actor, stepUpMinutes);
  await db.transaction(async (tx) => {
    await recordAudit(tx, auditContext(actor), { entity: "system", entityId: "app", action: "restart_requested" });
    // Last, so a failed audit never leaves a request behind; without a supervisor the audit row rolls back.
    if (!requestRestart(RESTART_REASON, actor.user.id)) throw new DomainError("invalid_state");
  });
}
