import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

/**
 * public/sw.js, run in a sandbox with fake caches and fetch: which page a
 * phone shows when opening the app while the server is restarting, the
 * computer is off (Cloudflare 52x) or the phone itself is offline.
 */

const SOURCE = readFileSync("public/sw.js", "utf8");
const VERSION = /const VERSION = "([^"]+)"/.exec(SOURCE)![1];
const ORIGIN = "https://app.jknmotors.test";

type Req = { url: string; method?: string; mode?: string };
const urlOf = (input: string | Req) => new URL(typeof input === "string" ? input : input.url, ORIGIN).href;

function worker(options: { online?: boolean; network: (url: string) => Promise<Response> }) {
  const stores = new Map<string, Map<string, Response>>();
  const store = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  const cacheApi = (name: string) => ({
    match: async (req: string | Req) => store(name).get(urlOf(req))?.clone(),
    put: async (req: string | Req, res: Response) => void store(name).set(urlOf(req), res),
    addAll: async (urls: string[]) => {
      for (const u of urls) store(name).set(urlOf(u), new Response(`precached ${u}`));
    },
    keys: async () => [...store(name).keys()].map((url) => ({ url })),
    delete: async (req: string | Req) => store(name).delete(urlOf(req)),
  });
  const caches = {
    open: async (name: string) => cacheApi(name),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (req: string | Req, opts?: { cacheName?: string }) => {
      for (const [name, entries] of stores) {
        if (opts?.cacheName && opts.cacheName !== name) continue;
        const hit = entries.get(urlOf(req));
        if (hit) return hit.clone();
      }
      return undefined;
    },
  };
  const listeners: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { href: `${ORIGIN}/sw.js`, origin: ORIGIN },
    navigator: { onLine: options.online ?? true },
    addEventListener: (type: string, fn: (event: unknown) => void) => (listeners[type] = fn),
    skipWaiting: () => undefined,
  };
  const fetch = (input: string | Req) => {
    const url = urlOf(input);
    if (url.endsWith("/api/health/build")) return Promise.resolve(Response.json({ build: "b1" }));
    return options.network(url);
  };
  vm.runInNewContext(SOURCE, { self, caches, fetch, Response, URL, Date, Promise, JSON, Set, Math, console });

  const precached = cacheApi(`${VERSION}-static`);
  return {
    caches,
    install: async () => {
      let done: Promise<unknown> = Promise.resolve();
      listeners.install({ waitUntil: (p: Promise<unknown>) => (done = p) });
      await done;
      return [...store(`${VERSION}-static`).keys()].map((u) => new URL(u).pathname);
    },
    seed: async () => {
      await precached.put("/offline.html", new Response("offline page"));
      await precached.put("/maintenance.html", new Response("maintenance page", { headers: { "X-JKN-Maintenance": "1" } }));
      await cacheApi(`${VERSION}-pages`).put(`${ORIGIN}/klienci/1`, new Response("cached customer"));
    },
    open: async (path: string) => {
      let answer: Promise<Response> | undefined;
      listeners.fetch({
        request: { url: `${ORIGIN}${path}`, method: "GET", mode: "navigate" },
        respondWith: (p: Promise<Response>) => (answer = p),
        waitUntil: () => undefined,
      });
      return (await answer!).text();
    },
  };
}

const down = () => Promise.reject(new TypeError("Failed to fetch"));
const status = (code: number, headers: Record<string, string> = {}) => () => Promise.resolve(new Response(`origin ${code}`, { status: code, headers }));

describe("service worker (public/sw.js)", () => {
  it("precaches the maintenance page next to the offline page", async () => {
    const paths = await worker({ network: down }).install();
    expect(paths).toContain("/maintenance.html");
    expect(paths).toContain("/offline.html");
  });

  it("server unreachable while the phone is online: the maintenance page", async () => {
    const sw = worker({ online: true, network: down });
    await sw.seed();
    expect(await sw.open("/terminarz")).toBe("maintenance page");
  });

  it("phone offline: the offline page", async () => {
    const sw = worker({ online: false, network: down });
    await sw.seed();
    expect(await sw.open("/terminarz")).toBe("offline page");
  });

  it("a recently opened record stays readable either way", async () => {
    for (const network of [down, status(530)]) {
      const sw = worker({ network });
      await sw.seed();
      expect(await sw.open("/klienci/1")).toBe("cached customer");
    }
  });

  it("Cloudflare can't reach the computer (52x) or a 502/504: the cached maintenance page", async () => {
    for (const code of [502, 504, 521, 530]) {
      const sw = worker({ network: status(code) });
      await sw.seed();
      expect(await sw.open("/")).toBe("maintenance page");
    }
  });

  it("the front proxy's own maintenance answer is shown as it came", async () => {
    const sw = worker({ network: status(503, { "X-JKN-Maintenance": "1" }) });
    await sw.seed();
    expect(await sw.open("/")).toBe("origin 503");
  });

  it("normal answers pass through", async () => {
    const sw = worker({ network: status(200) });
    await sw.seed();
    expect(await sw.open("/")).toBe("origin 200");
    const notFound = worker({ network: status(404) });
    await notFound.seed();
    expect(await notFound.open("/nie-ma")).toBe("origin 404");
  });
});
