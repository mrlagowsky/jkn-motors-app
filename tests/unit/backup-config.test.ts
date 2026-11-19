import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/server/env";
import { backupFilePath, backupsToDelete, parseBackupName } from "@/server/system/backup";
import {
  BACKUP_KEEP_MAX,
  checkBackupConfig,
  envBackupConfig,
  isAbsoluteFolder,
  isInsideFolder,
  resolveBackupConfig,
  sameDisk,
  withTimeout,
  type BackupConfigInput,
} from "@/server/system/backup-config";
import type { BackupLast } from "@/server/system/state";
import { mirrorVerdict, supervisorView } from "@/server/system/status";
import { statusFile, writeRunFile, type SupervisorStatus } from "@/server/system/supervisor-control";

describe("backup folder paths", () => {
  it("accepts only full paths: a drive letter or a UNC share on Windows, / elsewhere", () => {
    for (const p of ["D:\\JKN\\kopie", "d:/JKN/kopie", "C:\\", "\\\\NAS\\kopie", "\\\\192.168.1.10\\kopie\\jkn", "//NAS/kopie"]) {
      expect(isAbsoluteFolder(p, "win32"), p).toBe(true);
    }
    for (const p of ["", "kopie", ".\\kopie", "..\\kopie", "D:kopie", "\\kopie", "/kopie", "\\\\NAS", "\\\\NAS\\", "\\\\?\\C:\\kopie", "\\\\.\\pipe\\x", "Z"]) {
      expect(isAbsoluteFolder(p, "win32"), p).toBe(false);
    }
    expect(isAbsoluteFolder("/srv/kopie", "linux")).toBe(true);
    expect(isAbsoluteFolder("srv/kopie", "linux")).toBe(false);
    expect(isAbsoluteFolder("./kopie", "linux")).toBe(false);
  });

  it("tells a folder inside another apart from a neighbour with the same prefix (Windows ignores letter case)", () => {
    expect(isInsideFolder("C:\\JKN\\app\\backups", "C:\\JKN\\app", "win32")).toBe(true);
    expect(isInsideFolder("c:/jkn/APP/", "C:\\JKN\\app", "win32")).toBe(true);
    expect(isInsideFolder("C:\\JKN\\app\\..\\app\\x", "C:\\JKN\\app", "win32")).toBe(true);
    expect(isInsideFolder("C:\\JKN\\app-backups", "C:\\JKN\\app", "win32")).toBe(false);
    expect(isInsideFolder("C:\\JKN", "C:\\JKN\\app", "win32")).toBe(false);
    expect(isInsideFolder("D:\\kopie", "D:\\", "win32")).toBe(true);
    expect(isInsideFolder("\\\\NAS\\kopie\\jkn", "\\\\nas\\KOPIE", "win32")).toBe(true);
    expect(isInsideFolder("/srv/App/x", "/srv/app", "linux")).toBe(false);
    expect(isInsideFolder("/srv/app/x", "/srv/app", "linux")).toBe(true);
  });

  it("knows when the second copy is on the same disk (Windows only)", () => {
    expect(sameDisk("D:\\JKN\\kopie", "d:\\inne", "win32")).toBe(true);
    expect(sameDisk("D:\\JKN\\kopie", "E:\\JKN-kopie", "win32")).toBe(false);
    expect(sameDisk("\\\\NAS\\kopie\\a", "\\\\nas\\kopie\\b", "win32")).toBe(true);
    expect(sameDisk("\\\\NAS\\kopie", "D:\\kopie", "win32")).toBe(false);
    expect(sameDisk("/srv/a", "/srv/b", "linux")).toBe(false);
  });
});

