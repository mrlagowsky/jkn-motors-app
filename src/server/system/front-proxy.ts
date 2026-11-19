import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline, type Duplex } from "node:stream";

/**
 * The front proxy of the production supervisor (`npm run serve`,
 * scripts/serve.ts). The supervisor owns the public port (BIND_HOST:PORT) from
 * the moment it starts; the web server (next start) listens on
 * 127.0.0.1:WEB_INTERNAL_PORT behind it. While the web server is ready, every
 * request is passed through unchanged and unbuffered in both directions (RSC
 * streaming, tus uploads under /api/upload, media under /api/m, websockets).
 * Otherwise — starting, restarting, maintenance mode, a configuration or
 * database problem, a crash — visitors get the bilingual maintenance page
 * (public/maintenance.html) instead of a connection error.
 *
 * No next/* imports: the supervisor runs outside Next.js, and the tests start
 * this with throwaway servers.
 */

/** Marks a maintenance answer, so the service worker (public/sw.js) and the Cloudflare Worker pass it on as it is. */
export const MAINTENANCE_HEADER = "X-JKN-Maintenance";
/** Seconds a client should wait before trying again (Retry-After). */
export const RETRY_AFTER_SECONDS = 15;
export const MAINTENANCE_PATH = "/maintenance.html";

/** Whether to pass requests to the web server now, and the state reported by /api/health while not. */
export type ProxyGate = () => { open: boolean; state: string };

export type MaintenancePage = {
  /** The page with LF line endings (what browsers hash for the CSP). */
  html: string;
  /** A strict Content-Security-Policy that allows exactly the page's inline scripts. */
  csp: string;
};

/** Used when public/maintenance.html can't be read: same message, no script. */
const FALLBACK_HTML = `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="30"><title>Trwa aktualizacja · We're updating · JKN Motors</title>
<style>body{margin:0;padding:32px 16px;background:#0a0a0b;color:#f3f3f1;font:400 17px/1.6 Arial,sans-serif}main{max-width:28rem;margin:0 auto}h1,h2{font-weight:900;font-style:italic;text-transform:uppercase;line-height:.95}p{color:#a6a6ab}</style>
</head><body><main>
<section lang="pl"><h1>Trwa aktualizacja</h1><p>Właśnie aktualizujemy aplikację JKN Motors. Wrócimy za kilka minut — Twoje dane są bezpieczne.</p></section>
<section lang="en"><h2>We're updating</h2><p>We're performing an update to the JKN Motors app. We'll be back in a few minutes — your data is safe.</p></section>
</main></body></html>
`;

/**
 * The page and its CSP. Browsers hash an inline script's text after turning
 * CRLF into LF, so the page is served with LF endings (a Windows checkout
 * has CRLF) and hashed the same way.
 */
