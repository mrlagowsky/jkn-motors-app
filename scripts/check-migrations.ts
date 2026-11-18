/**
 * Migration guard for CI and before every release (npm run db:check). Needs no database.
 *  1. drizzle/meta/_journal.json, the SQL files and the snapshots agree, and the
 *     journal's timestamps strictly increase (Drizzle silently skips a migration
 *     older than the newest one a database has applied).
 *  2. The Drizzle schema (src/server/db/schema) produces no new migration: a
 *     schema change committed without `npm run db:generate` would reach the
 *     server with no migration and fail there. Runs `drizzle-kit generate`
 *     against a temporary copy of drizzle/ and fails if it writes anything.
 * `npm run db:check -- --migrations <folder>` checks another copy of drizzle/.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readJournal } from "@/server/system/migrations";

const ROOT = process.cwd();
const folderArg = process.argv.indexOf("--migrations");
const FOLDER = path.resolve(folderArg > 0 ? process.argv[folderArg + 1] : "drizzle");
const FIRST_PREV_ID = "00000000-0000-0000-0000-000000000000";

function checkFiles(): string[] {
  const problems: string[] = [];
  const entries = readJournal(FOLDER);
  const sqlFiles = readdirSync(FOLDER).filter((f) => f.endsWith(".sql"));
  const snapshotName = (idx: number) => `${String(idx).padStart(4, "0")}_snapshot.json`;
  let prevId = FIRST_PREV_ID;
  entries.forEach((e, i) => {
    if (e.idx !== i) problems.push(`journal entry ${i} (${e.tag}) has idx ${e.idx}`);
    if (!e.tag.startsWith(`${String(e.idx).padStart(4, "0")}_`)) problems.push(`journal entry ${e.tag} doesn't start with its number ${e.idx}`);
    if (i > 0 && e.when <= entries[i - 1].when) {
      problems.push(`${e.tag}: "when" is not newer than ${entries[i - 1].tag}, so Drizzle would skip it on a database that has the earlier one`);
    }
    if (!sqlFiles.includes(`${e.tag}.sql`)) problems.push(`drizzle/${e.tag}.sql is missing`);
    const snapshot = path.join(FOLDER, "meta", snapshotName(e.idx));
    if (!existsSync(snapshot)) {
      problems.push(`drizzle/meta/${snapshotName(e.idx)} is missing`);
      return;
    }
    const { id, prevId: prev } = JSON.parse(readFileSync(snapshot, "utf8")) as { id: string; prevId: string };
    if (prev !== prevId) problems.push(`drizzle/meta/${snapshotName(e.idx)}: prevId doesn't point to the previous snapshot`);
    prevId = id;
  });
  for (const f of sqlFiles) {
    if (!entries.some((e) => `${e.tag}.sql` === f)) problems.push(`drizzle/${f} is not in meta/_journal.json, so it is never applied`);
  }
  for (const f of readdirSync(path.join(FOLDER, "meta")).filter((n) => n.endsWith("_snapshot.json"))) {
    if (!entries.some((e) => snapshotName(e.idx) === f)) problems.push(`drizzle/meta/${f} has no journal entry`);
  }
  return problems;
}

/** The SQL drizzle-kit would generate for the current schema, or null when there is nothing to generate. */
function pendingSchemaChange(): string | null {
  // drizzle-kit resolves `out` against the working folder (an absolute path
  // breaks it), so the copy lives in the repo, under the ignored node_modules.
  const cache = path.join(ROOT, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  const tmp = mkdtempSync(path.join(cache, "jkn-db-check-"));
  try {
    const out = path.join(tmp, "drizzle");
    cpSync(FOLDER, out, { recursive: true });
    const before = new Set(readdirSync(out));
    // Same settings as drizzle.config.ts, writing into the copy. JSON, so it
    // loads from the temporary folder without resolving any import.
    const config = path.join(tmp, "drizzle.config.json");
    const relativeOut = path.relative(ROOT, out).split(path.sep).join("/");
    writeFileSync(config, JSON.stringify({ dialect: "postgresql", schema: "./src/server/db/schema/index.ts", out: relativeOut, casing: "snake_case" }));
    const run = spawnSync(
      process.execPath,
      [path.join(ROOT, "node_modules", "drizzle-kit", "bin.cjs"), "generate", `--config=${config}`, "--name=schema_drift_check"],
      { cwd: ROOT, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const added = readdirSync(out).filter((f) => !before.has(f) && f.endsWith(".sql"));
    if (added.length) return added.map((f) => readFileSync(path.join(out, f), "utf8")).join("\n");
    // drizzle-kit exits with 0 after many of its errors: only its own "no changes" counts as a pass.
    if (run.status === 0 && /No schema changes/.test(run.stdout)) return null;
    throw new Error(
      `drizzle-kit generate did not confirm the schema${run.error ? ` (${run.error.message})` : ""}. ` +
        `If it asks about renamed tables or columns, run npm run db:generate yourself.\n${run.stdout}${run.stderr}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const problems = checkFiles();
  if (problems.length) {
    console.error(`✗ ${FOLDER} is inconsistent:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exit(1);
  }
  const shown = FOLDER.startsWith(ROOT + path.sep) ? path.relative(ROOT, FOLDER) : FOLDER;
  console.log(`✓ ${shown}: ${readJournal(FOLDER).length} migrations; journal, SQL files and snapshots agree`);
  const pending = pendingSchemaChange();
  if (pending) {
    console.error("✗ src/server/db/schema changed without a migration. Run npm run db:generate and commit drizzle/. It would generate:");
    console.error(pending);
    process.exit(1);
  }
  console.log("✓ the Drizzle schema matches the migrations (nothing to generate)");
}

main();
