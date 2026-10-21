import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { mediaAssets } from "@/server/db/schema";
import { servableFiles, signMediaPath, verifyMediaSignature } from "@/server/media/service";
import { readKey, statKey, storagePath } from "@/server/media/storage";

/**
 * Media are served only through signed, expiring URLs (spec §14). The
 * signature covers asset, file and expiry. HLS playlists are rewritten so
 * every segment URL is signed with the same expiry.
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

  const maxAge = Math.max(0, Number(e) - Math.floor(now().getTime() / 1000));
  const headers = new Headers({
    "Content-Type": entry.type,
    "Cache-Control": `private, max-age=${maxAge}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
    "Accept-Ranges": "bytes",
  });

  if (file.endsWith(".m3u8")) {
    const playlist = await readFile(storagePath(entry.key), "utf8");
    const signed = playlist
      .split("\n")
      .map((line) => (line && !line.startsWith("#") ? signMediaPath(assetId, line.trim(), Number(e)) : line))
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
