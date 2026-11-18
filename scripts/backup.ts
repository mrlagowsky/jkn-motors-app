/**
 * Back up the database and the media files into BACKUP_DIR (the worker also
 * does this every night at BACKUP_DAILY_AT).
 *   npm run db:backup
 * Writes jkn-backup-YYYY-MM-DD_HHmm.tar.gz and keeps the newest BACKUP_KEEP.
 * Restore with: npm run db:restore -- <file> (scripts/restore.ts).
 */
import path from "node:path";
import { closeDb } from "@/server/db/client";
import { backupDir, createBackup, formatBytes } from "@/server/system/backup";

async function main() {
  console.log(`Backing up the database and STORAGE_DIR into ${backupDir()} …`);
  const result = await createBackup({ reason: "cli" });
  if (!result.ok) throw new Error(`Backup failed: ${result.error}`);
  console.log(`✓ backup written: ${path.join(backupDir(), result.file!)} (${formatBytes(result.bytes!)}, ${Math.round(result.durationMs / 1000)} s)`);
  console.log("  Copy backups off this computer regularly (an external disk or cloud storage): a fire, theft or dead disk takes this folder with it.");
  console.log("  Keep a copy of .env (above all SESSION_SECRET) with the owner's passwords: a backup can't be restored without the same SESSION_SECRET.");
}

main()
  .then(closeDb)
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closeDb();
    process.exit(1);
  });
