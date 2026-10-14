/**
 * Apply database migrations and install the job queue schema.
 * Usage: npm run db:migrate            (uses DATABASE_URL)
 *        npm run db:migrate -- --test  (uses TEST_DATABASE_URL)
 */
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, getDb } from "@/server/db/client";
import { installJobSchema } from "@/server/jobs/boss";

async function main() {
  if (process.argv.includes("--test")) {
    if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is not set");
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  await migrate(getDb(), { migrationsFolder: "drizzle" });
  console.log("✓ database migrations applied");
  await installJobSchema(url);
  console.log("✓ job queue schema ready");
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
