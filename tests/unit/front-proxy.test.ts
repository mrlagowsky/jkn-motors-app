import { createHash } from "node:crypto";
import { once } from "node:events";
import http, { type IncomingHttpHeaders } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FrontProxy, loadMaintenancePage, MAINTENANCE_HEADER, maintenancePage } from "@/server/system/front-proxy";

/**
 * The supervisor's front proxy against throwaway servers on port 0: requests
 * pass through unbuffered with the forwarding headers, and anything the web
 * server can't answer becomes the maintenance page (HTML) or a 503 JSON.
 */

type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: string };

const seen: Seen[] = [];
let releaseStream: () => void = () => undefined;
let firstUploadChunk: () => void = () => undefined;
let slowClosed: () => void = () => undefined;

const upstream = http.createServer((req, res) => {
  const url = req.url ?? "/";
  if (url === "/stream") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("first;");
    releaseStream = () => res.end("second");
    return;
  }
  if (url === "/die") {
    res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": "100" });
    res.write("partial");
    setTimeout(() => req.socket.destroy(), 20);
    return;
  }
  if (url === "/slow") {
    seen.push({ method: req.method ?? "", url, headers: req.headers, body: "" });
    res.on("close", () => slowClosed());
    return;
  }
  let body = "";
  let first = true;
  req.on("data", (chunk: Buffer) => {
    body += chunk.toString("utf8");
    if (first && url === "/upload") firstUploadChunk();
    first = false;
  });
  req.on("end", () => {
    seen.push({ method: req.method ?? "", url, headers: req.headers, body });
    res.writeHead(200, [
      "Content-Type",
      "application/json",
      "Set-Cookie",
      "a=1; Path=/",
      "Set-Cookie",
      "b=2; Path=/",
      "X-Upstream",
      "yes",
      "Connection",
      "x-secret",
      "X-Secret",
      "hop-by-hop",
    ]);
    res.end(JSON.stringify({ method: req.method, url, body }));
  });
});
upstream.on("upgrade", (_req, socket: Socket) => {
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n");
  socket.on("data", (data) => socket.write(data));
  // HTTP servers keep sockets half-open: close this side too, or close() below waits forever.
  socket.on("end", () => socket.end());
  socket.on("error", () => socket.destroy());
});

let upstreamPort = 0;
let gate = { open: true, state: "running" };
let target = () => upstreamPort;
const page = loadMaintenancePage("public/maintenance.html");
const proxy = new FrontProxy({ upstreamPort: () => target(), gate: () => gate, page });
let proxyPort = 0;

beforeAll(async () => {
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  upstreamPort = (upstream.address() as AddressInfo).port;
  await proxy.listen(0, "127.0.0.1");
  proxyPort = proxy.port();
});

afterAll(async () => {
  proxy.destroy();
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
});

afterEach(() => {
  seen.length = 0;
  gate = { open: true, state: "running" };
  target = () => upstreamPort;
});

type Result = { status: number; headers: IncomingHttpHeaders; body: string; complete: boolean };

function send(options: { method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<Result> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: proxyPort, method: options.method ?? "GET", path: options.path ?? "/", headers: options.headers, agent: false },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("error", () => undefined);
        res.on("close", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body, complete: res.complete }));
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

const html = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };

