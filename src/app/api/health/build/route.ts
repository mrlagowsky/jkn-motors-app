import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_VERSION } from "@/server/system/heartbeat";

/**
 * The build the server runs, for the service worker (public/sw.js): when it
 * changes after an upgrade, phones drop the previous build's cached files.
 * No database, no personal data.
 */
export const dynamic = "force-dynamic";

let build: string | undefined;

function buildId(): string {
  if (build === undefined) {
    try {
      build = readFileSync(join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim();
    } catch {
      // `next dev` (or a custom build folder): the version is the next best thing.
      build = `v${APP_VERSION}`;
    }
  }
  return build;
}

export function GET() {
  return Response.json({ build: buildId() }, { headers: { "Cache-Control": "no-store" } });
}
