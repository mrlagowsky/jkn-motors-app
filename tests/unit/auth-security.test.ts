import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalMediaType } from "@/lib/media-types";
import { randomId } from "@/lib/uuid";
import { clientIp, ipRateKey, normalizeIp } from "@/server/auth/client-ip";
import { CUSTOMER_PREFIXES, httpsRedirectTarget, matchesPrefix, signInPageFor, STAFF_PREFIXES } from "@/server/auth/proxy-rules";
import { safeNext } from "@/server/auth/safe-next";
import { isPushEndpointAllowed } from "@/server/notify/push";

const headers = (h: Record<string, string>) => new Headers(h);

describe("safeNext: only same-site paths after sign-in", () => {
  it("keeps ordinary in-app paths", () => {
    expect(safeNext("/szukaj", "/x")).toBe("/szukaj");
    expect(safeNext("/klienci/123?tab=wizyty#historia", "/x")).toBe("/klienci/123?tab=wizyty#historia");
    expect(safeNext("/zespol/2fa?next=%2Fszukaj", "/x")).toBe("/zespol/2fa?next=%2Fszukaj");
  });

  it.each([
    ["tab", "/\t/evil.example"],
    ["newline", "/\n/evil.example"],
    ["carriage return", "/\r/evil.example"],
    ["protocol-relative", "//evil.example"],
    ["backslash", "/\\evil.example"],
    ["backslash after slash", "/\\/evil.example"],
    ["dot segments", "/x/..//evil.example"],
    ["absolute URL", "https://evil.example/"],
    ["scheme", "javascript:alert(1)"],
    ["DEL", "/\u007f/evil.example"],
    ["too long", `/${"a".repeat(600)}`],
  ])("refuses %s", (_name, value) => {
    expect(safeNext(value, "/garaz")).toBe("/garaz");
  });

  it("falls back for empty values", () => {
    expect(safeNext("", "/garaz")).toBe("/garaz");
    expect(safeNext(null, "")).toBe("");
    expect(safeNext(undefined, "/szukaj")).toBe("/szukaj");
  });

  it("never resolves to another origin", () => {
    for (const v of ["/%09/evil", "/%2F/evil", "/　/evil", "/.//evil", "/a/../../evil"]) {
      const out = safeNext(v, "/garaz");
      expect(new URL(out, "https://app.example").origin).toBe("https://app.example");
    }
  });
});

