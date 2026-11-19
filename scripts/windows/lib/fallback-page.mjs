/**
 * Stand-in maintenance page for scripts/windows/update-app.ps1.
 *
 * During an update the supervisor (npm run serve) normally answers every
 * request with its own maintenance page. It has to stop completely while
 * `npm ci` replaces node_modules (on Windows the running tsx/esbuild files
 * can't be deleted), and when no supervisor runs at all. Meanwhile this tiny
 * server keeps the public port answering with a bilingual "we're updating"
 * page (503 + Retry-After), so visitors and Cloudflare never see a dead port.
 *
 * Plain Node, no packages (node_modules may be half-installed meanwhile):
 *   node scripts/windows/lib/fallback-page.mjs --port 3000 --host 127.0.0.1 --parent <pid>
 *        [--page public/maintenance.html] [--max-minutes 180]
 *
 * --page is the supervisor's own maintenance page (the same one visitors see
 * from the front proxy); when it can't be read, the built-in copy below is used.
 * It exits by itself when the parent process (the update script) is gone or
 * after --max-minutes, so it can never keep the port from the real server.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const port = Number(arg("port", "3000"));
const host = arg("host", "127.0.0.1");
const parent = Number(arg("parent", "0"));
const maxMinutes = Number(arg("max-minutes", "180"));

const PAGE = `<!doctype html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="30">
<meta name="robots" content="noindex">
<title>JKN Motors – trwa aktualizacja / update in progress</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #0a0a0b; color: #f3f3f1; font-family: "Helvetica Neue", Arial, sans-serif; font-size: 17px; line-height: 1.6; }
  main { width: 100%; max-width: 560px; padding: 32px 16px; }
  .eyebrow { display: flex; align-items: center; gap: 12px; font-size: 13px; font-weight: 600; letter-spacing: 0.32em;
    text-transform: uppercase; color: #a6a6ab; }
  .speed { display: inline-flex; gap: 4px; transform: skewX(-14deg); }
  .speed i { display: block; height: 3px; background: #c8102e; }
  .speed i:nth-child(1) { width: 28px; } .speed i:nth-child(2) { width: 18px; } .speed i:nth-child(3) { width: 10px; }
  h1 { margin: 16px 0 12px; font-size: 40px; font-weight: 900; font-style: italic; font-stretch: 125%;
    letter-spacing: -0.02em; line-height: 0.92; text-transform: uppercase; }
  h2 { margin: 0 0 8px; font-size: 22px; font-weight: 800; font-style: italic; line-height: 1.15; }
  p { margin: 0 0 12px; color: #f3f3f1; }
  .muted { color: #a6a6ab; font-size: 15px; }
  hr { border: 0; border-top: 1px solid #2a2a2e; margin: 28px 0; }
</style>
</head>
<body>
<main>
  <div class="eyebrow"><span class="speed" aria-hidden="true"><i></i><i></i><i></i></span>JKN Motors</div>
  <section lang="pl">
    <h1>Trwa aktualizacja</h1>
    <p>Aplikacja będzie znów dostępna za kilka minut. Przepraszamy za utrudnienia.</p>
    <p class="muted">Strona odświeży się sama. W pilnej sprawie zadzwoń do warsztatu.</p>
  </section>
  <hr>
  <section lang="en">
    <h2>We're performing an update</h2>
    <p>The app will be back up in a few minutes. Sorry for the inconvenience.</p>
    <p class="muted">This page refreshes by itself. If it's urgent, please call the workshop.</p>
  </section>
</main>
</body>
</html>
`;

function loadPage() {
  const file = arg("page", "");
  if (!file) return PAGE;
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    console.error(`[fallback-page] ${file} not readable (${err.message}); using the built-in page`);
    return PAGE;
  }
}
const page = loadPage();

const server = createServer((req, res) => {
  const headers = { "Cache-Control": "no-store", "Retry-After": "60" };
  if ((req.url ?? "").startsWith("/api/health")) {
    // Not the app's {"status":"ok"|"error"}: the Windows scripts and npm run control keep waiting.
    res.writeHead(503, { ...headers, "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "maintenance", state: "update" }));
    return;
  }
  res.writeHead(503, { ...headers, "Content-Type": "text/html; charset=utf-8" });
  res.end(req.method === "HEAD" ? undefined : page);
});

server.on("error", (err) => {
  console.error(`[fallback-page] ${err.message}`);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`[fallback-page] maintenance page on http://${host}:${port}`);
});

function parentAlive() {
  if (!parent) return true;
  try {
    process.kill(parent, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

const startedAt = Date.now();
setInterval(() => {
  if (!parentAlive() || Date.now() - startedAt > maxMinutes * 60_000) process.exit(0);
}, 2_000);