describe("passing requests through", () => {
  it("keeps Host, appends the connecting address to X-Forwarded-For and drops hop-by-hop headers", async () => {
    const res = await send({
      method: "POST",
      path: "/echo?x=1",
      headers: {
        host: "app.jknmotors.test",
        "x-forwarded-for": "203.0.113.9",
        connection: "keep-alive, x-hop",
        "x-hop": "secret",
        "keep-alive": "timeout=5",
        cookie: "jkn_session=abc",
        "content-type": "text/plain",
      },
      body: "hello",
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ method: "POST", url: "/echo?x=1", body: "hello" });
    const got = seen[0].headers;
    expect(got.host).toBe("app.jknmotors.test");
    expect(got["x-forwarded-for"]).toBe("203.0.113.9, 127.0.0.1");
    expect(got["x-forwarded-proto"]).toBe("http");
    expect(got["x-forwarded-host"]).toBe("app.jknmotors.test");
    expect(got.cookie).toBe("jkn_session=abc");
    expect(got["x-hop"]).toBeUndefined();
    expect(got["keep-alive"]).toBeUndefined();
    // Response: both cookies, end-to-end headers kept, the web server's hop-by-hop ones dropped.
    expect(res.headers["set-cookie"]).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(res.headers["x-upstream"]).toBe("yes");
    expect(res.headers["x-secret"]).toBeUndefined();
  });

  it("starts X-Forwarded-For with the connecting address and keeps what a proxy in front set", async () => {
    await send({ path: "/plain", headers: { host: "localhost:3000" } });
    expect(seen[0].headers["x-forwarded-for"]).toBe("127.0.0.1");
    await send({ path: "/plain", headers: { host: "localhost:3000", "x-forwarded-proto": "https", "x-forwarded-host": "app.jknmotors.test" } });
    expect(seen[1].headers["x-forwarded-proto"]).toBe("https");
    expect(seen[1].headers["x-forwarded-host"]).toBe("app.jknmotors.test");
  });

  it("streams the response: the first part arrives before the web server has finished", async () => {
    const body = await new Promise<string>((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port: proxyPort, path: "/stream", agent: false }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          // Only released once this chunk got through: a buffering proxy would hang here.
          if (!text) releaseStream();
          text += chunk;
        });
        res.on("end", () => resolve(text));
      });
      req.on("error", reject);
    });
    expect(body).toBe("first;second");
  });

  it("streams the request body: the web server reads it before the upload has finished", async () => {
    const arrived = new Promise<void>((resolve) => (firstUploadChunk = resolve));
    const result = new Promise<Result>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: proxyPort, method: "PATCH", path: "/upload", agent: false }, (res) => {
        let text = "";
        res.on("data", (chunk: Buffer) => (text += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text, complete: res.complete }));
      });
      req.on("error", reject);
      req.write("part1;");
      // Chunked, no Content-Length: the rest is only sent once the first part reached the web server.
      void arrived.then(() => req.end("part2"));
    });
    const res = await result;
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).body).toBe("part1;part2");
    expect(seen[0].headers["transfer-encoding"]).toBe("chunked");
  });

  it("cuts the visitor's connection when the web server dies mid-answer", async () => {
    const res = await send({ path: "/die" });
    expect(res.status).toBe(200);
    expect(res.complete).toBe(false);
  });

  it("stops the web server's request when the visitor goes away", async () => {
    const closed = new Promise<void>((resolve) => (slowClosed = resolve));
    const req = http.get({ host: "127.0.0.1", port: proxyPort, path: "/slow", agent: false });
    req.on("error", () => undefined);
    await expect.poll(() => seen.length).toBe(1);
    req.destroy();
    await closed;
  });

  it("pipes an upgraded connection (websocket) both ways", async () => {
    const echoed = await new Promise<string>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: proxyPort, path: "/ws", headers: { Connection: "Upgrade", Upgrade: "echo" }, agent: false });
      req.on("upgrade", (res, socket) => {
        expect(res.statusCode).toBe(101);
        socket.once("data", (data: Buffer) => {
          socket.destroy();
          resolve(data.toString());
        });
        socket.write("ping");
      });
      req.on("error", reject);
      req.end();
    });
    expect(echoed).toBe("ping");
  });

  it("has no request timeout that would cut a long upload", () => {
    expect(proxy.server.requestTimeout).toBe(0);
    expect(proxy.server.keepAliveTimeout).toBeGreaterThan(90_000);
  });
});

