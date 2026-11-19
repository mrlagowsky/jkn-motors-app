/**
 * The state machine of the production supervisor (scripts/serve.ts), apart
 * from processes, ports and files on disk so the tests can drive it with fake
 * children. It implements the file contract of
 * src/server/system/supervisor-control.ts:
 *
 * - run/status.json is rewritten every STATUS_WRITE_MS and on every change;
 * - run/maintenance.flag present: web + worker are stopped ("maintenance");
 *   removed: the preflight runs again and they start;
 * - run/restart.request: "restarting", both stop gracefully, the request is
 *   deleted, the preflight runs again (so a fixed .env or a new build is
 *   picked up) and both start;
 * - a failed preflight (configuration, database, migrations, no build) keeps
 *   the supervisor alive in "blocked" / "waiting_db" and is retried.
 *
 * While the state isn't "running" with the web server "ready", the front proxy
 * answers with the maintenance page (gate()).
 */
import {
  clearRestartRequest,
  readMaintenance,
  readRestartRequest,
  statusFile,
  STATUS_WRITE_MS,
  writeRunFile,
  type ChildStatus,
  type RestartRequest,
  type SupervisorState,
  type SupervisorStatus,
} from "../../src/server/system/supervisor-control";

export type ChildName = "web" | "worker";

/** The worker says it is ready over IPC (src/worker/index.ts). */
export const WORKER_READY_MESSAGE = "jkn:ready";

/** A started child process, as the supervisor needs it: a ChildProcess in production, a fake in tests. */
export type ChildHandle = {
  readonly pid: number | null;
  /** Ask for a graceful stop (IPC "jkn:shutdown": Windows can't deliver SIGTERM). */
  shutdown(): void;
  /** Stop it now. */
  kill(): void;
};

export type ChildEvents = {
  onExit(code: number | null, signal: string | null): void;
  onMessage(message: unknown): void;
};

export type PreflightResult =
  | { ok: true; internalPort: number; version: string }
  | {
      ok: false;
      state: "blocked" | "waiting_db";
      /** Plain English: what is wrong and what to do. */
      detail: string;
      /** When to try again. */
      retryMs: number;
    };

export type SupervisorDeps = {
  /** Re-read .env and check everything the app needs before web + worker start. */
  preflight(): Promise<PreflightResult>;
  spawn(name: ChildName, internalPort: number, events: ChildEvents): ChildHandle;
  /** True once the web server answers GET /api/health/build with 200. */
  probeWeb(internalPort: number): Promise<boolean>;
  log(line: string): void;
};

export type SupervisorTimings = {
  /** How often the flag files are checked. */
  pollMs: number;
  statusWriteMs: number;
  /** How often a starting web server is asked whether it is ready. */
  readyPollMs: number;
  /** Grace for a ready child to finish its work (requests, jobs) when stopped. */
  stopGraceMs: number;
  /** Grace for a child that isn't ready yet: it has nothing to finish (and may not listen for the stop message yet). */
  startingGraceMs: number;
  /** After a kill, how long to wait for the exit. */
  killWaitMs: number;
  /** Pause before restarting a crashed child; doubles while it keeps crashing… */
  backoffStartMs: number;
  /** …up to this. */
  backoffMaxMs: number;
  /** A child that ran this long before crashing gets the short pause again. */
  stableAfterMs: number;
  /** Logged once when the web server hasn't become ready after this long. */
  slowReadyMs: number;
};

export const DEFAULT_TIMINGS: SupervisorTimings = {
  pollMs: 1_000,
  statusWriteMs: STATUS_WRITE_MS,
  readyPollMs: 500,
  stopGraceMs: 25_000,
  startingGraceMs: 3_000,
  killWaitMs: 5_000,
  backoffStartMs: 2_000,
  backoffMaxMs: 60_000,
  stableAfterMs: 5 * 60_000,
  slowReadyMs: 60_000,
};

type Run = {
  handle: ChildHandle | null;
  startedAt: number;
  exited: Promise<void>;
  markExited: () => void;
};

