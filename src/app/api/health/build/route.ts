import { buildId } from "@/server/system/build-id";

/**
 * The build the server runs, for the service worker (public/sw.js) and the
 * build watcher: when it changes after an upgrade, phones drop the previous
 * build's cached files and open pages reload. No database, no personal data.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ build: buildId() }, { headers: { "Cache-Control": "no-store" } });
}
