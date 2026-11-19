/**
 * Back up the database and the media files into the backup folder (the
 * worker also does this every night).
 *   npm run db:backup
 * Writes jkn-backup-YYYY-MM-DD_HHmm.tar.gz, keeps the newest ones and, when a
 * second-copy folder is set, copies it there too — all as set in Panel
 * techniczny → Kopie zapasowe (until the first save there: BACKUP_DIR,
 * BACKUP_KEEP in .env). Restore with: npm run db:restore -- <file> (scripts/restore.ts).
 */
import path from "node:path";
import { closeDb } from "@/server/db/client";
import { createBackup, formatBytes } from "@/server/system/backup";
import { backupConfig } from "@/server/system/backup-config";

async function main() {
  const config = await backupConfig();
  console.log(`Backing up the database and STORAGE_DIR into ${config.dir} (set in ${config.source === "panel" ? "the admin panel" : ".env"}) …`);
  const result = await createBackup({ reason: "cli", config });
  if (!result.ok) throw new Error(`Backup failed: ${result.error}`);
  console.log(`✓ backup written: ${path.join(config.dir, result.file!)} (${formatBytes(result.bytes!)}, ${Math.round(result.durationMs / 1000)} s)`);
  if (result.mirror?.ok) {
    console.log(`✓ second copy: ${path.join(result.mirror.dir, result.mirror.file!)}`);
  } else if (result.mirror) {
    // A warning, not a failure: the backup itself is good (scripts that check the exit code go on).
    console.error(`! the backup is good, but the second copy into ${result.mirror.dir} failed: ${result.mirror.error}`);
  } else {
    console.log("  Copy backups off this computer regularly (an external disk or cloud storage), or set a second-copy folder in Panel techniczny → Kopie zapasowe:");
    console.log("  a fire, theft or dead disk takes this folder with it.");
  }
  console.log("  Keep a copy of .env (above all SESSION_SECRET) with the owner's passwords: a backup can't be restored without the same SESSION_SECRET.");
}

main()
  .then(closeDb)
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closeDb();
    process.exit(1);
  });
