import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describe as describeStatus,
  formatStatus,
  healthVerdict,
  localHost,
  maintenanceReached,
  restartActedOn,
  supervisorReady,
} from "../../scripts/lib/control-helpers";
import { applyEnvFile, readEnvFile } from "../../scripts/lib/env-file";
import { Supervisor, WORKER_READY_MESSAGE, type ChildEvents, type ChildHandle, type ChildName, type PreflightResult } from "../../scripts/lib/supervisor";
import {
  readSupervisorStatus,
  requestRestart,
  restartFile,
  setMaintenance,
  supervisorAlive,
  writeRunFile,
  type SupervisorStatus,
} from "@/server/system/supervisor-control";

/**
 * The supervisor's state machine (scripts/lib/supervisor.ts) with fake
 * children and a throwaway run/ folder, plus the pure helpers of serve.ts and
 * `npm run control`.
 */

const FAST = {
  pollMs: 10,
  statusWriteMs: 50,
  readyPollMs: 5,
  stopGraceMs: 300,
  startingGraceMs: 100,
  killWaitMs: 300,
  backoffStartMs: 20,
  backoffMaxMs: 200,
  stableAfterMs: 10_000,
  slowReadyMs: 10_000,
};

let pid = 50_000;

class FakeChild implements ChildHandle {
  readonly pid = pid++;
  alive = true;
  shutdowns = 0;
  kills = 0;
  constructor(
    readonly name: ChildName,
    private readonly events: ChildEvents,
    private readonly ignoreShutdown: boolean,
  ) {}
  shutdown() {
    this.shutdowns += 1;
    if (!this.ignoreShutdown) setTimeout(() => this.exit(0, null), 5);
  }
  kill() {
    this.kills += 1;
    setTimeout(() => this.exit(null, "SIGKILL"), 1);
  }
  exit(code: number | null, signal: string | null) {
    if (!this.alive) return;
    this.alive = false;
    this.events.onExit(code, signal);
  }
}

function harness() {
  const h = {
    children: [] as FakeChild[],
    preflight: { ok: true, internalPort: 3999, version: "9.9.9" } as PreflightResult,
    preflightCalls: 0,
    webAnswers: true,
    workerSaysReady: true,
    ignoreShutdown: new Set<ChildName>(),
    logs: [] as string[],
    latest: (name: ChildName) => h.children.filter((c) => c.name === name).at(-1),
    supervisor: null as unknown as Supervisor,
  };
  h.supervisor = new Supervisor(
    {
      preflight: async () => {
        h.preflightCalls += 1;
        return h.preflight;
      },
      spawn: (name, _port, events) => {
        const child = new FakeChild(name, events, h.ignoreShutdown.has(name));
        h.children.push(child);
        if (name === "worker" && h.workerSaysReady) setTimeout(() => child.alive && events.onMessage(WORKER_READY_MESSAGE), 5);
        return child;
      },
      probeWeb: async () => h.webAnswers,
      log: (line) => h.logs.push(line),
    },
    { port: 3998, internalPort: 3001, version: "1.0.0", timings: FAST },
  );
  return h;
}

const wait = (check: () => void) => vi.waitFor(check, { timeout: 3_000, interval: 10 });

let runDir = "";
let current: ReturnType<typeof harness> | null = null;

beforeEach(() => {
  runDir = mkdtempSync(path.join(tmpdir(), "jkn-run-"));
  process.env.JKN_RUN_DIR = runDir;
});

afterEach(async () => {
  await current?.supervisor.stop("test end");
  current = null;
  delete process.env.JKN_RUN_DIR;
  rmSync(runDir, { recursive: true, force: true });
});

function start() {
  current = harness();
  current.supervisor.start();
  return current;
}

