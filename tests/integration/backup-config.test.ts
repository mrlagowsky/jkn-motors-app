import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { Client } from "pg";
import { PgBoss } from "pg-boss";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TZ } from "@/lib/calendar";
import { closeDb, db } from "@/server/db/client";
import { auditLog } from "@/server/db/schema";
import { env } from "@/server/env";
import { BOSS_SCHEMA, stopProducer } from "@/server/jobs/boss";
import { QUEUES } from "@/server/jobs/queues";
import { syncBackupSchedule } from "@/server/jobs/schedule";
import { createBackup, findPgTool, mirrorBackup } from "@/server/system/backup";
import { backupConfig, saveBackupConfig, type BackupConfigInput } from "@/server/system/backup-config";
import { getSystemState, setSystemState } from "@/server/system/state";
import { backupOverview, openBackupDownload, requestAppRestart, RESTART_REASON, systemStatus } from "@/server/system/status";
import { restartFile, statusFile, writeRunFile, type SupervisorStatus } from "@/server/system/supervisor-control";
import { actorFor, createStaff, resetDb } from "../helpers/db";

// Before any app module reads env(): temp folders for STORAGE_DIR and the .env backup defaults,
// so nothing here touches the app's own storage/ or backups/.
const tmp = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const p = await import("node:path");
  const root = fs.mkdtempSync(p.join(os.tmpdir(), "jkn-backup-it-"));
  const storage = p.join(root, "storage");
  fs.mkdirSync(p.join(storage, "media"), { recursive: true });
  fs.writeFileSync(p.join(storage, "media", "photo.jpg"), "not really a photo");
  const saved = { STORAGE_DIR: process.env.STORAGE_DIR, BACKUP_DIR: process.env.BACKUP_DIR, BACKUP_KEEP: process.env.BACKUP_KEEP, BACKUP_DAILY_AT: process.env.BACKUP_DAILY_AT, JKN_RUN_DIR: process.env.JKN_RUN_DIR };
  process.env.STORAGE_DIR = storage;
  process.env.BACKUP_DIR = p.join(root, "env-backups");
  process.env.BACKUP_KEEP = "7";
  process.env.BACKUP_DAILY_AT = "02:30";
  process.env.JKN_RUN_DIR = p.join(root, "run");
  return { root, storage, saved };
});

let n = 0;
/** A fresh folder under the test's temp root. */
const folder = (name: string) => path.join(tmp.root, `${name}-${++n}`);
const MINUTES_AGO = (m: number) => new Date(Date.now() - m * 60_000);

beforeEach(async () => {
  await resetDb();
});
afterAll(async () => {
  await stopProducer();
  await closeDb();
  for (const [k, v] of Object.entries(tmp.saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tmp.root, { recursive: true, force: true });
});

async function admin(email = "admin@t.test") {
  return actorFor(await createStaff({ email, role: "admin" }));
}

function input(over: Partial<BackupConfigInput> = {}): BackupConfigInput {
  return { dir: folder("main"), keep: 5, dailyAt: "03:45", mirrorDir: null, mirrorKeep: 10, ...over };
}

const issuesOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (err) {
    return ((err as { details?: { issues?: { field: string; code: string }[] } }).details?.issues ?? []).map((i) => `${i.field}:${i.code}`);
  }
  throw new Error("expected a validation error");
};

