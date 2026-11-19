/**
 * Control the running production server (npm run serve, scripts/serve.ts)
 * through the files in run/ (src/server/system/supervisor-control.ts):
 *
 *   npm run control -- status [--json]
 *   npm run control -- restart [--wait] [--timeout <s>] [--reason <text>]
 *   npm run control -- maintenance on|off [--reason <text>] [--wait] [--timeout <s>]
 *   npm run control -- wait-ready [--timeout <s>]
 *
 * restart: web + worker stop gracefully and start again (.env is read again);
 * visitors see the maintenance page meanwhile. maintenance on: both stay
 * stopped and every request gets the maintenance page until "maintenance off"
 * (it survives a reboot). --wait follows the progress until the app answers
 * on the public port again (or maintenance mode is reached).
 *
 * Exit codes: 0 done, 1 error, 2 timed out, 3 the server isn't running.
 * The Windows scripts run it as: node node_modules\tsx\dist\cli.mjs scripts\control.ts <command> …
 */
import { hostname, userInfo } from "node:os";
import path from "node:path";
import {
  readSupervisorStatus,
  requestRestart,
  setMaintenance,
  supervisorAlive,
  type SupervisorStatus,
} from "../src/server/system/supervisor-control";
import {
  describe,
  formatStatus,
  healthVerdict,
  httpGet,
  localHost,
  maintenanceReached,
  restartActedOn,
  supervisorReady,
} from "./lib/control-helpers";
import { readEnvFile } from "./lib/env-file";

const ROOT = path.resolve(__dirname, "..");
process.chdir(ROOT);

const EXIT = { ok: 0, error: 1, timeout: 2, notRunning: 3 } as const;
const DEFAULT_TIMEOUT_S = 180;
const POLL_MS = 500;
const PROGRESS_EVERY_MS = 15_000;

const USAGE = `Usage:
  npm run control -- status [--json]
  npm run control -- restart [--wait] [--timeout <s>] [--reason <text>]
  npm run control -- maintenance on|off [--reason <text>] [--wait] [--timeout <s>]
  npm run control -- wait-ready [--timeout <s>]
Exit codes: 0 done, 1 error, 2 timed out, 3 the server isn't running.`;

class UsageError extends Error {}

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags = { json: false, wait: false, timeoutS: DEFAULT_TIMEOUT_S, reason: null as string | null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--wait") flags.wait = true;
    else if (arg === "--timeout") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value <= 0) throw new UsageError("--timeout needs a number of seconds");
      flags.timeoutS = value;
    } else if (arg === "--reason") {
      const value = argv[++i];
      if (!value) throw new UsageError("--reason needs a text");
      flags.reason = value.slice(0, 200);
    } else if (arg.startsWith("--")) throw new UsageError(`unknown option ${arg}`);
    else positional.push(arg);
  }
  return { positional, flags };
}

function who(): string {
  try {
    return `${userInfo().username}@${hostname()} (npm run control)`;
  } catch {
    return "npm run control";
  }
}

const say = (line: string) => console.log(line);

function current(): { status: SupervisorStatus | null; alive: boolean } {
  const status = readSupervisorStatus();
  return { status, alive: supervisorAlive(status) };
}

/** BIND_HOST as the supervisor sees it: its environment first, then .env. */
function bindHost(): string | undefined {
  if (process.env.BIND_HOST !== undefined) return process.env.BIND_HOST;
  try {
    return readEnvFile(path.join(ROOT, ".env"))?.BIND_HOST;
  } catch {
    return undefined;
  }
}

/** The app answers on the public port (the supervisor is running with a ready web server, and /api/health comes from the app). */
async function appAnswers(status: SupervisorStatus): Promise<{ ready: boolean; note: string | null }> {
  return healthVerdict(await httpGet(localHost(bindHost()), status.port, "/api/health"));
}

type Goal = (status: SupervisorStatus | null, alive: boolean) => Promise<{ done: boolean; note?: string | null }>;

