import { isIP } from "node:net";
import { env, type Env } from "../env";

type HeaderSource = { get(name: string): string | null };

/**
 * The client's address, as told by whatever sits in front of the app
 * (TRUSTED_PROXY). Never the left-most X-Forwarded-For entry: a client can
 * put anything there, which would let it dodge every per-IP limit and forge
 * the IPs kept in sessions, the audit log and quote decisions.
 * - "cloudflare": CF-Connecting-IP, set by Cloudflare for every request.
 * - "proxy": the right-most X-Forwarded-For entry, the one our own proxy on
 *   this computer appended: under `npm run serve` its front proxy
 *   (src/server/system/front-proxy.ts) appends the address that connected to it.
 * - "none": nothing trustworthy, so no address.
 * Anything that isn't a valid IP address gives null.
 */
export function clientIp(headers: HeaderSource, mode: Env["TRUSTED_PROXY"] = env().TRUSTED_PROXY): string | null {
  switch (mode) {
    case "cloudflare":
      return normalizeIp(headers.get("cf-connecting-ip"));
    case "proxy": {
      const entries = headers.get("x-forwarded-for")?.split(",");
      return normalizeIp(entries?.[entries.length - 1]);
    }
    case "none":
      return null;
  }
}

/** "1.2.3.4", "1.2.3.4:5678", "[2001:db8::1]:443", "::ffff:1.2.3.4" → the bare address; anything else → null. */
export function normalizeIp(raw: string | null | undefined): string | null {
  let value = raw?.trim();
  if (!value || value.length > 100) return null;
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(value);
  if (bracketed) value = bracketed[1];
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(value)) value = value.slice(0, value.lastIndexOf(":"));
  // IPv4 clients of a dual-stack socket show up as IPv4-mapped IPv6.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  if (mapped) value = mapped[1];
  return isIP(value) ? value.toLowerCase() : null;
}

/**
 * The bucket an address is rate-limited under. One IPv6 subscriber usually
 * holds a whole /64, so IPv6 addresses count per /64 prefix.
 */
export function ipRateKey(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const groups = expandIpv6(ip);
  return groups ? `${groups.slice(0, 4).join(":")}::/64` : ip;
}

/** The eight 16-bit groups of an IPv6 address (hex, no leading zeros). */
function expandIpv6(ip: string): string[] | null {
  const [head, tail, ...rest] = ip.split("%")[0].split("::");
  if (rest.length) return null;
  const part = (s: string | undefined) => (s ? s.split(":") : []);
  const left = part(head);
  const right = part(tail);
  // An embedded IPv4 tail (e.g. 64:ff9b::1.2.3.4) takes two groups.
  for (const side of [left, right]) {
    const last = side[side.length - 1];
    if (last?.includes(".")) side.splice(side.length - 1, 1, "0", "0");
  }
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return null;
  return [...left, ...Array<string>(missing).fill("0"), ...right].map((g) => (parseInt(g, 16) || 0).toString(16));
}