describe("Supervisor", () => {
  it("starts web and worker after a good preflight and reports it in run/status.json", async () => {
    const h = start();
    await wait(() => expect(h.supervisor.gate()).toEqual({ open: true, state: "running" }));
    await wait(() => expect(readSupervisorStatus()?.worker.state).toBe("ready"));
    const status = readSupervisorStatus()!;
    expect(status).toMatchObject({
      pid: process.pid,
      version: "9.9.9",
      state: "running",
      detail: null,
      port: 3998,
      internalPort: 3999,
      web: { state: "ready", pid: h.latest("web")!.pid, restarts: 0 },
      worker: { state: "ready", pid: h.latest("worker")!.pid, restarts: 0 },
      lastRestartAt: null,
    });
    expect(supervisorAlive(status)).toBe(true);
  });

  it("keeps the gate closed until the web server answers", async () => {
    const h = harness();
    current = h;
    h.webAnswers = false;
    h.supervisor.start();
    await wait(() => expect(h.supervisor.state).toBe("running"));
    expect(h.supervisor.gate()).toEqual({ open: false, state: "starting" });
    h.webAnswers = true;
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
  });

  it("stays up when the app can't start, says why, and starts once the problem is gone", async () => {
    const h = harness();
    current = h;
    h.preflight = { ok: false, state: "blocked", detail: "The database needs 1 migration(s).", retryMs: 30 };
    h.supervisor.start();
    await wait(() => expect(readSupervisorStatus()?.state).toBe("blocked"));
    expect(readSupervisorStatus()?.detail).toBe("The database needs 1 migration(s).");
    expect(h.supervisor.gate()).toEqual({ open: false, state: "blocked" });
    expect(h.children).toHaveLength(0);
    await wait(() => expect(h.preflightCalls).toBeGreaterThanOrEqual(3));
    h.preflight = { ok: true, internalPort: 3999, version: "9.9.9" };
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
  });

  it("checks again at once when a restart is requested while blocked", async () => {
    const h = harness();
    current = h;
    h.preflight = { ok: false, state: "waiting_db", detail: "The database doesn't answer yet.", retryMs: 60_000 };
    h.supervisor.start();
    await wait(() => expect(h.supervisor.state).toBe("waiting_db"));
    expect(h.preflightCalls).toBe(1);
    h.preflight = { ok: true, internalPort: 3999, version: "9.9.9" };
    expect(requestRestart(".env fixed", "admin")).toBe(true);
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
    expect(h.preflightCalls).toBe(2);
    expect(existsSync(restartFile())).toBe(false);
    expect(h.supervisor.snapshot().lastRestartReason).toBe(".env fixed (admin)");
  });

  it("maintenance flag: stops both and shows the maintenance page; removing it starts them again", async () => {
    const h = start();
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
    const [web, worker] = [h.latest("web")!, h.latest("worker")!];
    setMaintenance(true, "update to 1.1", "Kuba");
    await wait(() => expect(maintenanceReached(readSupervisorStatus(), true)).toBe(true));
    expect(h.supervisor.gate()).toEqual({ open: false, state: "maintenance" });
    expect(readSupervisorStatus()?.detail).toBe("Maintenance mode: update to 1.1, by Kuba.");
    expect(web.shutdowns).toBe(1);
    expect(worker.shutdowns).toBe(1);
    expect(web.alive || worker.alive).toBe(false);
    const callsBefore = h.preflightCalls;

    setMaintenance(false);
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
    expect(h.preflightCalls).toBe(callsBefore + 1);
    expect(h.latest("web")!.pid).not.toBe(web.pid);
    expect(h.supervisor.snapshot().web.restarts).toBe(0);
  });

  it("restart request: both stop and start again, the request is deleted and the restart recorded", async () => {
    const h = start();
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
    const web = h.latest("web")!;
    const requestedAt = Date.now();
    expect(requestRestart("new version", "Kuba")).toBe(true);
    await wait(() => expect(h.latest("web")!.pid).not.toBe(web.pid));
    await wait(() => expect(supervisorReady(readSupervisorStatus(), true)).toBe(true));
    const status = readSupervisorStatus()!;
    expect(restartActedOn(status, requestedAt)).toBe(true);
    expect(status.lastRestartReason).toBe("new version (Kuba)");
    expect(existsSync(restartFile())).toBe(false);
    expect(web.shutdowns).toBe(1);
    expect(web.kills).toBe(0);
    expect(h.logs.some((l) => l.startsWith("restart requested (new version, by Kuba)"))).toBe(true);
  });

  it("starts a crashed child again, counting the restarts", async () => {
    const h = start();
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
    const first = h.latest("web")!;
    first.exit(1, null);
    expect(h.supervisor.snapshot().web.state).toBe("crashed");
    expect(h.supervisor.gate()).toEqual({ open: false, state: "starting" });
    await wait(() => expect(h.latest("web")!.pid).not.toBe(first.pid));
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
    h.latest("web")!.exit(1, null);
    await wait(() => expect(h.supervisor.snapshot().web).toMatchObject({ state: "ready", restarts: 2 }));
    expect(h.supervisor.snapshot().worker.restarts).toBe(0);
  });

  it("ends a child that ignores the stop message after the grace period", async () => {
    const h = harness();
    current = h;
    h.ignoreShutdown.add("worker");
    h.supervisor.start();
    await wait(() => expect(h.supervisor.snapshot().worker.state).toBe("ready"));
    const worker = h.latest("worker")!;
    await h.supervisor.stop("test");
    expect(worker.shutdowns).toBe(1);
    expect(worker.kills).toBe(1);
    expect(h.supervisor.snapshot()).toMatchObject({ state: "stopping", web: { state: "stopped", pid: null }, worker: { state: "stopped", pid: null } });
    expect(readSupervisorStatus()?.state).toBe("stopping");
    expect(h.supervisor.gate().open).toBe(false);
  });

  it("drops a restart request left over from before it started", async () => {
    writeRunFile(restartFile(), { at: new Date(0).toISOString(), reason: "old", by: null });
    const h = start();
    await wait(() => expect(h.supervisor.gate().open).toBe(true));
    expect(existsSync(restartFile())).toBe(false);
    expect(h.supervisor.snapshot().lastRestartAt).toBeNull();
    expect(h.children.filter((c) => c.name === "web")).toHaveLength(1);
  });

  it("stays in maintenance mode when the flag is there at start (it survives a reboot)", async () => {
    setMaintenance(true, "update", null);
    const h = start();
    await wait(() => expect(readSupervisorStatus()?.state).toBe("maintenance"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.children).toHaveLength(0);
    expect(h.preflightCalls).toBe(0);
  });
});

describe("applyEnvFile (serve.ts re-reads .env before every start)", () => {
  it("takes the file's values, removes keys the file dropped, and never overrides the starting environment", () => {
    // The supervisor's own environment (NODE_ENV is forced to production there).
    const base = { NODE_ENV: "production", PORT: "3210", KEEP: "x" } as const;
    const target: NodeJS.ProcessEnv = { ...base };
    let keys = applyEnvFile({ target, base, previous: new Set(), values: { NODE_ENV: "development", PORT: "3000", APP_URL: "https://a.test", SMS_PROVIDER: "fake" } });
    expect(target).toEqual({ ...base, APP_URL: "https://a.test", SMS_PROVIDER: "fake" });
    expect([...keys].sort()).toEqual(["APP_URL", "SMS_PROVIDER"]);

    keys = applyEnvFile({ target, base, previous: keys, values: { APP_URL: "https://b.test" } });
    expect(target).toEqual({ ...base, APP_URL: "https://b.test" });
    expect([...keys]).toEqual(["APP_URL"]);

    // No .env any more: what came from it goes, the rest stays.
    applyEnvFile({ target, base, previous: keys, values: null });
    expect(target).toEqual(base);
  });

  it("reads .env with Node's parser and returns null without a file", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jkn-env-"));
    try {
      const file = path.join(dir, ".env");
      expect(readEnvFile(file)).toBeNull();
      writeFileSync(file, '# comment\nAPP_URL=https://app.jknmotors.test\nSTORAGE_DIR="C:\\JKN\\dane"\nEMPTY=\n');
      expect(readEnvFile(file)).toEqual({ APP_URL: "https://app.jknmotors.test", STORAGE_DIR: "C:\\JKN\\dane", EMPTY: "" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("npm run control helpers", () => {
  const status = (over: Partial<SupervisorStatus> = {}): SupervisorStatus => ({
    pid: process.pid,
    version: "1.0.0",
    startedAt: "2026-11-19T08:00:00.000Z",
    updatedAt: new Date().toISOString(),
    state: "running",
    detail: null,
    port: 3000,
    internalPort: 3001,
    web: { pid: 11, state: "ready", since: "2026-11-19T08:00:05.000Z", restarts: 0 },
    worker: { pid: 12, state: "ready", since: "2026-11-19T08:00:03.000Z", restarts: 1 },
    lastRestartAt: null,
    lastRestartReason: null,
    ...over,
  });

  it("counts the app as up when the web server answered /api/health and reached the database", () => {
    expect(healthVerdict({ status: 200, body: '{"status":"ok","problems":[]}' })).toEqual({ ready: true, note: null });
    // Right after a start the worker has no fresh heartbeat yet; a new install has no backup yet.
    expect(healthVerdict({ status: 503, body: '{"status":"error","problems":["worker_down","backup_missing"]}' })).toEqual({
      ready: true,
      note: "health problems: worker_down, backup_missing (see Stan systemu)",
    });
    expect(healthVerdict({ status: 503, body: '{"status":"error","problems":["database"]}' }).ready).toBe(false);
    expect(healthVerdict({ status: 503, body: '{"status":"maintenance","state":"restarting"}' })).toEqual({ ready: false, note: "maintenance answer (restarting)" });
    expect(healthVerdict({ status: 502, body: "<html>" }).ready).toBe(false);
    expect(healthVerdict(null).ready).toBe(false);
  });

  it("knows where this computer reaches the public port", () => {
    expect(localHost(undefined)).toBe("127.0.0.1");
    expect(localHost("0.0.0.0")).toBe("127.0.0.1");
    expect(localHost("::")).toBe("127.0.0.1");
    expect(localHost("192.168.1.10")).toBe("192.168.1.10");
    expect(localHost("[::1]")).toBe("::1");
  });

  it("tells the steps of a restart and of maintenance mode apart", () => {
    expect(supervisorReady(status(), true)).toBe(true);
    expect(supervisorReady(status(), false)).toBe(false);
    expect(supervisorReady(status({ web: { pid: 11, state: "starting", since: "", restarts: 0 } }), true)).toBe(false);
    expect(restartActedOn(status({ lastRestartAt: "2026-11-19T10:00:00.000Z" }), Date.parse("2026-11-19T09:59:59.000Z"))).toBe(true);
    expect(restartActedOn(status({ lastRestartAt: "2026-11-19T10:00:00.000Z" }), Date.parse("2026-11-19T10:00:01.000Z"))).toBe(false);
    const stopped = { pid: null, state: "stopped" as const, since: "", restarts: 0 };
    expect(maintenanceReached(status({ state: "maintenance", web: stopped, worker: stopped }), true)).toBe(true);
    expect(maintenanceReached(status({ state: "maintenance" }), true)).toBe(false);
  });

  it("prints a readable status", () => {
    const text = formatStatus(status({ lastRestartAt: "2026-11-19T10:00:00.000Z", lastRestartReason: "update (Kuba)" }), true);
    expect(text).toContain("JKN Motors server: RUNNING");
    expect(text).toContain("public port 3000, web server on 127.0.0.1:3001");
    expect(text).toContain("update (Kuba)");
    expect(formatStatus(null, false)).toContain("NOT RUNNING");
    expect(formatStatus(status(), false)).toContain("NOT RUNNING (last seen");
    expect(describeStatus(status({ state: "blocked", detail: "No production build." }), true)).toBe("blocked: No production build. (web ready, worker ready)");
    // Plain ASCII: the console of the Windows restart shortcut may not show UTF-8.
    expect(/^[\x20-\x7e\n]*$/.test(text)).toBe(true);
  });
});
