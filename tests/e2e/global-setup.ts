import { helpers } from "./db";

/** Fresh test database with reference templates before the end-to-end run. */
export default async function globalSetup() {
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const { getDb, closeDb } = await import("../../src/server/db/client");
  const { installJobSchema } = await import("../../src/server/jobs/boss");
  await migrate(getDb(), { migrationsFolder: "drizzle" });
  await installJobSchema(process.env.DATABASE_URL!);
  const { resetDb } = await helpers();
  await resetDb();
  await closeDb();
}
