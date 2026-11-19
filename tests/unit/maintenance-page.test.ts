import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWorker } from "../../scripts/lib/cf-worker";
import worker from "../../deploy/cloudflare/maintenance-worker.js";

/**
 * public/maintenance.html: bilingual, self-contained, checks by itself when
 * the app is back; and the Cloudflare Worker's copy of it stays identical.
 */

const PAGE = readFileSync("public/maintenance.html", "utf8");
const WORKER_SOURCE = readFileSync("deploy/cloudflare/maintenance-worker.js", "utf8");

describe("public/maintenance.html", () => {
  it("says it in Polish first, then in English", () => {
    const pl = PAGE.indexOf('<section lang="pl"');
    const en = PAGE.indexOf('<section lang="en"');
    expect(pl).toBeGreaterThan(0);
    expect(en).toBeGreaterThan(pl);
    expect(PAGE).toContain(">Trwa aktualizacja</h1>");
    expect(PAGE).toContain("Właśnie aktualizujemy aplikację JKN Motors. Wrócimy za kilka minut — Twoje dane są bezpieczne.");
    expect(PAGE).toContain(">We're updating</h2>");
    expect(PAGE).toContain("We're performing an update to the JKN Motors app. We'll be back in a few minutes — your data is safe.");
    expect(PAGE).toContain("<title>Trwa aktualizacja · We're updating · JKN Motors</title>");
  });

  it("loads nothing from anywhere (no files, fonts or other sites)", () => {
    expect(PAGE).not.toMatch(/<link[^>]+rel="stylesheet"/i);
    expect(PAGE).not.toMatch(/@import|@font-face|url\(/i);
    expect(PAGE).not.toMatch(/<(img|script|iframe)[^>]+src=/i);
    // The only address in it is the SVG namespace.
    expect([...PAGE.matchAll(/https?:\/\/[^"'\s)]+/g)].map((m) => m[0])).toEqual(["http://www.w3.org/2000/svg"]);
    expect(PAGE).toContain('<link rel="icon" href="data:," />');
  });

  it("has a 48 px refresh button and a live status line", () => {
    expect(PAGE).toMatch(/\.btn \{[^}]*min-height: 48px/);
    expect(PAGE).toContain('id="retry" href="/"');
    expect(PAGE).toContain('role="status"');
    expect(PAGE).toContain("Sprawdzamy ponownie…");
    expect(PAGE).toContain("Checking again…");
  });

  it("asks the server every 10 s and reloads when it is back; without JavaScript it refreshes every 30 s", () => {
    expect(PAGE).toContain('fetch("/api/health/build", { cache: "no-store"');
    expect(PAGE).toContain("setInterval(check, 10000)");
    expect(PAGE).toContain('<noscript><meta http-equiv="refresh" content="30" /></noscript>');
  });
});

describe("Cloudflare Worker (deploy/cloudflare/maintenance-worker.js)", () => {
  it("carries the current maintenance page (run npx tsx scripts/build-cf-worker.ts after editing it)", () => {
    expect(renderWorker(WORKER_SOURCE, PAGE)).toBe(WORKER_SOURCE.replace(/\r\n?/g, "\n"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const page = (path = "/warsztat") => new Request(`https://app.jknmotors.test${path}`, { headers: { Accept: "text/html" } });

  it("passes the app's answers on unchanged", async () => {
    const answer = new Response("<p>app</p>", { status: 200 });
    vi.stubGlobal("fetch", vi.fn(async () => answer));
    expect(await worker.fetch(page())).toBe(answer);
  });

  it("shows the maintenance page when the computer can't be reached", async () => {
    for (const status of [502, 503, 504, 521, 530]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("cloudflare error", { status })));
      const res = await worker.fetch(page());
      expect(res.status).toBe(503);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(res.headers.get("Retry-After")).toBe("15");
      expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'sha256-");
      expect(await res.text()).toContain("Trwa aktualizacja");
    }
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network"))));
    expect((await worker.fetch(page())).status).toBe(503);
  });

  it("passes the supervisor's own maintenance page on, and leaves API errors alone", async () => {
    const own = new Response("own page", { status: 503, headers: { "X-JKN-Maintenance": "1" } });
    vi.stubGlobal("fetch", vi.fn(async () => own));
    expect(await worker.fetch(page())).toBe(own);

    const apiError = new Response("{}", { status: 502 });
    vi.stubGlobal("fetch", vi.fn(async () => apiError));
    expect(await worker.fetch(new Request("https://app.jknmotors.test/api/health", { headers: { Accept: "application/json" } }))).toBe(apiError);

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network"))));
    const res = await worker.fetch(new Request("https://app.jknmotors.test/api/upload", { method: "POST", body: "x" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "maintenance" });
  });

  it("serves /maintenance.html itself, so the service worker can cache it while the computer is off", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await worker.fetch(new Request("https://app.jknmotors.test/maintenance.html"));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("We're updating");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
