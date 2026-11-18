import { readdir, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { and, eq, inArray, like, lt } from "drizzle-orm";
import { recordAudit, SYSTEM } from "../audit/log";
import { now } from "../clock";
import { db } from "../db/client";
import { mediaAssets, vehicles } from "../db/schema";
import { uploadFinished } from "./service";
import { statKey, storagePath, storageRoot, uploadsDir } from "./storage";

/** An upload not finished after this long is abandoned. */
export const ABANDONED_UPLOAD_HOURS = 24;

const UPLOAD_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.json)?$/i;

async function removeUploadFiles(storageKey: string) {
  if (!storageKey.startsWith("uploads/")) return;
  await rm(storagePath(storageKey), { force: true });
  await rm(storagePath(`${storageKey}.json`), { force: true });
}

/**
 * Uploads that never finished (the phone's queue cleared, the connection lost
 * for good, an upload restarted after a lost reply) leave a partial file of up
 * to maxVideoMb in STORAGE_DIR/uploads and a tile showing "processing"
 * forever. After a day such rows and their files are removed (one audit entry
 * per pass); an upload whose file is complete but whose finish step failed is
 * processed instead. Files of finished uploads are never touched:
 * STORAGE_DIR/uploads also holds the originals of videos kept unprocessed (no
 * FFmpeg), which ready assets point to.
 */
export async function cleanupAbandonedUploads() {
  const cutoff = new Date(now().getTime() - ABANDONED_UPLOAD_HOURS * 3_600_000);
  const stale = await db
    .select({ id: mediaAssets.id, storageKey: mediaAssets.storageKey, size: mediaAssets.size })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.status, "uploading"), lt(mediaAssets.createdAt, cutoff)));

  let finishedUploads = 0;
  const abandoned: string[] = [];
  for (const a of stale) {
    const file = a.storageKey.startsWith("uploads/") ? await statKey(a.storageKey) : null;
    if (file?.isFile() && a.size > 0 && file.size === a.size) {
      await uploadFinished(a.id);
      finishedUploads++;
    } else {
      abandoned.push(a.id);
    }
  }

  const removed = abandoned.length
    ? await db.transaction(async (tx) => {
        const rows = await tx
          .delete(mediaAssets)
          .where(and(inArray(mediaAssets.id, abandoned), eq(mediaAssets.status, "uploading")))
          .returning({ id: mediaAssets.id, storageKey: mediaAssets.storageKey, visitId: mediaAssets.visitId });
        if (rows.length > 0) {
          const ids = rows.map((r) => r.id);
          await tx.update(vehicles).set({ coverPhotoId: null }).where(inArray(vehicles.coverPhotoId, ids));
          await recordAudit(tx, SYSTEM, {
            entity: "media",
            action: "remove_abandoned_uploads",
            after: { count: rows.length, assets: rows.map((r) => ({ id: r.id, visitId: r.visitId })) },
          });
        }
        return rows;
      })
    : [];
  // Files after the rows: a row is never left pointing at a deleted file.
  for (const r of removed) await removeUploadFiles(r.storageKey);

  const orphanFiles = await removeOrphanUploadFiles(cutoff);
  return { abandonedUploads: removed.length, finishedUploads, orphanFiles };
}

/**
 * Files in uploads/ that no media row points to any more (the asset was
 * deleted or anonymised mid-upload), older than the cutoff. Only tus upload
 * files (a UUID, or a UUID + ".json") are considered.
 */
async function removeOrphanUploadFiles(cutoff: Date) {
  const dir = uploadsDir();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  const candidates = names.filter((n) => UPLOAD_FILE.test(n));
  if (candidates.length === 0) return 0;
  // Every row whose file still lives in uploads/: uploading, processing, failed, and unprocessed originals.
  const owners = await db.select({ key: mediaAssets.storageKey }).from(mediaAssets).where(like(mediaAssets.storageKey, "uploads/%"));
  const owned = new Set(owners.map((o) => o.key.slice("uploads/".length).toLowerCase()));
  let removed = 0;
  for (const name of candidates) {
    const id = UPLOAD_FILE.exec(name)![1].toLowerCase();
    if (owned.has(id)) continue;
    const file = await stat(path.join(dir, name)).catch(() => null);
    if (!file?.isFile() || file.mtime >= cutoff) continue;
    await rm(path.join(dir, name), { force: true });
    removed++;
  }
  return removed;
}

/** Size of everything in STORAGE_DIR (measured nightly: walking every file takes a while). */
export async function storageUsage(): Promise<{ storageBytes: number; storageFiles: number }> {
  let storageBytes = 0;
  let storageFiles = 0;
  let entries;
  try {
    entries = await readdir(storageRoot(), { recursive: true, withFileTypes: true });
  } catch {
    return { storageBytes, storageFiles };
  }
  for (const e of entries) {
    if (!e.isFile()) continue;
    const file = await stat(path.join(e.parentPath, e.name)).catch(() => null);
    if (!file) continue;
    storageBytes += file.size;
    storageFiles++;
  }
  return { storageBytes, storageFiles };
}

/** Free and total space on the disk that holds STORAGE_DIR (its parent, before the first upload). */
export async function storageDisk(): Promise<{ freeBytes: number; totalBytes: number } | null> {
  for (const dir of [storageRoot(), path.dirname(storageRoot())]) {
    try {
      const s = await statfs(dir);
      return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
    } catch {
      // Not created yet: try the parent folder.
    }
  }
  return null;
}
