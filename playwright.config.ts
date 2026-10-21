import { defineConfig, devices } from "@playwright/test";

try {
  process.loadEnvFile(".env");
} catch {
  // CI provides variables directly.
}

const PORT = 3100;
const BASE_URL = `http://localhost:${PORT}`;
const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) throw new Error("TEST_DATABASE_URL is required for end-to-end tests");

/**
 * End-to-end scenarios (build spec §15) on a phone-sized viewport, against
 * the test database, with fake SMS/e-mail providers. Message bodies (codes,
 * links) are read from the outbound_messages table.
 */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    ...devices["Pixel 7"],
    baseURL: BASE_URL,
    locale: "pl-PL",
    timezoneId: "Europe/Warsaw",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `npx next dev --port ${PORT}`,
    url: `${BASE_URL}/logowanie`,
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      DATABASE_URL: TEST_DB,
      APP_URL: BASE_URL,
      NEXT_DIST_DIR: ".next-e2e",
      STORAGE_DIR: "./storage-e2e",
      PASSWORD_BREACH_CHECK: "off",
    },
  },
});