describe("clientIp: the address the trusted proxy saw, never one the client chose", () => {
  it("proxy: the right-most X-Forwarded-For entry", () => {
    expect(clientIp(headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }), "proxy")).toBe("203.0.113.7");
    expect(clientIp(headers({ "x-forwarded-for": "203.0.113.7" }), "proxy")).toBe("203.0.113.7");
    // IIS ARR appends ip:port.
    expect(clientIp(headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.7:51234" }), "proxy")).toBe("203.0.113.7");
    expect(clientIp(headers({}), "proxy")).toBeNull();
    expect(clientIp(headers({ "x-forwarded-for": "1.2.3.4, not-an-ip" }), "proxy")).toBeNull();
  });

  it("cloudflare: CF-Connecting-IP only", () => {
    expect(clientIp(headers({ "cf-connecting-ip": "2001:db8::7", "x-forwarded-for": "6.6.6.6" }), "cloudflare")).toBe("2001:db8::7");
    expect(clientIp(headers({ "x-forwarded-for": "6.6.6.6" }), "cloudflare")).toBeNull();
  });

  it("none: no address at all", () => {
    expect(clientIp(headers({ "x-forwarded-for": "203.0.113.7", "cf-connecting-ip": "203.0.113.7" }), "none")).toBeNull();
  });

  it("normalises ports, brackets and IPv4-mapped IPv6; rejects junk", () => {
    expect(normalizeIp(" 198.51.100.1 ")).toBe("198.51.100.1");
    expect(normalizeIp("[2001:DB8::1]:443")).toBe("2001:db8::1");
    expect(normalizeIp("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(normalizeIp("1.2.3.4.5")).toBeNull();
    expect(normalizeIp("<script>")).toBeNull();
    expect(normalizeIp("x".repeat(500))).toBeNull();
  });

  it("rate-limits IPv6 per /64", () => {
    expect(ipRateKey("203.0.113.7")).toBe("203.0.113.7");
    expect(ipRateKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(ipRateKey("2001:db8:1:2:bbbb:cccc:dddd:eeee")).toBe("2001:db8:1:2::/64");
    expect(ipRateKey("::1")).toBe("0:0:0:0::/64");
  });
});

describe("proxy rules", () => {
  it("every top-level staff and customer route is protected", () => {
    const dirs = (group: string) =>
      readdirSync(`src/app/(${group})`, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !/^[_(@[]/.test(d.name))
        .map((d) => `/${d.name}`);
    for (const path of dirs("staff")) expect(matchesPrefix(path, STAFF_PREFIXES), path).toBe(true);
    for (const path of dirs("customer")) expect(matchesPrefix(path, CUSTOMER_PREFIXES), path).toBe(true);
    expect(signInPageFor("/terminarz/abc")).toBe("/zespol/logowanie");
    // The workshop view's home and the check-in picker (1.1.0).
    expect(signInPageFor("/zadania")).toBe("/zespol/logowanie");
    expect(signInPageFor("/przyjecie")).toBe("/zespol/logowanie");
    expect(signInPageFor("/garaz")).toBe("/logowanie");
    expect(signInPageFor("/logowanie")).toBeNull();
    expect(signInPageFor("/szukajka")).toBeNull();
  });

  const app = "https://serwis.jknmotors.pl";
  it("sends plain http from the LAN to the public https address", () => {
    expect(httpsRedirectTarget({ appUrl: app, https: false, host: "192.168.1.20:3000", path: "/zespol/logowanie?next=%2Fszukaj" })).toBe(
      "https://serwis.jknmotors.pl/zespol/logowanie?next=%2Fszukaj",
    );
    expect(httpsRedirectTarget({ appUrl: app, https: false, host: "serwer-jkn:3000", path: "/" })).toBe("https://serwis.jknmotors.pl/");
  });

  it("leaves https, this computer, the public host and http-only installs alone", () => {
    expect(httpsRedirectTarget({ appUrl: app, https: true, host: "192.168.1.20:3000", path: "/" })).toBeNull();
    for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "jkn.localhost"]) {
      expect(httpsRedirectTarget({ appUrl: app, https: false, host, path: "/" })).toBeNull();
    }
    // A TLS proxy that doesn't say "https" must not loop.
    expect(httpsRedirectTarget({ appUrl: app, https: false, host: "serwis.jknmotors.pl", path: "/" })).toBeNull();
    // A demo over plain http on the LAN.
    expect(httpsRedirectTarget({ appUrl: "http://192.168.1.20:3000", https: false, host: "192.168.1.20:3000", path: "/" })).toBeNull();
    expect(httpsRedirectTarget({ appUrl: undefined, https: false, host: "192.168.1.20:3000", path: "/" })).toBeNull();
    expect(httpsRedirectTarget({ appUrl: app, https: false, host: null, path: "/" })).toBeNull();
  });
});

describe("media types: originals keep only known photo/video types", () => {
  it("canonicalises known types and refuses everything else", () => {
    expect(canonicalMediaType("video/webm;codecs=vp8,opus")).toBe("video/webm");
    expect(canonicalMediaType("Video/MP4")).toBe("video/mp4");
    expect(canonicalMediaType("image/jpg")).toBe("image/jpeg");
    expect(canonicalMediaType("video/mp4, text/html")).toBeNull();
    expect(canonicalMediaType("text/html")).toBeNull();
    expect(canonicalMediaType("image/svg+xml")).toBeNull();
    expect(canonicalMediaType("application/octet-stream")).toBeNull();
    expect(canonicalMediaType("constructor")).toBeNull();
    expect(canonicalMediaType(null)).toBeNull();
  });
});

describe("push endpoints: only real browser push services", () => {
  it("accepts the push services of common browsers", () => {
    for (const e of [
      "https://fcm.googleapis.com/fcm/send/abc:APA91b",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
      "https://web.push.apple.com/QGuQyavXutnMH",
      "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB",
    ]) {
      expect(isPushEndpointAllowed(e), e).toBe(true);
    }
  });

  it("refuses anything that could reach the workshop network or a host of someone's choosing", () => {
    for (const e of [
      "http://fcm.googleapis.com/fcm/send/x",
      "https://192.168.1.1/x",
      "https://[::1]/x",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://evil.example/x",
      "https://fcm.googleapis.com.evil.example/x",
      "https://notify.windows.com.evil.example/x",
      "not a url",
    ]) {
      expect(isPushEndpointAllowed(e), e).toBe(false);
    }
  });
});

describe("randomId works without crypto.randomUUID (plain http is not a secure context)", () => {
  it("builds a v4 UUID from getRandomValues", () => {
    const id = randomId({ getRandomValues: (a) => crypto.getRandomValues(a) });
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(randomId()).toMatch(/^[0-9a-f-]{36}$/);
  });
});
