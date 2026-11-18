/**
 * Database access for end-to-end tests: always the test database. Imported
 * lazily so the env switch happens before the app's db client is created.
 * resetDb() refuses anything but a throwaway "_test" database (tests/setup/guard.ts).
 */
try {
  process.loadEnvFile(".env");
} catch {
  // CI
}
if (!process.env.TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is required for end-to-end tests");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.APP_URL = "http://localhost:3100";
process.env.STORAGE_DIR = "./storage-e2e";

export const helpers = () => import("../helpers/db");
