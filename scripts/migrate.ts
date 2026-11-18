/**
 * Apply database migrations and install the job queue schema.
 * Usage: npm run db:migrate            (uses DATABASE_URL)
 *        npm run db:migrate -- --test  (uses TEST_DATABASE_URL)
 *
 * Refuses, before changing anything, a database that doesn't fit this program:
 * not UTF8, newer than the program (e.g. a backup from a later version), or set
 * up with another SESSION_SECRET. The first run records the installation and
 * its SESSION_SECRET check (src/server/system/keycheck.ts).
 */
import { closeDb, getDb, getPool } from "@/server/db/client";
import { installJobSchema } from "@/server/jobs/boss";
import { ensureKeyCheck, verifyKey } from "@/server/system/keycheck";
import { describeLocale, runMigrations } from "@/server/system/migrations";

async function main() {
  const test = process.argv.includes("--test");
  if (test) {
    if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is not set");
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  // A wrong SESSION_SECRET is refused before the database changes.
  if (!test) await verifyKey();
  const { applied, status, info } = await runMigrations(getDb(), getPool(), (line) => console.log(line));
  const schema = status.current?.tag ?? "empty";
  console.log(`✓ database ${info.name} (PostgreSQL ${info.serverVersion}, ${info.encoding}, ${describeLocale(info)})`);
  console.log(applied.length ? `✓ ${applied.length} migration(s) applied, schema at ${schema}` : `✓ schema up to date (${schema})`);
  await installJobSchema(url);
  console.log("✓ job queue schema ready");
  if (!test) {
    const key = await ensureKeyCheck();
    console.log(
      key === "created"
        ? "✓ installation recorded with this SESSION_SECRET: keep a copy of it outside this computer, a restore needs the same one"
        : "✓ SESSION_SECRET matches this installation",
    );
  }
}

main()
  .then(closeDb)
  .catch(async (err) => {
    const cause = err instanceof Error && err.cause instanceof Error ? `\n  ${err.cause.message}` : "";
    console.error(err instanceof Error ? `${err.message}${cause}` : err);
    await closeDb();
    process.exit(1);
  });
