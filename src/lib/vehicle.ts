/**
 * Vehicle field rules (build spec §3). Client-safe: used by forms for instant
 * feedback and by the server for enforcement.
 */

export function normalizeVin(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}

export type VinCheck =
  | { ok: true; vin: string; checkDigit: "valid" | "mismatch" | "not_applicable" }
  | { ok: false; reason: "length" | "forbidden_letters" | "characters" };

const TRANSLIT: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];

/**
 * 17 characters, letters I, O and Q rejected. The check digit (position 9) is
 * verified for North American VINs (WMI starting 1–5); a mismatch only warns.
 */
export function checkVin(input: string): VinCheck {
  const vin = normalizeVin(input);
  if (vin.length !== 17) return { ok: false, reason: "length" };
  if (/[IOQ]/.test(vin)) return { ok: false, reason: "forbidden_letters" };
  if (!/^[A-Z0-9]{17}$/.test(vin)) return { ok: false, reason: "characters" };
  if (!/^[1-5]/.test(vin)) return { ok: true, vin, checkDigit: "not_applicable" };
  const sum = [...vin].reduce((acc, ch, i) => acc + (/\d/.test(ch) ? Number(ch) : TRANSLIT[ch]) * WEIGHTS[i], 0);
  const r = sum % 11;
  const expected = r === 10 ? "X" : String(r);
  return { ok: true, vin, checkDigit: vin[8] === expected ? "valid" : "mismatch" };
}

/** "WX 12345", "wx-12345" → "WX12345" — for search and comparison. */
export function normalizePlate(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}

export const KM_PER_MILE = 1.609344;

export function toKm(value: number, unit: "km" | "mi"): number {
  return unit === "mi" ? Math.round(value * KM_PER_MILE) : Math.round(value);
}

/** "Porsche 911" plus the plate when present: one chip per car (spec §3). */
export function vehicleLabel(v: { make: string; model: string; nickname?: string | null }): string {
  return v.nickname?.trim() || `${v.make} ${v.model}`;
}

/** Mask all but the last 6 VIN characters (spec §8: tap to reveal). */
export function maskVin(vin: string | null | undefined): string {
  if (!vin) return "";
  return `${"•".repeat(Math.max(0, vin.length - 6))}${vin.slice(-6)}`;
}

export const FUEL_SUGGESTIONS = ["benzyna", "diesel", "hybryda", "hybryda plug-in", "elektryczny", "LPG"];
