/**
 * Copy public/maintenance.html into the optional Cloudflare Worker
 * (deploy/cloudflare/maintenance-worker.js, see deploy/cloudflare/README.md).
 * Run after editing the maintenance page, then paste the worker into the
 * Cloudflare dashboard again:
 *
 *   npx tsx scripts/build-cf-worker.ts           write the file
 *   npx tsx scripts/build-cf-worker.ts --check   exit 1 when it is out of date
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderWorker } from "./lib/cf-worker";

const ROOT = path.resolve(__dirname, "..");
const WORKER = path.join(ROOT, "deploy", "cloudflare", "maintenance-worker.js");
const PAGE = path.join(ROOT, "public", "maintenance.html");

const current = readFileSync(WORKER, "utf8");
const next = renderWorker(current, readFileSync(PAGE, "utf8"));
const upToDate = next === current.replace(/\r\n?/g, "\n");

if (process.argv.includes("--check")) {
  console.log(upToDate ? "deploy/cloudflare/maintenance-worker.js is up to date." : "deploy/cloudflare/maintenance-worker.js is out of date: run npx tsx scripts/build-cf-worker.ts");
  process.exit(upToDate ? 0 : 1);
}
if (upToDate) {
  console.log("deploy/cloudflare/maintenance-worker.js is already up to date.");
} else {
  writeFileSync(WORKER, next);
  console.log("deploy/cloudflare/maintenance-worker.js updated: paste it into the Cloudflare dashboard again (deploy/cloudflare/README.md).");
}