describe("backup config: .env first, then the panel", () => {
  it("resolves to .env until the first save, then the saved config wins", async () => {
    const before = await backupConfig();
    expect(before).toMatchObject({ source: "env", dir: path.resolve(env().BACKUP_DIR), keep: 7, dailyAt: "02:30", mirrorDir: null });

    const a = await admin();
    const wanted = input({ mirrorDir: folder("mirror"), mirrorKeep: 3 });
    const saved = await saveBackupConfig(a, wanted);
    expect(saved).toMatchObject({ source: "panel", dir: wanted.dir, keep: 5, dailyAt: "03:45", mirrorDir: wanted.mirrorDir, mirrorKeep: 3, updatedBy: a.user.id });
    expect(await backupConfig()).toEqual(saved);

    // db:restore reads it over its own pg connection.
    const client = new Client({ connectionString: env().DATABASE_URL });
    await client.connect();
    try {
      expect(await backupConfig(client)).toEqual(saved);
    } finally {
      await client.end();
    }
  });

  it("only an admin, and only with 2FA confirmed recently; nothing is saved otherwise", async () => {
    const employee = actorFor(await createStaff({ email: "e@t.test" }));
    const a = await createStaff({ email: "a@t.test", role: "admin" });
    await expect(saveBackupConfig(employee, input())).rejects.toMatchObject({ code: "forbidden" });
    await expect(saveBackupConfig(actorFor(a, { mfaAt: MINUTES_AGO(60) }), input())).rejects.toMatchObject({ code: "step_up_required" });
    await expect(saveBackupConfig(actorFor(a, { mfaAt: null }), input())).rejects.toMatchObject({ code: "step_up_required" });
    expect((await backupConfig()).source).toBe("env");
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "backup_config"))).toHaveLength(0);
  });

  it("validates: full paths outside the app and STORAGE_DIR, two folders, limits, time, writable", async () => {
    const a = await admin();
    expect(await issuesOf(saveBackupConfig(a, input({ dir: "backups" })))).toEqual(["dir:not_absolute"]);
    expect(await issuesOf(saveBackupConfig(a, input({ dir: path.join(process.cwd(), "backups") })))).toEqual(["dir:inside_app"]);
    expect(await issuesOf(saveBackupConfig(a, input({ dir: path.join(tmp.storage, "kopie") })))).toEqual(["dir:inside_storage"]);
    const same = folder("same");
    expect(await issuesOf(saveBackupConfig(a, input({ dir: same, mirrorDir: same })))).toEqual(["mirrorDir:same_as_main"]);
    expect(await issuesOf(saveBackupConfig(a, input({ keep: 0, mirrorDir: folder("m"), mirrorKeep: 366, dailyAt: "24:00" })))).toEqual([
      "keep:keep_range",
      "mirrorKeep:keep_range",
      "dailyAt:time_invalid",
    ]);
    // A folder that can't be created: its parent is a file.
    const file = path.join(tmp.root, `a-file-${++n}.txt`);
    writeFileSync(file, "x");
    expect(await issuesOf(saveBackupConfig(a, input({ dir: path.join(file, "kopie") })))).toEqual(["dir:not_writable"]);
    expect(await issuesOf(saveBackupConfig(a, input({ mirrorDir: path.join(file, "kopie") })))).toEqual(["mirrorDir:not_writable"]);
    expect((await backupConfig()).source).toBe("env");
  });

  it("creates both folders, leaves no test file behind and audits before/after in the same save", async () => {
    const a = await admin();
    const wanted = input({ mirrorDir: folder("mirror") });
    await saveBackupConfig(a, wanted);
    for (const dir of [wanted.dir, wanted.mirrorDir!]) {
      expect(existsSync(dir)).toBe(true);
      expect(readdirSync(dir)).toEqual([]);
    }
    const [row] = await db.select().from(auditLog).where(and(eq(auditLog.entity, "system"), eq(auditLog.action, "backup_config")));
    expect(row).toMatchObject({ actorId: a.user.id, entityId: "backup.config" });
    expect(row.before).toMatchObject({ source: "env", dir: path.resolve(env().BACKUP_DIR), keep: 7, dailyAt: "02:30", mirrorDir: null });
    expect(row.after).toEqual({ dir: wanted.dir, keep: 5, dailyAt: "03:45", mirrorDir: wanted.mirrorDir, mirrorKeep: 10 });

    // Turning the second copy off again.
    await saveBackupConfig(a, { ...wanted, mirrorDir: null, dailyAt: "off" });
    expect(await backupConfig()).toMatchObject({ mirrorDir: null, dailyAt: "off" });
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "backup_config"))).toHaveLength(2);
  });
});

