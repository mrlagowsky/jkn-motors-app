import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { canonicalMediaType } from "@/lib/media-types";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { mediaAssets } from "@/server/db/schema";
import { servableFiles, signMediaPath, verifyMediaSignature } from "@/server/media/service";
import { readKey, statKey, storagePath } from "@/server/media/storage";

/** Segments of a playlist fetched just before it expires still play for a while. */
const SEGMENT_GRACE_SECONDS = 30 * 60;

/** Opened on its own (a new tab), a file is never a page that can run code on this origin. */
const SANDBOX = "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'";

/**
 * Media are served only through signed, expiring URLs (spec §14). The
 * signature covers asset, file and expiry. HLS playlists are rewritten so
 * every segment URL is signed too. An original (a video kept as uploaded)
 * keeps its type only when it is a known photo/video type; anything else
 * downloads instead of opening.
 */
export async function GET(req: Request, ctx: { params: Promise<{ assetId: string; file: string }> }) {
  const { assetId, file } = await ctx.params;
  const url = new URL(req.url);
  const e = url.searchParams.get("e");
  if (!/^[0-9a-f-]{36}$/i.test(assetId) || !verifyMediaSignature(assetId, file, e, url.searchParams.get("s"))) {
    return new Response("Forbidden", { status: 403 });
  }
  const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId)).limit(1);
  if (!asset || asset.status !== "ready") return new Response("Not found", { status: 404 });
  const entry = servableFiles(asset).get(file);
  if (!entry) return new Response("Not found", { status: 404 });
  const st = await statKey(entry.key);
  if (!st) return new Response("Not found", { status: 404 });

  const nowSec = Math.floor(now().getTime() / 1000);
  const maxAge = Math.max(0, Number(e) - nowSec);
  // Processed files have types the server chose; an original's type came from the uploading phone.
  const type = file === "original" ? canonicalMediaType(entry.type) : entry.type;
  const headers = new Headers({
    "Content-Type": type ?? "application/octet-stream",
    "Cache-Control": `private, max-age=${maxAge}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": type ? "inline" : "attachment",
    "Content-Security-Policy": SANDBOX,
    "Accept-Ranges": "bytes",
  });

  if (file.endsWith(".m3u8")) {
    const playlist = await readFile(storagePath(entry.key), "utf8");
    const segmentExp = Math.max(Number(e), nowSec + SEGMENT_GRACE_SECONDS);
    const signed = playlist
      .split("\n")
      .map((line) => (line && !line.startsWith("#") ? signMediaPath(assetId, line.trim(), segmentExp) : line))
      .join("\n");
    headers.delete("Accept-Ranges");
    return new Response(signed, { headers });
  }

  const range = req.headers.get("range");
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (match && (match[1] || match[2])) {
    let start = match[1] ? Number(match[1]) : st.size - Number(match[2]);
    let end = match[1] && match[2] ? Number(match[2]) : st.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, st.size - 1);
    if (start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${st.size}` } });
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${st.size}`);
    headers.set("Content-Length", String(end - start + 1));
    return new Response(Readable.toWeb(readKey(entry.key, { start, end })) as ReadableStream, { status: 206, headers });
  }
  headers.set("Content-Length", String(st.size));
  return new Response(Readable.toWeb(readKey(entry.key)) as ReadableStream, { headers });
}