describe("checkBackupConfig (no disk access)", () => {
  const folders = { appDir: "C:\\JKN\\app", storageDir: "D:\\JKN\\dane\\storage" };
  const good: BackupConfigInput = { dir: "D:\\JKN\\kopie", keep: 14, dailyAt: "02:30", mirrorDir: "\\\\NAS\\kopie\\jkn", mirrorKeep: 30 };
  const issues = (input: Partial<BackupConfigInput>) => checkBackupConfig({ ...good, ...input }, folders, "win32").issues;

  it("passes a sensible config and normalises the folders", () => {
    const { value, issues: none } = checkBackupConfig({ ...good, dir: " d:/JKN/kopie/ ", mirrorDir: "E:/JKN-kopie" }, folders, "win32");
    expect(none).toEqual([]);
    expect(value).toEqual({ dir: "d:\\JKN\\kopie", keep: 14, dailyAt: "02:30", mirrorDir: "E:\\JKN-kopie", mirrorKeep: 30 });
    expect(checkBackupConfig({ ...good, dailyAt: "off", mirrorDir: null }, folders, "win32").issues).toEqual([]);
  });

  it("rejects relative paths and folders inside the app or STORAGE_DIR", () => {
    expect(issues({ dir: "" })).toEqual([{ field: "dir", code: "required" }]);
    expect(issues({ dir: "backups" })).toEqual([{ field: "dir", code: "not_absolute" }]);
    expect(issues({ dir: "Z:kopie" })).toEqual([{ field: "dir", code: "not_absolute" }]);
    expect(issues({ dir: "C:\\JKN\\app\\backups" })).toEqual([{ field: "dir", code: "inside_app" }]);
    expect(issues({ dir: "c:\\jkn\\APP" })).toEqual([{ field: "dir", code: "inside_app" }]);
    expect(issues({ dir: "D:\\JKN\\dane\\storage\\kopie" })).toEqual([{ field: "dir", code: "inside_storage" }]);
    expect(issues({ mirrorDir: "kopie2" })).toEqual([{ field: "mirrorDir", code: "not_absolute" }]);
    expect(issues({ mirrorDir: "C:\\JKN\\app\\x" })).toEqual([{ field: "mirrorDir", code: "inside_app" }]);
  });

  it("wants the second copy in another folder, not inside the main one or around it", () => {
    expect(issues({ mirrorDir: "D:\\JKN\\kopie" })).toEqual([{ field: "mirrorDir", code: "same_as_main" }]);
    expect(issues({ mirrorDir: "d:/jkn/kopie/druga" })).toEqual([{ field: "mirrorDir", code: "same_as_main" }]);
    expect(issues({ mirrorDir: "D:\\JKN" })).toEqual([{ field: "mirrorDir", code: "same_as_main" }]);
    expect(issues({ mirrorDir: "D:\\JKN\\kopie-2" })).toEqual([]);
  });

  it("keeps 1–365 backups and a time HH:MM or off", () => {
    for (const keep of [0, -1, 366, 1.5, Number.NaN]) expect(issues({ keep }), String(keep)).toEqual([{ field: "keep", code: "keep_range" }]);
    expect(issues({ keep: 1 })).toEqual([]);
    expect(issues({ keep: BACKUP_KEEP_MAX })).toEqual([]);
    expect(issues({ mirrorKeep: 0 })).toEqual([{ field: "mirrorKeep", code: "keep_range" }]);
    // Without a second copy its number is not checked (the field may be left as it was).
    expect(issues({ mirrorDir: null, mirrorKeep: Number.NaN })).toEqual([]);
    for (const dailyAt of ["24:00", "8:30", "02:60", "", "02:30:00", "wył"]) {
      expect(issues({ dailyAt }), dailyAt).toEqual([{ field: "dailyAt", code: "time_invalid" }]);
    }
  });
});

