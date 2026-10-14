/** Once per test run: bring the test database schema up to date. */
export default async function setup() {
  await import("./env");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const { getDb, closeDb } = await import("../../src/server/db/client");
  const { installJobSchema } = await import("../../src/server/jobs/boss");
  await migrate(getDb(), { migrationsFolder: "drizzle" });
  await installJobSchema(process.env.DATABASE_URL!);
  await closeDb();
}
