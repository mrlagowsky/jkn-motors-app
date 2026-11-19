import http from "node:http";
import type { SupervisorStatus } from "../../src/server/system/supervisor-control";

/**
 * Pure helpers of `npm run control` (scripts/control.ts): what "ready" means
 * and how a status reads in a console window. Output stays ASCII: the
 * Windows console of the restart shortcut may not show UTF-8.
 */

/** Where this computer reaches the public port: a wildcard bind answers on 127.0.0.1. */
export function localHost(bindHost: string | undefined): string {
  const host = (bindHost ?? "").trim();
  return host === "" || host === "0.0.0.0" || host === "::" || host === "[::]" ? "127.0.0.1" : host.replace(/^\[(.*)\]$/, "$1");
}

export type HttpResult = { status: number; body: string } | null;

/** GET a local URL; null when nothing answers. */
export function httpGet(host: string, port: number, path: string, timeoutMs = 5_000): Promise<HttpResult> {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path, agent: false, timeout: timeoutMs, headers: { Accept: "application/json" } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        if (body.length < 64_000) body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("error", () => resolve(null));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(null));
  });
}

/**
 * /api/health through the public port. The app is up when the web server
 * itself answered (not the supervisor's maintenance answer) and reached the
 * database. Its other problems (no worker heartbeat yet right after a start,
 * no backup yet on a new install, overdue messages) don't stop people from
 * using it: they come back as a note for Stan systemu.
 */
export function healthVerdict(result: HttpResult): { ready: boolean; note: string | null } {
  if (!result) return { ready: false, note: "the public port doesn't answer" };
  let body: { status?: unknown; problems?: unknown; state?: unknown };
  try {
    body = JSON.parse(result.body) as typeof body;
  } catch {
    return { ready: false, note: `/api/health answered ${result.status} without JSON` };
  }
  if (body.status === "maintenance") return { ready: false, note: `maintenance answer (${String(body.state ?? "?")})` };
  const problems = Array.isArray(body.problems) ? body.problems.map(String) : [];
  if (result.status === 200 && body.status === "ok") return { ready: true, note: null };
  if (body.status === "error" && !problems.includes("database")) {
    return { ready: true, note: problems.length ? `health problems: ${problems.join(", ")} (see Stan systemu)` : null };
  }
  return { ready: false, note: problems.length ? `health problems: ${problems.join(", ")}` : `/api/health answered ${result.status}` };
}

/** The supervisor's side of "ready": running with a ready web server. */
export function supervisorReady(status: SupervisorStatus | null, alive: boolean): boolean {
  return alive && status !== null && status.state === "running" && status.web.state === "ready";
}

/** A restart asked for at `requestedAtMs` has been acted on. */
export function restartActedOn(status: SupervisorStatus | null, requestedAtMs: number): boolean {
  return !!status?.lastRestartAt && Date.parse(status.lastRestartAt) >= requestedAtMs;
}

/** Maintenance mode is on and both children are down. */
export function maintenanceReached(status: SupervisorStatus | null, alive: boolean): boolean {
  return alive && status !== null && status.state === "maintenance" && status.web.pid === null && status.worker.pid === null;
}

/** One line for progress output. */
export function describe(status: SupervisorStatus | null, alive: boolean): string {
  if (!status || !alive) return "the server (npm run serve) is not running";
  const children = `web ${status.web.state}, worker ${status.worker.state}`;
  return `${status.state}${status.detail ? `: ${status.detail}` : ""} (${children})`;
}

const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Warsaw" }) : "-");

/** `npm run control -- status`. */
export function formatStatus(status: SupervisorStatus | null, alive: boolean, nowMs = Date.now()): string {
  if (!status) return "JKN Motors server: NOT RUNNING (no run/status.json: it has not been started from this folder)";
  const lines: string[] = [];
  lines.push(
    alive
      ? `JKN Motors server: ${status.state.toUpperCase()} (supervisor pid ${status.pid}, version ${status.version})`
      : `JKN Motors server: NOT RUNNING (last seen ${clock(status.updatedAt)}, state then: ${status.state})`,
  );
  if (status.detail) lines.push(`  ${status.detail}`);
  lines.push(`  started ${clock(status.startedAt)}, status written ${Math.max(0, Math.round((nowMs - Date.parse(status.updatedAt)) / 1000))} s ago`);
  lines.push(`  public port ${status.port}, web server on 127.0.0.1:${status.internalPort}`);
  for (const [name, child] of [["web", status.web], ["worker", status.worker]] as const) {
    lines.push(`  ${name.padEnd(7)}${child.state.padEnd(9)}pid ${String(child.pid ?? "-").padEnd(7)}since ${clock(child.since)}  restarts ${child.restarts}`);
  }
  lines.push(`  last restart: ${status.lastRestartAt ? `${clock(status.lastRestartAt)} (${status.lastRestartReason ?? "?"})` : "none"}`);
  return lines.join("\n");
}