/** Poll status.json until `goal` holds, printing each change; 0 / 2 (timeout) / 3 (no supervisor at the end). */
async function waitFor(goal: Goal, timeoutS: number, what: string): Promise<number> {
  const started = Date.now();
  const deadline = started + timeoutS * 1000;
  let last = "";
  let lastPrint = started;
  for (;;) {
    const { status, alive } = current();
    const result = await goal(status, alive);
    const elapsed = `${Math.round((Date.now() - started) / 100) / 10} s`;
    if (result.done) {
      say(`OK: ${what} (${elapsed}).`);
      if (result.note) say(`Note: ${result.note}`);
      return EXIT.ok;
    }
    const line = describe(status, alive) + (result.note ? ` - ${result.note}` : "");
    if (line !== last || Date.now() - lastPrint >= PROGRESS_EVERY_MS) {
      say(`  [${elapsed.padStart(7)}] ${line}`);
      last = line;
      lastPrint = Date.now();
    }
    if (Date.now() >= deadline) {
      if (!alive) {
        say(`The server (npm run serve) isn't running. Start it: Start-ScheduledTask "JKN Motors" (or npm run serve).`);
        return EXIT.notRunning;
      }
      say(`Timed out after ${timeoutS} s waiting until ${what}. Details: logs\\serve-*.log, logs\\web-*.log, logs\\worker-*.log.`);
      return EXIT.timeout;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

const readyGoal: Goal = async (status, alive) => {
  if (!status || !supervisorReady(status, alive)) return { done: false };
  const health = await appAnswers(status);
  return { done: health.ready, note: health.note };
};

async function main(argv: string[]): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  const [command, arg] = positional;

  switch (command) {
    case "status": {
      const { status, alive } = current();
      if (flags.json) say(JSON.stringify({ ...(status ?? {}), alive }, null, 2));
      else say(formatStatus(status, alive));
      return alive ? EXIT.ok : EXIT.notRunning;
    }

    case "restart": {
      const before = current();
      if (before.alive && before.status?.state === "maintenance") {
        say("Maintenance mode is on: switch it off to start the app (npm run control -- maintenance off).");
        return EXIT.error;
      }
      const requestedAt = Date.now();
      if (!requestRestart(flags.reason ?? "restart from the command line", who())) {
        say(`The server (npm run serve) isn't running, so there is nothing to restart. Start it: Start-ScheduledTask "JKN Motors" (or npm run serve).`);
        return EXIT.notRunning;
      }
      say("Restart requested: web server and worker stop and start again; visitors see the maintenance page meanwhile.");
      if (!flags.wait) return EXIT.ok;
      return waitFor(
        async (status, alive) => (restartActedOn(status, requestedAt) ? readyGoal(status, alive) : { done: false, note: "waiting for the supervisor to pick up the request" }),
        flags.timeoutS,
        "the app answers again after the restart",
      );
    }

    case "maintenance": {
      if (arg !== "on" && arg !== "off") throw new UsageError("maintenance needs on or off");
      const { alive } = current();
      if (arg === "on") {
        setMaintenance(true, flags.reason ?? "maintenance from the command line", who());
        say("Maintenance mode ON: web server and worker stop, every visitor sees the maintenance page (also after a reboot) until: npm run control -- maintenance off");
      } else {
        setMaintenance(false);
        say("Maintenance mode OFF: the app starts again.");
      }
      if (!alive) {
        say("Note: the server (npm run serve) isn't running now; this applies when it starts.");
        return flags.wait ? EXIT.notRunning : EXIT.ok;
      }
      if (!flags.wait) return EXIT.ok;
      return arg === "on"
        ? waitFor(async (status, alive2) => ({ done: maintenanceReached(status, alive2) }), flags.timeoutS, "maintenance mode is on and the app is stopped")
        : waitFor(readyGoal, flags.timeoutS, "the app answers again");
    }

    case "wait-ready":
      return waitFor(readyGoal, flags.timeoutS, "the app answers");

    default:
      throw new UsageError(command ? `unknown command ${command}` : "no command");
  }
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    if (err instanceof UsageError) {
      console.error(`${err.message}\n${USAGE}`);
    } else {
      console.error(err instanceof Error ? err.message : err);
    }
    process.exit(EXIT.error);
  });