describe("the worker's backup schedule follows the panel", () => {
  it("reschedules only when the time changed, and unschedules on off (fake scheduler)", async () => {
    const calls: unknown[][] = [];
    const boss = {
      schedule: async (...args: unknown[]) => void calls.push(["schedule", ...args]),
      unschedule: async (...args: unknown[]) => void calls.push(["unschedule", ...args]),
    } as unknown as Parameters<typeof syncBackupSchedule>[0];

    expect(await syncBackupSchedule(boss, "02:30")).toBe("02:30");
    expect(calls).toEqual([]);

    const a = await admin();
    await saveBackupConfig(a, input({ dailyAt: "03:45" }));
    expect(await syncBackupSchedule(boss, "02:30")).toBe("03:45");
    expect(calls).toEqual([["schedule", QUEUES.systemBackup, "45 3 * * *", { reason: "scheduled" }, { tz: TZ, missed: "once" }]]);
    expect(await syncBackupSchedule(boss, "03:45")).toBe("03:45");
    expect(calls).toHaveLength(1);

    await saveBackupConfig(a, input({ dailyAt: "off" }));
    expect(await syncBackupSchedule(boss, "03:45")).toBe("off");
    expect(calls[1]).toEqual(["unschedule", QUEUES.systemBackup]);
  });

  it("writes the pg-boss schedule row", async () => {
    const boss = new PgBoss({ connectionString: env().DATABASE_URL, schema: BOSS_SCHEMA, supervise: false, schedule: false, migrate: false });
    boss.on("error", () => undefined);
    await boss.start();
    try {
      await saveBackupConfig(await admin(), input({ dailyAt: "04:10" }));
      await syncBackupSchedule(boss, null);
      const [row] = await boss.getSchedules(QUEUES.systemBackup);
      expect(row).toMatchObject({ name: QUEUES.systemBackup, cron: "10 4 * * *", timezone: TZ });
      await saveBackupConfig(await admin("a2@t.test"), input({ dailyAt: "off" }));
      await syncBackupSchedule(boss, "04:10");
      expect(await boss.getSchedules(QUEUES.systemBackup)).toEqual([]);
    } finally {
      await boss.unschedule(QUEUES.systemBackup).catch(() => undefined);
      await boss.stop({ graceful: false });
    }
  });
});

describe("second copy (Kopia dodatkowa)", () => {
  const backup = (dir: string, name: string, content = "archive") => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, name), content);
    return path.join(dir, name);
  };

  it("copies the archive, keeps the newest `keep` there and never touches other files", async () => {
    const main = folder("main");
    const mirror = folder("mirror");
    const archive = backup(main, "jkn-backup-2026-11-19_0230.tar.gz", "the newest archive");
    for (const day of ["15", "16", "17"]) backup(mirror, `jkn-backup-2026-11-${day}_0230.tar.gz`);
    backup(mirror, "notatki.txt", "keep me");
    // A copy cut off by a power cut two days ago, and one still being written by someone else.
    const stale = backup(mirror, "jkn-backup-2026-11-17_0230.tar.gz.partial");
    const old = new Date(Date.now() - 48 * 3_600_000);
    utimesSync(stale, old, old);
    backup(mirror, "jkn-backup-2026-11-18_0230.tar.gz.partial");

    const result = await mirrorBackup(archive, mirror, 2);
    expect(result).toEqual({ ok: true, dir: mirror, file: "jkn-backup-2026-11-19_0230.tar.gz", error: null });
    expect(readdirSync(mirror).sort()).toEqual([
      "jkn-backup-2026-11-17_0230.tar.gz",
      "jkn-backup-2026-11-18_0230.tar.gz.partial",
      "jkn-backup-2026-11-19_0230.tar.gz",
      "notatki.txt",
    ]);
    expect(readFileSync(path.join(mirror, "jkn-backup-2026-11-19_0230.tar.gz"), "utf8")).toBe("the newest archive");
    // The original stays where it was.
    expect(existsSync(archive)).toBe(true);
  });

  it("reports a failure instead of throwing", async () => {
    const archive = backup(folder("main"), "jkn-backup-2026-11-19_0230.tar.gz");
    const file = path.join(tmp.root, `a-file-${++n}.txt`);
    writeFileSync(file, "x");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await mirrorBackup(archive, path.join(file, "mirror"), 2);
    error.mockRestore();
    expect(result).toMatchObject({ ok: false, dir: path.join(file, "mirror"), file: null });
    expect(result.error).toBeTruthy();
  });
});