describe("resolveBackupConfig", () => {
  it("is .env until something is saved", () => {
    const e = env();
    expect(resolveBackupConfig(null)).toEqual({
      dir: path.resolve(e.BACKUP_DIR),
      keep: e.BACKUP_KEEP,
      dailyAt: e.BACKUP_DAILY_AT,
      mirrorDir: null,
      mirrorKeep: Math.min(e.BACKUP_KEEP, BACKUP_KEEP_MAX),
      source: "env",
      updatedAt: null,
      updatedBy: null,
    });
    expect(envBackupConfig().source).toBe("env");
  });

  it("is the saved row afterwards; a field that no longer validates falls back alone", () => {
    const abs = path.resolve("/kopie-test");
    const saved = { dir: abs, keep: 3, dailyAt: "off", mirrorDir: null, mirrorKeep: 9, updatedAt: "2026-11-19T10:00:00.000Z", updatedBy: "0b9c7f3e-5d1a-4c2e-9f6b-1a2b3c4d5e6f" };
    expect(resolveBackupConfig(saved)).toEqual({ ...saved, source: "panel" });
    expect(resolveBackupConfig({ ...saved, updatedBy: "not-a-user-id" }).updatedBy).toBeNull();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = resolveBackupConfig({ ...saved, keep: 0, dailyAt: "25:00", dir: "relative" });
    expect(broken).toMatchObject({ source: "panel", keep: env().BACKUP_KEEP, dailyAt: env().BACKUP_DAILY_AT, dir: path.resolve(env().BACKUP_DIR), mirrorKeep: 9 });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("backup file names from a request", () => {
  const folder = path.resolve("/kopie-test");

  it("resolve only to a backup directly in the folder", () => {
    expect(backupFilePath(folder, "jkn-backup-2026-11-19_0230.tar.gz")).toBe(path.join(folder, "jkn-backup-2026-11-19_0230.tar.gz"));
    expect(backupFilePath(folder, "jkn-backup-2026-11-19_0230-2.tar.gz")).toBe(path.join(folder, "jkn-backup-2026-11-19_0230-2.tar.gz"));
    for (const name of [
      "",
      ".env",
      "..",
      "../jkn-backup-2026-11-19_0230.tar.gz",
      "..\\jkn-backup-2026-11-19_0230.tar.gz",
      "jkn-backup-2026-11-19_0230.tar.gz/../../.env",
      "sub/jkn-backup-2026-11-19_0230.tar.gz",
      "C:\\Windows\\jkn-backup-2026-11-19_0230.tar.gz",
      "jkn-backup-2026-11-19_0230.tar.gz.partial",
      " jkn-backup-2026-11-19_0230.tar.gz",
      "jkn-backup-2026-11-19_0230.tar.gz\u0000",
      "jkn-before-restore-2026-11-19_0230.dump",
    ]) {
      expect(backupFilePath(folder, name), JSON.stringify(name)).toBeNull();
      expect(parseBackupName(name), JSON.stringify(name)).toBeNull();
    }
  });

  it("pruning keeps the newest and never touches other files", () => {
    const names = ["jkn-backup-2026-11-17_0230.tar.gz", "notes.txt", "jkn-backup-2026-11-19_0230.tar.gz", "jkn-backup-2026-11-19_0230-2.tar.gz", "jkn-backup-2026-11-18_0230.tar.gz.partial"];
    expect(backupsToDelete(names, 2)).toEqual(["jkn-backup-2026-11-17_0230.tar.gz"]);
    expect(backupsToDelete(names, 1)).toEqual(["jkn-backup-2026-11-19_0230.tar.gz", "jkn-backup-2026-11-17_0230.tar.gz"]);
  });
});

describe("mirrorVerdict", () => {
  const last = (mirror: BackupLast["mirror"], ok = true): BackupLast => ({ at: new Date().toISOString(), ok, reason: "scheduled", file: "f", bytes: 1, durationMs: 1, error: null, mirror });

  it("warns only when a good backup's second copy failed", () => {
    expect(mirrorVerdict(null)).toEqual({ level: "ok", problem: null });
    expect(mirrorVerdict(last(undefined))).toEqual({ level: "ok", problem: null });
    expect(mirrorVerdict(last(null))).toEqual({ level: "ok", problem: null });
    expect(mirrorVerdict(last({ ok: true, dir: "E:\\k", file: "f", error: null }))).toEqual({ level: "ok", problem: null });
    expect(mirrorVerdict(last({ ok: false, dir: "E:\\k", file: null, error: "ENOENT" }))).toEqual({ level: "warning", problem: "failed" });
    // The failed backup is the error; its second copy has nothing to add.
    expect(mirrorVerdict(last({ ok: false, dir: "E:\\k", file: null, error: "x" }, false))).toEqual({ level: "ok", problem: null });
  });
});

describe("supervisorView (run/status.json)", () => {
  const runDir = mkdtempSync(path.join(tmpdir(), "jkn-run-unit-"));
  const before = process.env.JKN_RUN_DIR;
  beforeEach(() => {
    process.env.JKN_RUN_DIR = runDir;
    rmSync(statusFile(), { force: true });
  });
  afterEach(() => {
    if (before === undefined) delete process.env.JKN_RUN_DIR;
    else process.env.JKN_RUN_DIR = before;
  });
  afterAll(() => rmSync(runDir, { recursive: true, force: true }));

  const status = (over: Partial<SupervisorStatus> = {}): SupervisorStatus => {
    const at = new Date().toISOString();
    const child = { pid: 1, state: "ready" as const, since: at, restarts: 0 };
    return {
      pid: process.pid,
      version: "1.0.0",
      startedAt: at,
      updatedAt: at,
      state: "running",
      detail: null,
      port: 3000,
      internalPort: 3001,
      web: child,
      worker: child,
      lastRestartAt: null,
      lastRestartReason: null,
      ...over,
    };
  };

  it("no supervisor: fine in development, a warning on a live install", () => {
    expect(supervisorView(false)).toMatchObject({ alive: false, status: null, level: "ok" });
    expect(supervisorView(true)).toMatchObject({ alive: false, status: null, level: "warning" });
    writeRunFile(statusFile(), status({ updatedAt: new Date(Date.now() - 60_000).toISOString() }));
    expect(supervisorView(true)).toMatchObject({ alive: false, level: "warning" });
  });

  it("running: ok; blocked: error; crashes since start: warning", () => {
    writeRunFile(statusFile(), status());
    expect(supervisorView(true)).toMatchObject({ alive: true, unplannedRestarts: 0, level: "ok" });
    writeRunFile(statusFile(), status({ state: "blocked", detail: "pending migrations" }));
    expect(supervisorView(true).level).toBe("error");
    writeRunFile(statusFile(), status({ worker: { pid: 2, state: "ready", since: new Date().toISOString(), restarts: 2 } }));
    expect(supervisorView(true)).toMatchObject({ unplannedRestarts: 2, level: "warning" });
  });
});

describe("withTimeout", () => {
  it("answers with the fallback when the work takes too long", async () => {
    expect(await withTimeout(new Promise(() => undefined), 10, "late")).toBe("late");
    expect(await withTimeout(Promise.resolve(1), 1_000, "late")).toBe(1);
  });
});
