import { readFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../../package.json";

/**
 * The build this server runs: Next's BUILD_ID, written by `next build` into
 * the build folder (NEXT_DIST_DIR, default .next). /api/health/build reports
 * it and the root layout stamps it on every page (<meta name="jkn-build">),
 * so the service worker and the build watcher (components/pwa/build-watcher.tsx)
 * can tell that a page open on a phone is from before an update.
 * No next/* imports: the worker and scripts may import this too.
 *
 * Keep it changing per build: do not set `deploymentId` in next.config.ts,
 * it freezes BUILD_ID and would blind both checks.
 */
let build: string | undefined;

export function buildId(): string {
  if (build === undefined) {
    try {
      build = readFileSync(join(process.cwd(), process.env.NEXT_DIST_DIR || ".next", "BUILD_ID"), "utf8").trim() || `v${pkg.version}`;
    } catch {
      // `next dev` before any build: the version is the next best thing.
      build = `v${pkg.version}`;
    }
  }
  return build;
}