type Slot = {
  name: ChildName;
  status: ChildStatus;
  run: Run | null;
  /** False once a stop was asked for: an exit then isn't a crash. */
  wanted: boolean;
  delayMs: number;
  restartTimer: NodeJS.Timeout | null;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resolves true when `done` settles first, false after `ms`. */
async function within(done: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([done.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const by = (request: { by: string | null }) => (request.by ? `, by ${request.by}` : "");

export class Supervisor {
  state: SupervisorState = "starting";
  detail: string | null = null;
  readonly web: Slot;
  readonly worker: Slot;
  private readonly timings: SupervisorTimings;
  private readonly startedAt = new Date();
  private internalPort: number;
  private version: string;
  private lastRestartAt: string | null = null;
  private lastRestartReason: string | null = null;
  private nextPreflightAt = 0;
  private busy = false;
  private stopping = false;
  private loop: NodeJS.Timeout | null = null;
  private statusTimer: NodeJS.Timeout | null = null;
  private lastWriteError = 0;

  constructor(
    private readonly deps: SupervisorDeps,
    private readonly options: { port: number; internalPort: number; version: string; timings?: Partial<SupervisorTimings> },
  ) {
    this.timings = { ...DEFAULT_TIMINGS, ...options.timings };
    this.internalPort = options.internalPort;
    this.version = options.version;
    const since = this.startedAt.toISOString();
    const slot = (name: ChildName): Slot => ({
      name,
      status: { pid: null, state: "stopped", since, restarts: 0 },
      run: null,
      wanted: false,
      delayMs: this.timings.backoffStartMs,
      restartTimer: null,
    });
    this.web = slot("web");
    this.worker = slot("worker");
  }

  /** Begin: check the flags every pollMs, write status.json every statusWriteMs. */
  start() {
    // A restart asked of a supervisor that has since gone means nothing now: everything starts anyway.
    if (readRestartRequest()) {
      clearRestartRequest();
      this.deps.log("removed a restart request left over from before this start");
    }
    const flag = readMaintenance();
    if (flag) this.deps.log(`maintenance mode is on (${flag.reason}): web and worker stay stopped until it is switched off (npm run control -- maintenance off)`);
    this.writeStatus();
    this.loop = setInterval(() => void this.tick(), this.timings.pollMs);
    this.statusTimer = setInterval(() => this.writeStatus(), this.timings.statusWriteMs);
    void this.tick();
  }

  /** Stop web + worker and the loop; status "stopping" (the caller exits afterwards). */
  async stop(reason: string) {
    if (this.stopping) return;
    this.stopping = true;
    if (this.loop) clearInterval(this.loop);
    this.setState("stopping", null);
    this.deps.log(`${reason}: stopping web and worker…`);
    await this.stopChildren();
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.writeStatus();
  }

  /** For the front proxy: forward only while running with a ready web server. */
  gate(): { open: boolean; state: SupervisorState } {
    const open = this.state === "running" && this.web.status.state === "ready";
    return { open, state: this.state === "running" && !open ? "starting" : this.state };
  }

  currentInternalPort() {
    return this.internalPort;
  }

  snapshot(): SupervisorStatus {
    return {
      pid: process.pid,
      version: this.version,
      startedAt: this.startedAt.toISOString(),
      updatedAt: new Date().toISOString(),
      state: this.state,
      detail: this.detail,
      port: this.options.port,
      internalPort: this.internalPort,
      web: { ...this.web.status },
      worker: { ...this.worker.status },
      lastRestartAt: this.lastRestartAt,
      lastRestartReason: this.lastRestartReason,
    };
  }

  writeStatus() {
    try {
      writeRunFile(statusFile(), this.snapshot());
    } catch (err) {
      // Windows refuses to replace a file someone is reading at that moment: the next write follows within seconds.
      if (Date.now() - this.lastWriteError > 60_000) {
        this.lastWriteError = Date.now();
        this.deps.log(`run/status.json not written (${err instanceof Error ? err.message : err}); trying again`);
      }
    }
  }

  // ---- The loop ------------------------------------------------------------

  /** One pass over the flag files; never two at once. Public for the tests. */
  async tick() {
    if (this.busy || this.stopping) return;
    this.busy = true;
    try {
      await this.step();
    } catch (err) {
      this.deps.log(`supervisor error: ${err instanceof Error ? (err.stack ?? err.message) : err}`);
    } finally {
      this.busy = false;
    }
  }

  private async step() {
    const flag = readMaintenance();
    if (flag) {
      if (this.state !== "maintenance") {
        // The proxy shows the maintenance page from this moment; requests in flight finish.
        this.setState("maintenance", `Maintenance mode: ${flag.reason}${by(flag)}.`);
        this.deps.log(`maintenance mode on (${flag.reason}${by(flag)}): stopping web and worker`);
        await this.stopChildren();
        this.deps.log("maintenance mode: web and worker stopped");
      }
      if (readRestartRequest()) {
        clearRestartRequest();
        this.deps.log("restart request ignored: maintenance mode is on (the app starts when it is switched off)");
      }
      return;
    }
    if (this.state === "maintenance") {
      this.deps.log("maintenance mode off: starting");
      this.setState("starting", null);
      this.nextPreflightAt = 0;
    }

    const restart = readRestartRequest();
    if (this.state === "running") {
      if (restart) await this.restart(restart);
      return;
    }
    // starting / waiting_db / blocked: a restart request means "try again now".
    if (restart) {
      clearRestartRequest();
      this.recordRestart(restart);
      this.deps.log(`restart requested (${restart.reason}${by(restart)}): checking again now`);
      this.nextPreflightAt = 0;
    }
    if (Date.now() >= this.nextPreflightAt) await this.startApp();
  }

  private async restart(request: RestartRequest) {
    this.setState("restarting", null);
    this.recordRestart(request);
    this.deps.log(`restart requested (${request.reason}${by(request)}): stopping web and worker`);
    await this.stopChildren();
    clearRestartRequest();
    if (this.stopping) return;
    this.setState("starting", null);
    await this.startApp();
  }

  private recordRestart(request: RestartRequest) {
    this.lastRestartAt = new Date().toISOString();
    this.lastRestartReason = request.by ? `${request.reason} (${request.by})` : request.reason;
  }

  private async startApp() {
    const result = await this.deps.preflight();
    if (this.stopping) return;
    if (!result.ok) {
      if (result.state !== this.state || result.detail !== this.detail) {
        this.deps.log(`${result.state === "waiting_db" ? "waiting for the database" : "can't start the app"}: ${result.detail}`);
      }
      this.setState(result.state, result.detail);
      this.nextPreflightAt = Date.now() + result.retryMs;
      return;
    }
    // Switched on while the preflight ran: the next pass stops here instead.
    if (readMaintenance()) return;
    if (this.state === "blocked" || this.state === "waiting_db") this.deps.log("the problem is gone: starting");
    this.internalPort = result.internalPort;
    this.version = result.version;
    for (const slot of [this.web, this.worker]) {
      slot.wanted = true;
      slot.delayMs = this.timings.backoffStartMs;
      this.startChild(slot);
    }
    this.setState("running", null);
  }

  // ---- Children --------------------------------------------------------------

  private startChild(slot: Slot) {
    if (!slot.wanted || this.stopping) return;
    let markExited!: () => void;
    const exited = new Promise<void>((resolve) => {
      markExited = resolve;
    });
    const run: Run = { handle: null, startedAt: Date.now(), exited, markExited };
    slot.run = run;
    let handle: ChildHandle;
    try {
      handle = this.deps.spawn(slot.name, this.internalPort, {
        onExit: (code, signal) => this.childExited(slot, run, code, signal),
        onMessage: (message) => {
          if (slot.name === "worker" && message === WORKER_READY_MESSAGE && slot.run === run && slot.status.state === "starting") {
            this.setChild(slot, "ready");
            this.deps.log(`worker ready (${Math.round((Date.now() - run.startedAt) / 100) / 10} s)`);
          }
        },
      });
    } catch (err) {
      this.deps.log(`${slot.name} could not be started: ${err instanceof Error ? err.message : err}`);
      this.childExited(slot, run, null, null);
      return;
    }
    run.handle = handle;
    if (slot.run !== run) return; // exited during spawn
    this.setChild(slot, "starting", handle.pid);
    this.deps.log(`${slot.name} started (pid ${handle.pid ?? "?"})`);
    if (slot.name === "web") void this.watchWebReady(slot, run);
  }

  private async watchWebReady(slot: Slot, run: Run) {
    let warned = false;
    while (slot.run === run && slot.status.state === "starting" && !this.stopping) {
      const ok = await this.deps.probeWeb(this.internalPort).catch(() => false);
      if (slot.run !== run || slot.status.state !== "starting") return;
      if (ok) {
        this.setChild(slot, "ready");
        this.deps.log(`web ready (${Math.round((Date.now() - run.startedAt) / 100) / 10} s): passing requests through`);
        return;
      }
      if (!warned && Date.now() - run.startedAt > this.timings.slowReadyMs) {
        warned = true;
        this.deps.log(`web hasn't answered /api/health/build for ${Math.round(this.timings.slowReadyMs / 1000)} s; still waiting (see logs/web-*.log)`);
      }
      await sleep(this.timings.readyPollMs);
    }
  }

  private childExited(slot: Slot, run: Run, code: number | null, signal: string | null) {
    run.markExited();
    if (slot.run !== run) return;
    slot.run = null;
    if (!slot.wanted || this.stopping) {
      this.setChild(slot, "stopped", null);
      return;
    }
    // Not asked to stop: a crash. A child that ran for a while gets a quick restart; one that keeps dying waits longer.
    slot.status.restarts += 1;
    const ranLong = Date.now() - run.startedAt > this.timings.stableAfterMs;
    slot.delayMs = ranLong ? this.timings.backoffStartMs : Math.min(slot.delayMs * 2, this.timings.backoffMaxMs);
    this.setChild(slot, "crashed", null);
    this.deps.log(`${slot.name} stopped (${signal ?? `exit code ${code}`}); starting again in ${Math.round(slot.delayMs / 100) / 10} s`);
    slot.restartTimer = setTimeout(() => {
      slot.restartTimer = null;
      if (slot.wanted && this.state === "running") this.startChild(slot);
    }, slot.delayMs);
  }

  /** Ask both to stop, wait for them (a ready one longer), then end what is left. */
  private async stopChildren() {
    const slots = [this.web, this.worker];
    for (const slot of slots) {
      slot.wanted = false;
      if (slot.restartTimer) clearTimeout(slot.restartTimer);
      slot.restartTimer = null;
      if (!slot.run && slot.status.state !== "stopped") this.setChild(slot, "stopped", null);
    }
    await Promise.all(
      slots.map(async (slot) => {
        const run = slot.run;
        if (!run?.handle) return;
        const grace = slot.status.state === "ready" ? this.timings.stopGraceMs : this.timings.startingGraceMs;
        try {
          run.handle.shutdown();
        } catch {
          run.handle.kill();
        }
        if (await within(run.exited, grace)) return;
        this.deps.log(`${slot.name} didn't stop within ${Math.round(grace / 1000)} s: ending it`);
        try {
          run.handle.kill();
        } catch {
          // already gone
        }
        if (!(await within(run.exited, this.timings.killWaitMs))) {
          this.deps.log(`${slot.name} (pid ${run.handle.pid ?? "?"}) did not exit after being ended`);
          if (slot.run === run) {
            slot.run = null;
            this.setChild(slot, "stopped", null);
          }
        }
      }),
    );
  }

  // ---- State -----------------------------------------------------------------

  private setState(state: SupervisorState, detail: string | null) {
    if (this.state === state && this.detail === detail) return;
    // Nothing leaves "stopping": a pass still finishing (a restart) must not report "starting" again.
    if (this.stopping && state !== "stopping") return;
    this.state = state;
    this.detail = detail;
    this.writeStatus();
  }

  private setChild(slot: Slot, state: ChildStatus["state"], pid?: number | null) {
    slot.status = {
      ...slot.status,
      state,
      pid: pid === undefined ? slot.status.pid : pid,
      since: new Date().toISOString(),
    };
    this.writeStatus();
  }
}
