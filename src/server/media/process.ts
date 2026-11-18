import { execFile, spawnSync } from "node:child_process";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "../db/client";
import { mediaAssets, type MediaVariants } from "../db/schema";
import { env } from "../env";
import { getSettings } from "../settings/service";
import { assetDirKey, ensureAssetDir, storagePath } from "./storage";

const run = promisify(execFile);

/**
 * Server-side processing after upload (spec §4):
 * - photos → WebP, longest edge 2560 px, EXIF (incl. location) dropped, thumbnail;
 * - videos → MP4 (H.264/AAC) fallback + HLS + thumbnail, length limit enforced.
 * Without FFmpeg (e.g. this dev machine) videos are kept as uploaded.
 * The original upload is deleted afterwards (it may carry GPS data).
 */
let ffmpegCache: { ffmpeg: string; ffprobe: string } | null | undefined;

export function ffmpegTools(): { ffmpeg: string; ffprobe: string } | null {
  if (ffmpegCache !== undefined) return ffmpegCache;
  const ffmpeg = env().FFMPEG_PATH || "ffmpeg";
  const ffprobe = env().FFMPEG_PATH ? path.join(path.dirname(env().FFMPEG_PATH!), process.platform === "win32" ? "ffprobe.exe" : "ffprobe") : "ffprobe";
  const ok = (cmd: string) => spawnSync(cmd, ["-version"], { stdio: "ignore", windowsHide: true }).status === 0;
  ffmpegCache = ok(ffmpeg) && ok(ffprobe) ? { ffmpeg, ffprobe } : null;
  // Once per process: a service often has a different PATH than the admin's console.
  if (ffmpegCache) console.log(`[media] ffmpeg: ${ffmpeg}`);
  else console.warn(`[media] ffmpeg not found (tried "${ffmpeg}" and "${ffprobe}"): videos are kept as uploaded. Set FFMPEG_PATH to the full path of ffmpeg and restart.`);
  return ffmpegCache;
}

async function removeUpload(storageKey: string) {
  if (!storageKey.startsWith("uploads/")) return;
  await rm(storagePath(storageKey), { force: true });
  await rm(`${storagePath(storageKey)}.json`, { force: true });
}

async function processPhoto(asset: typeof mediaAssets.$inferSelect) {
  const src = storagePath(asset.storageKey);
  const dir = await ensureAssetDir(asset.id);
  const display = await sharp(src, { failOn: "none" })
    .rotate()
    .resize({ width: 2560, height: 2560, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toFile(path.join(dir, "display.webp"));
  await sharp(src, { failOn: "none" })
    .rotate()
    .resize({ width: 640, height: 640, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 70 })
    .toFile(path.join(dir, "thumb.webp"));
  await db
    .update(mediaAssets)
    .set({
      status: "ready",
      variants: { display: "display.webp", thumb: "thumb.webp" },
      width: display.width,
      height: display.height,
      storageKey: `${assetDirKey(asset.id)}/display.webp`,
      mimeType: "image/webp",
      error: null,
    })
    .where(eq(mediaAssets.id, asset.id));
  await removeUpload(asset.storageKey);
}

async function processVideo(asset: typeof mediaAssets.$inferSelect) {
  const tools = ffmpegTools();
  if (!tools) {
    await db
      .update(mediaAssets)
      .set({ status: "ready", variants: { unprocessed: true } satisfies MediaVariants, error: null })
      .where(eq(mediaAssets.id, asset.id));
    await rm(`${storagePath(asset.storageKey)}.json`, { force: true });
    return;
  }
  const src = storagePath(asset.storageKey);
  const { stdout } = await run(tools.ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", src]);
  const duration = Number.parseFloat(stdout.trim());
  const { maxVideoMinutes } = await getSettings("media");
  if (Number.isFinite(duration) && duration > maxVideoMinutes * 60 + 1) {
    await db.update(mediaAssets).set({ status: "failed", error: "too_long", durationSeconds: duration }).where(eq(mediaAssets.id, asset.id));
    await removeUpload(asset.storageKey);
    return;
  }
  const dir = await ensureAssetDir(asset.id);
  const mp4 = path.join(dir, "video.mp4");
  await run(tools.ffmpeg, [
    "-y", "-i", src,
    "-vf", "scale='min(1280,iw)':-2",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart",
    mp4,
  ], { maxBuffer: 16 * 1024 * 1024 });
  await run(tools.ffmpeg, [
    "-y", "-i", mp4, "-c", "copy",
    "-hls_time", "6", "-hls_playlist_type", "vod",
    "-hls_segment_filename", path.join(dir, "hls_%03d.ts"),
    path.join(dir, "index.m3u8"),
  ], { maxBuffer: 16 * 1024 * 1024 });
  const poster = path.join(dir, "poster.jpg");
  await run(tools.ffmpeg, ["-y", "-ss", Math.min(1, duration / 2 || 0).toFixed(2), "-i", mp4, "-frames:v", "1", poster]);
  await sharp(poster).resize({ width: 640, height: 640, fit: "inside" }).webp({ quality: 70 }).toFile(path.join(dir, "thumb.webp"));
  await rm(poster, { force: true });
  const segments = (await readdir(dir)).filter((f) => /^hls_\d+\.ts$/.test(f)).sort();
  await db
    .update(mediaAssets)
    .set({
      status: "ready",
      variants: { mp4: "video.mp4", thumb: "thumb.webp", hls: { playlist: "index.m3u8", segments } },
      durationSeconds: Number.isFinite(duration) ? duration : null,
      storageKey: `${assetDirKey(asset.id)}/video.mp4`,
      mimeType: "video/mp4",
      error: null,
    })
    .where(eq(mediaAssets.id, asset.id));
  await removeUpload(asset.storageKey);
}

/** Worker entry point. Idempotent: only assets in "processing" are touched. */
export async function processMedia(assetId: string, finalAttempt: boolean): Promise<"done" | "skipped" | "failed"> {
  const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, assetId)).limit(1);
  if (!asset || asset.status !== "processing") return "skipped";
  try {
    if (asset.type === "photo") await processPhoto(asset);
    else await processVideo(asset);
    return "done";
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 500) : String(err);
    if (finalAttempt) {
      await db.update(mediaAssets).set({ status: "failed", error: message }).where(eq(mediaAssets.id, assetId));
      return "failed";
    }
    await db.update(mediaAssets).set({ error: message }).where(eq(mediaAssets.id, assetId));
    throw err;
  }
}
