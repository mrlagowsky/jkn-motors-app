/**
 * Database access for end-to-end tests: always the test database. Imported
 * lazily so the env switch happens before the app's db client is created.
 */
try {
  process.loadEnvFile(".env");
} catch {
  // CI
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.APP_URL = "http://localhost:3100";
process.env.STORAGE_DIR = "./storage-e2e";

export const helpers = () => import("../helpers/db");