export function maintenancePage(source: string): MaintenancePage {
  const html = source.replace(/\r\n?/g, "\n");
  const hashes = [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(
    (m) => `'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`,
  );
  const csp = [
    "default-src 'none'",
    `script-src ${hashes.length ? hashes.join(" ") : "'none'"}`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return { html, csp };
}

/** public/maintenance.html (read again on every start of the app, so an update brings its new text). */
export function loadMaintenancePage(file: string, log?: (line: string) => void): MaintenancePage {
  try {
    return maintenancePage(readFileSync(file, "utf8"));
  } catch (err) {
    log?.(`maintenance page not readable (${err instanceof Error ? err.message : err}); using the built-in text`);
    return maintenancePage(FALLBACK_HTML);
  }
}

// ---- Headers ---------------------------------------------------------------

/** Headers that describe one connection, not the message: never passed on (RFC 9110 §7.6.1). */
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

/** The hop-by-hop headers of a message: the fixed list plus those its Connection header names. */
function hopByHop(connection: string | string[] | undefined): Set<string> {
  const names = new Set(HOP_BY_HOP);
  for (const token of [connection ?? []].flat().join(",").split(",")) {
    const name = token.trim().toLowerCase();
    if (name) names.add(name);
  }
  return names;
}

/** "::ffff:1.2.3.4" (an IPv4 client on a dual-stack socket) → "1.2.3.4". */
function peerAddress(address: string | undefined): string {
  if (!address) return "unknown";
  return /^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/i.test(address) ? address.slice(7) : address;
}

/**
 * The request headers for the web server: hop-by-hop headers dropped, Host
 * kept, the connecting address appended to X-Forwarded-For (the right-most
 * entry is always the address that connected to this proxy, whatever the
 * client sent), X-Forwarded-Proto / X-Forwarded-Host added only when nothing
 * in front (Cloudflare Tunnel, Caddy) set them.
 */
export function forwardedRequestHeaders(req: IncomingMessage, options: { upgrade?: boolean } = {}): OutgoingHttpHeaders {
  const source: IncomingHttpHeaders = req.headers;
  const drop = hopByHop(source.connection);
  // Framing and routing stay, whatever Connection lists.
  drop.delete("host");
  drop.delete("content-length");
  // This server already answered "100 Continue" (Node does it by itself).
  if (!options.upgrade) drop.add("expect");
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && !drop.has(name)) out[name] = value;
  }
  if (options.upgrade) {
    out.connection = "Upgrade";
    if (source.upgrade) out.upgrade = source.upgrade;
  } else if (source["transfer-encoding"] !== undefined && source["content-length"] === undefined) {
    // A body without a length: Node passes it on chunked again.
    out["transfer-encoding"] = "chunked";
  }
  const peer = peerAddress(req.socket.remoteAddress);
  const prior = source["x-forwarded-for"];
  out["x-forwarded-for"] = prior ? `${prior}, ${peer}` : peer;
  if (source["x-forwarded-proto"] === undefined) out["x-forwarded-proto"] = (req.socket as { encrypted?: boolean }).encrypted ? "https" : "http";
  if (source["x-forwarded-host"] === undefined && source.host) out["x-forwarded-host"] = source.host;
  return out;
}

/** The web server's response headers without its hop-by-hop ones, as a raw [name, value, …] list (keeps repeated Set-Cookie). */
export function forwardedResponseHeaders(res: IncomingMessage): string[] {
  const drop = hopByHop(res.headers.connection);
  const out: string[] = [];
  for (let i = 0; i < res.rawHeaders.length; i += 2) {
    if (!drop.has(res.rawHeaders[i].toLowerCase())) out.push(res.rawHeaders[i], res.rawHeaders[i + 1]);
  }
  return out;
}

function pathOf(url: string | undefined): string {
  const raw = url ?? "/";
  if (raw.startsWith("/")) return raw.split("?")[0];
  try {
    return new URL(raw).pathname;
  } catch {
    return raw;
  }
}