describe("Kopie zapasowe: overview and download", () => {
  async function setUp() {
    const a = await admin();
    const config = await saveBackupConfig(a, input({ mirrorDir: folder("mirror") }));
    writeFileSync(path.join(config.dir, "jkn-backup-2026-11-18_0230.tar.gz"), "older");
    writeFileSync(path.join(config.dir, "jkn-backup-2026-11-19_0230.tar.gz"), "newest backup");
    writeFileSync(path.join(config.dir, "notatki.txt"), "not a backup");
    mkdirSync(path.join(config.dir, "jkn-backup-2026-11-20_0230.tar.gz"));
    writeFileSync(path.join(config.mirrorDir!, "jkn-backup-2026-11-19_0230.tar.gz"), "newest backup");
    return { a, config };
  }

  it("lists both folders, newest first, with free space", async () => {
    const { a, config } = await setUp();
    const o = await backupOverview(a);
    expect(o.config).toEqual(config);
    expect(o.updatedByName).toBe("Test Pracownik");
    expect(o.main).toMatchObject({ dir: config.dir, readable: true });
    expect(o.main.files.map((f) => f.file)).toEqual(["jkn-backup-2026-11-19_0230.tar.gz", "jkn-backup-2026-11-18_0230.tar.gz"]);
    expect(o.main.files[0].bytes).toBe("newest backup".length);
    expect(o.main.disk?.freeBytes).toBeGreaterThan(0);
    expect(o.mirror?.files.map((f) => f.file)).toEqual(["jkn-backup-2026-11-19_0230.tar.gz"]);
    await expect(backupOverview(actorFor(await createStaff({ email: "e@t.test" })))).rejects.toMatchObject({ code: "forbidden" });
  });

  it("downloads exactly a backup in the chosen folder, after 2FA, and audits it", async () => {
    const { a, config } = await setUp();
    const file = "jkn-backup-2026-11-19_0230.tar.gz";
    expect(await openBackupDownload(a, { file, copy: "main" })).toEqual({ path: path.join(config.dir, file), file, bytes: "newest backup".length });
    expect(await openBackupDownload(a, { file, copy: "mirror" })).toMatchObject({ path: path.join(config.mirrorDir!, file) });
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "backup_downloaded"));
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({ actorId: a.user.id, entity: "system", entityId: file });
    expect(audits.map((r) => (r.after as { copy: string }).copy).sort()).toEqual(["main", "mirror"]);

    for (const bad of ["../jkn-backup-2026-11-19_0230.tar.gz", "notatki.txt", "..\\..\\.env", `${file}/../notatki.txt`, "jkn-backup-2026-11-20_0230.tar.gz", "jkn-backup-2026-11-21_0230.tar.gz", ""]) {
      await expect(openBackupDownload(a, { file: bad, copy: "main" }), bad).rejects.toMatchObject({ code: "not_found" });
    }
    // In the mirror only the newest one exists.
    await expect(openBackupDownload(a, { file: "jkn-backup-2026-11-18_0230.tar.gz", copy: "mirror" })).rejects.toMatchObject({ code: "not_found" });

    await expect(openBackupDownload(actorFor(await createStaff({ email: "e@t.test" })), { file, copy: "main" })).rejects.toMatchObject({ code: "forbidden" });
    const staleAdmin = actorFor(await createStaff({ email: "a2@t.test", role: "admin" }), { mfaAt: MINUTES_AGO(60) });
    await expect(openBackupDownload(staleAdmin, { file, copy: "main" })).rejects.toMatchObject({ code: "step_up_required" });
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "backup_downloaded"))).toHaveLength(2);
  });
});

