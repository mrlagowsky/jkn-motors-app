type RandomSource = { randomUUID?: () => string; getRandomValues<T extends ArrayBufferView>(array: T): T };

/**
 * A random UUID (v4). crypto.randomUUID only exists in secure contexts (https
 * or localhost); a page opened over plain http still has getRandomValues, so
 * the id is built from that instead of throwing.
 */
export function randomId(source: RandomSource = globalThis.crypto): string {
  if (typeof source.randomUUID === "function") return source.randomUUID();
  const b = source.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