const isRead = (method: string | undefined) => method === "GET" || method === "HEAD";
const hasBody = (req: IncomingMessage) =>
  req.headers["transfer-encoding"] !== undefined || (req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0");
const wantsPage = (req: IncomingMessage) =>
  (req.headers.accept ?? "").includes("text/html") || req.headers["sec-fetch-mode"] === "navigate" || req.headers["sec-fetch-dest"] === "document";

// ---- The proxy -------------------------------------------------------------

export type FrontProxyOptions = {
  /** The web server's port on 127.0.0.1 (it may change when .env is fixed and re-read). */
  upstreamPort: () => number;
  gate: ProxyGate;
  page: MaintenancePage;
  log?: (line: string) => void;
};

export class FrontProxy {
  readonly server: http.Server;
  private readonly agent: http.Agent;
  private page: MaintenancePage;
  private readonly tunnels = new Set<Duplex>();
  private lastFailureLog = 0;

  constructor(private readonly options: FrontProxyOptions) {
    this.page = options.page;
    // Idle connections to the web server are reused. With `timeout` set, Node
    // closes an idle one a second before the web server's own Keep-Alive
    // timeout (which it announces), instead of reusing a closed connection.
    this.agent = new http.Agent({ keepAlive: true, timeout: 60_000, maxFreeSockets: 64 });
    this.server = http.createServer(
      {
        // Long uploads (videos over the workshop's upload link) must never be cut off.
        requestTimeout: 0,
        headersTimeout: 60_000,
        // Longer than cloudflared's 90 s idle timeout, so the tunnel never reuses a connection just closed here.
        keepAliveTimeout: 95_000,
      },
      (req, res) => this.onRequest(req, res),
    );
    this.server.keepAliveTimeout = 95_000;
    this.server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => this.onUpgrade(req, socket, head));
    // Errors of a running server (listen() reports its own); without a listener one would end the supervisor.
    this.server.on("error", (err) => {
      if (this.server.listening) this.options.log?.(`front proxy error: ${err.message}`);
    });
  }

  /** Start listening; rejects (e.g. EADDRINUSE) without side effects, so it can be tried again. */
  listen(port: number, host: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        this.server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(port, host);
    });
  }

  get listening() {
    return this.server.listening;
  }

  /** The port actually bound (tests listen on port 0). */
  port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  setPage(page: MaintenancePage) {
    this.page = page;
  }

  /** Stop accepting connections; requests in flight continue. */
  stopListening() {
    if (this.server.listening) this.server.close();
    this.server.closeIdleConnections();
  }

  /** Drop every remaining connection (the supervisor is exiting). */
  destroy() {
    this.stopListening();
    this.server.closeAllConnections();
    for (const socket of this.tunnels) socket.destroy();
    this.tunnels.clear();
    this.agent.destroy();
  }

  private onRequest(req: IncomingMessage, res: ServerResponse) {
    // The service worker precaches this page, so it is there even when the computer is off.
    if (isRead(req.method) && pathOf(req.url) === MAINTENANCE_PATH) {
      this.sendPage(req, res, 200);
      return;
    }
    const gate = this.options.gate();
    if (!gate.open) {
      this.sendMaintenance(req, res, gate.state);
      return;
    }
    this.forward(req, res, false);
  }

  private forward(req: IncomingMessage, res: ServerResponse, retried: boolean) {
    const body = hasBody(req);
    const upstream = http.request({
      host: "127.0.0.1",
      port: this.options.upstreamPort(),
      method: req.method,
      path: req.url,
      headers: forwardedRequestHeaders(req),
      agent: this.agent,
    });
    let clientGone = false;
    let responded = false;
    // The visitor went away (closed the tab, cancelled an upload): stop the web server's work too.
    const onClientClose = () => {
      if (res.writableFinished) return;
      clientGone = true;
      upstream.destroy();
    };
    const onRequestError = () => {
      clientGone = true;
      upstream.destroy();
    };
    res.once("close", onClientClose);
    req.once("error", onRequestError);

    upstream.on("response", (upRes) => {
      responded = true;
      try {
        res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, forwardedResponseHeaders(upRes));
        // Headers go out now, not with the first body chunk (streamed pages, long requests).
        res.flushHeaders();
      } catch (err) {
        // A header Node refuses to send: drop this request, never the supervisor.
        this.options.log?.(`response from the web server not passed on: ${err instanceof Error ? err.message : err}`);
        upstream.destroy();
        res.destroy();
        return;
      }
      pipeline(upRes, res, (err) => {
        if (err) {
          // The web server died mid-answer, or the visitor left: a cut connection, never a truncated "success".
          upstream.destroy();
          res.destroy();
        }
      });
    });

    upstream.on("error", (err: NodeJS.ErrnoException) => {
      if (clientGone) return;
      if (responded || res.headersSent) {
        res.destroy();
        return;
      }
      // An idle kept-alive connection closed by the web server just as it was reused: try a bodyless request once more.
      if (!retried && !body && upstream.reusedSocket && err.code === "ECONNRESET") {
        res.off("close", onClientClose);
        req.off("error", onRequestError);
        this.forward(req, res, true);
        return;
      }
      this.noteFailure(err);
      this.sendMaintenance(req, res, this.options.gate().state);
    });

    if (body) req.pipe(upstream);
    else upstream.end();
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on("error", () => socket.destroy());
    const gate = this.options.gate();
    if (!gate.open) {
      rejectUpgrade(socket);
      return;
    }
    const upstream = http.request({
      host: "127.0.0.1",
      port: this.options.upstreamPort(),
      method: req.method,
      path: req.url,
      headers: forwardedRequestHeaders(req, { upgrade: true }),
      agent: false,
    });
    let upgraded = false;
    socket.once("close", () => {
      if (!upgraded) upstream.destroy();
    });
    upstream.on("upgrade", (upRes, upSocket, upHead) => {
      upgraded = true;
      if (socket.destroyed) {
        upSocket.destroy();
        return;
      }
      socket.write(responseHead(upRes, upRes.rawHeaders));
      if (upHead.length) socket.write(upHead);
      if (head.length) upSocket.write(head);
      this.tunnels.add(socket);
      const close = () => {
        this.tunnels.delete(socket);
        socket.destroy();
        upSocket.destroy();
      };
      upSocket.on("error", close);
      upSocket.on("close", close);
      socket.on("close", close);
      upSocket.pipe(socket);
      socket.pipe(upSocket);
    });
    // The web server answered without switching protocols: pass that answer on and close.
    upstream.on("response", (upRes) => {
      socket.write(responseHead(upRes, [...forwardedResponseHeaders(upRes), "Connection", "close"]));
      upRes.pipe(socket);
    });
    upstream.on("error", (err: NodeJS.ErrnoException) => {
      if (upgraded) return;
      this.noteFailure(err);
      if (!socket.destroyed) rejectUpgrade(socket);
    });
    upstream.end();
  }

  private sendMaintenance(req: IncomingMessage, res: ServerResponse, state: string) {
    if (res.headersSent || res.writableEnded) return;
    // A body the web server never read (an upload): close instead of reading it all.
    if (hasBody(req)) res.setHeader("Connection", "close");
    const path = pathOf(req.url);
    if (isRead(req.method) && (path === "/api/health" || path === "/api/health/")) {
      sendJson(req, res, { status: "maintenance", state });
    } else if (isRead(req.method) && wantsPage(req)) {
      this.sendPage(req, res, 503);
    } else {
      sendJson(req, res, { error: "maintenance" });
    }
  }

  private sendPage(req: IncomingMessage, res: ServerResponse, status: 200 | 503) {
    const body = Buffer.from(this.page.html, "utf8");
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
      "Content-Security-Policy": this.page.csp,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
      [MAINTENANCE_HEADER]: "1",
      ...(status === 503 ? { "Retry-After": String(RETRY_AFTER_SECONDS) } : {}),
    });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  private noteFailure(err: NodeJS.ErrnoException) {
    // One line per burst: every visitor's request fails the same way while the web server is down.
    if (Date.now() - this.lastFailureLog < 10_000) return;
    this.lastFailureLog = Date.now();
    this.options.log?.(`the web server didn't answer (${err.code ?? err.message}): showing the maintenance page`);
  }
}

function sendJson(req: IncomingMessage, res: ServerResponse, value: object) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  res.writeHead(503, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "Retry-After": String(RETRY_AFTER_SECONDS),
    "X-Content-Type-Options": "nosniff",
    [MAINTENANCE_HEADER]: "1",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

function responseHead(res: IncomingMessage, rawHeaders: string[]): string {
  let head = `HTTP/1.1 ${res.statusCode ?? 502} ${res.statusMessage ?? ""}\r\n`;
  for (let i = 0; i < rawHeaders.length; i += 2) head += `${rawHeaders[i]}: ${rawHeaders[i + 1]}\r\n`;
  return `${head}\r\n`;
}

function rejectUpgrade(socket: Duplex) {
  const body = JSON.stringify({ error: "maintenance" });
  socket.end(
    "HTTP/1.1 503 Service Unavailable\r\n" +
      "Content-Type: application/json; charset=utf-8\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      `Retry-After: ${RETRY_AFTER_SECONDS}\r\n` +
      `${MAINTENANCE_HEADER}: 1\r\n` +
      "Connection: close\r\n\r\n" +
      body,
  );
}