describe("Stan systemu reads the resolved config", () => {
  it("shows the panel's folder and time, warns about a failed second copy, keeps /api/health as it was", async () => {
    const a = await admin();
    const config = await saveBackupConfig(a, input({ mirrorDir: folder("mirror"), dailyAt: "01:15" }));
    await setSystemState("backup.last", {
      at: new Date().toISOString(),
      ok: true,
      reason: "scheduled",
      file: "jkn-backup-2026-11-19_0115.tar.gz",
      bytes: 10,
      durationMs: 5,
      error: null,
      mirror: { ok: false, dir: config.mirrorDir!, file: null, error: "network path not found" },
    });
    const s = await systemStatus(a);
    expect(s.backup).toMatchObject({ dir: config.dir, dailyAt: "01:15", keep: 5, problem: null, mirror: { level: "warning", problem: "failed" }, level: "warning" });
    expect(s.backup.verdict.level).toBe("ok");
    expect(s.config.problems.map((p) => p.code)).not.toContain("backup_dir_relative");
  });
});

describe("Uruchom ponownie aplikację", () => {
  const supervisor = (): SupervisorStatus => {
    const at = new Date().toISOString();
    const child = { pid: 1, state: "ready" as const, since: at, restarts: 0 };
    return { pid: process.pid, version: "1.0.0", startedAt: at, updatedAt: at, state: "running", detail: null, port: 3000, internalPort: 3001, web: child, worker: child, lastRestartAt: null, lastRestartReason: null };
  };
  beforeEach(() => {
    rmSync(statusFile(), { force: true });
    rmSync(restartFile(), { force: true });
  });

  it("without a supervisor: refused, nothing written, nothing audited", async () => {
    const a = await admin();
    await expect(requestAppRestart(a)).rejects.toMatchObject({ code: "invalid_state" });
    expect(existsSync(restartFile())).toBe(false);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "restart_requested"))).toHaveLength(0);
  });

  it("admin with fresh 2FA: asks the supervisor and audits it", async () => {
    writeRunFile(statusFile(), supervisor());
    const employee = actorFor(await createStaff({ email: "e@t.test" }));
    await expect(requestAppRestart(employee)).rejects.toMatchObject({ code: "forbidden" });
    const staleAdmin = actorFor(await createStaff({ email: "a2@t.test", role: "admin" }), { mfaAt: MINUTES_AGO(60) });
    await expect(requestAppRestart(staleAdmin)).rejects.toMatchObject({ code: "step_up_required" });
    expect(existsSync(restartFile())).toBe(false);

    const a = await admin();
    await requestAppRestart(a);
    expect(JSON.parse(readFileSync(restartFile(), "utf8"))).toMatchObject({ reason: RESTART_REASON, by: a.user.id });
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "restart_requested"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: a.user.id, entity: "system", entityId: "app" });
  });
});

// A real pg_dump + tar run, when PostgreSQL's programs are on this computer.
const pgDump = (() => {
  try {
    return findPgTool("pg_dump");
  } catch {
    return null;
  }
})();

describe.skipIf(!pgDump)("a real backup into the panel's folders", () => {
  it("writes the archive, its second copy, prunes both to the panel's numbers and records the result", { timeout: 180_000 }, async () => {
    const a = await admin();
    const config = await saveBackupConfig(a, input({ keep: 1, mirrorDir: folder("mirror"), mirrorKeep: 1 }));
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const first = await createBackup({ reason: "cli" });
      expect(first).toMatchObject({ ok: true, error: null, mirror: { ok: true, dir: config.mirrorDir, file: first.file } });
      expect(readdirSync(config.dir)).toEqual([first.file]);
      expect(readdirSync(config.mirrorDir!)).toEqual([first.file]);
      expect(await getSystemState("backup.last")).toMatchObject({ ok: true, file: first.file, mirror: { ok: true } });

      const second = await createBackup({ reason: "cli" });
      expect(second.ok).toBe(true);
      expect(second.file).not.toBe(first.file);
      expect(readdirSync(config.dir)).toEqual([second.file]);
      expect(readdirSync(config.mirrorDir!)).toEqual([second.file]);
    } finally {
      log.mockRestore();
    }
  });
});
