import { assertTestDatabase } from "../setup/guard";
import { helpers } from "./db";

/** Fresh test database with reference templates before the end-to-end run. */
export default async function globalSetup() {
  // The run wipes this database: only a throwaway "_test" one, never production.
  await assertTestDatabase(process.env.TEST_DATABASE_URL);
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const { getDb, closeDb } = await import("../../src/server/db/client");
  const { installJobSchema } = await import("../../src/server/jobs/boss");
  await migrate(getDb(), { migrationsFolder: "drizzle" });
  await installJobSchema(process.env.DATABASE_URL!);
  const { resetDb } = await helpers();
  await resetDb();
  await closeDb();
}