describe("while the app is unavailable", () => {
  it("answers a page with the maintenance page (503, not cached, strict CSP)", async () => {
    gate = { open: false, state: "restarting" };
    const res = await send({ path: "/warsztat", headers: html });
    expect(res.status).toBe(503);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["retry-after"]).toBe("15");
    expect(res.headers["x-robots-tag"]).toBe("noindex");
    expect(res.headers[MAINTENANCE_HEADER.toLowerCase()]).toBe("1");
    expect(res.body).toContain("Trwa aktualizacja");
    expect(res.body).toContain("We're updating");
    const csp = String(res.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    // The hash is of the script exactly as served.
    const script = /<script>([\s\S]*?)<\/script>/.exec(res.body)![1];
    expect(csp).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
    expect(seen).toHaveLength(0);
  });

  it("answers HEAD without a body", async () => {
    gate = { open: false, state: "maintenance" };
    const res = await send({ method: "HEAD", path: "/", headers: html });
    expect(res.status).toBe(503);
    expect(res.body).toBe("");
  });

  it("answers /api/health with the state, and everything else with a JSON error", async () => {
    gate = { open: false, state: "blocked" };
    const health = await send({ path: "/api/health", headers: html });
    expect(health.status).toBe(503);
    expect(JSON.parse(health.body)).toEqual({ status: "maintenance", state: "blocked" });
    const api = await send({ path: "/api/klienci", headers: { accept: "application/json" } });
    expect(api.status).toBe(503);
    expect(api.headers["retry-after"]).toBe("15");
    expect(JSON.parse(api.body)).toEqual({ error: "maintenance" });
    const post = await send({ method: "POST", path: "/warsztat", headers: { ...html, "content-type": "text/plain" }, body: "x" });
    expect(post.status).toBe(503);
    expect(JSON.parse(post.body)).toEqual({ error: "maintenance" });
    expect(post.headers.connection).toBe("close");
    expect(seen).toHaveLength(0);
  });

  it("refuses an upgrade with 503", async () => {
    gate = { open: false, state: "starting" };
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: proxyPort, path: "/ws", headers: { Connection: "Upgrade", Upgrade: "echo" }, agent: false });
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("upgrade", () => reject(new Error("upgraded")));
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(503);
  });

  it("shows the maintenance page when the web server doesn't accept connections", async () => {
    const closed = http.createServer();
    closed.listen(0, "127.0.0.1");
    await once(closed, "listening");
    const deadPort = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    target = () => deadPort;
    const res = await send({ path: "/", headers: html });
    expect(res.status).toBe(503);
    expect(res.body).toContain("Trwa aktualizacja");
    const api = await send({ path: "/api/health" });
    expect(JSON.parse(api.body)).toEqual({ status: "maintenance", state: "running" });
  });

  it("always serves /maintenance.html itself with 200 (the service worker caches it)", async () => {
    for (const open of [true, false]) {
      gate = { open, state: open ? "running" : "maintenance" };
      const res = await send({ path: "/maintenance.html?v=1" });
      expect(res.status).toBe(200);
      expect(res.headers["retry-after"]).toBeUndefined();
      expect(res.body).toContain("We're updating");
    }
    expect(seen).toHaveLength(0);
  });
});

describe("maintenancePage", () => {
  it("serves LF line endings and hashes the inline script as browsers do", () => {
    const p = maintenancePage("<p>a</p>\r\n<script>\r\nrun();\r\n</script>\r\n");
    expect(p.html).toBe("<p>a</p>\n<script>\nrun();\n</script>\n");
    expect(p.csp).toContain(`script-src 'sha256-${createHash("sha256").update("\nrun();\n").digest("base64")}'`);
  });

  it("allows no script when the page has none, and ignores external ones", () => {
    expect(maintenancePage("<p>a</p>").csp).toContain("script-src 'none'");
    expect(maintenancePage('<script src="/x.js"></script>').csp).toContain("script-src 'none'");
  });

  it("falls back to a built-in bilingual page when the file is missing", () => {
    const lines: string[] = [];
    const p = loadMaintenancePage("public/does-not-exist.html", (l) => lines.push(l));
    expect(p.html).toContain("Trwa aktualizacja");
    expect(p.html).toContain("We're updating");
    expect(lines).toHaveLength(1);
  });
});
