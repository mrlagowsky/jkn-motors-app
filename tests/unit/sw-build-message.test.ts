import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

/**
 * public/sw.js tells open pages that the server runs a new build (F9, after
 * an update), so the build watcher (components/pwa/build-watcher.tsx) can
 * reload them or offer to: {type: "jkn:new-build", build} to every window.
 */

const SOURCE = readFileSync("public/sw.js", "utf8");
const ORIGIN = "https://app.jknmotors.test";

type Req = { url: string; method?: string; mode?: string };
const urlOf = (input: string | Req) => new URL(typeof input === "string" ? input : input.url, ORIGIN).href;

function worker() {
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
    match: async (req: string | Req) => {
      for (const entries of stores.values()) {
        const hit = entries.get(urlOf(req));
        if (hit) return hit.clone();
      }
      return undefined;
    },
  };
  const state = { build: "b1", clock: 1_000_000 };
  const posted: { client: number; message: unknown }[] = [];
  const windows = [0, 1].map((i) => ({ postMessage: (message: unknown) => posted.push({ client: i, message }) }));
  const listeners: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { href: `${ORIGIN}/sw.js`, origin: ORIGIN },
    navigator: { onLine: true },
    addEventListener: (type: string, fn: (event: unknown) => void) => (listeners[type] = fn),
    skipWaiting: () => undefined,
    clients: {
      claim: async () => undefined,
      matchAll: async (opts: { type?: string }) => (opts.type === "window" ? windows : []),
    },
  };
  const fetch = (input: string | Req) => {
    if (urlOf(input).endsWith("/api/health/build")) return Promise.resolve(Response.json({ build: state.build }));
    return Promise.resolve(new Response("page"));
  };
  class FakeDate extends Date {
    static now() {
      return state.clock;
    }
  }
  vm.runInNewContext(SOURCE, { self, caches, fetch, Response, URL, Date: FakeDate, Promise, JSON, Set, Math, console });

  const run = async (type: string, event: Record<string, unknown> = {}) => {
    const pending: Promise<unknown>[] = [];
    listeners[type]({ ...event, waitUntil: (p: Promise<unknown>) => pending.push(p), respondWith: (p: Promise<unknown>) => pending.push(p) });
    await Promise.all(pending);
  };
  return {
    state,
    posted,
    activate: () => run("activate"),
    navigate: (path: string) => run("fetch", { request: { url: `${ORIGIN}${path}`, method: "GET", mode: "navigate" } }),
  };
}

describe("service worker: a new build is announced to open pages", () => {
  it("first build seen: remembered, nothing to announce", async () => {
    const sw = worker();
    await sw.activate();
    expect(sw.posted).toEqual([]);
  });

  it("the build changed since the last check: every window gets {type: 'jkn:new-build', build}", async () => {
    const sw = worker();
    await sw.activate();
    sw.state.build = "b2";
    // Within the 10-minute throttle nothing is asked.
    sw.state.clock += 60_000;
    await sw.navigate("/szukaj");
    expect(sw.posted).toEqual([]);
    sw.state.clock += 10 * 60_000;
    await sw.navigate("/szukaj");
    expect(sw.posted).toEqual([
      { client: 0, message: { type: "jkn:new-build", build: "b2" } },
      { client: 1, message: { type: "jkn:new-build", build: "b2" } },
    ]);
    // Same build next time: announced once only.
    sw.state.clock += 11 * 60_000;
    await sw.navigate("/szukaj");
    expect(sw.posted).toHaveLength(2);
  });
});
