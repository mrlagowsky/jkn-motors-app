import "server-only";
import { parseMoneyInput } from "@/lib/money";
import { readConsentChoices, type ConsentChoices } from "@/lib/consents";
import type { NewCustomerInput } from "./customers/service";
import type { VehicleInput } from "./vehicles/service";
import type { IntakeProtocolForm } from "./visits/service";
import { bool, str } from "./actions";

/** Parse a whole number typed with spaces ("60 000"); null when empty, NaN when invalid. */
export function intOrNull(raw: string): number | null {
  const v = raw.replace(/[\s ]/g, "");
  if (!v) return null;
  return /^\d+$/.test(v) ? Number(v) : Number.NaN;
}

/**
 * A mileage typed on a phone keypad: "152000", "152 000", "152.000" or
 * "152,000" (thousands separators in groups of three); null when empty, NaN
 * when invalid ("1.5", "-5", "15.00", "abc").
 */
export function mileageOrNull(raw: string): number | null {
  const v = raw.trim().replace(/[  ]/g, " ");
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v);
  if (/^\d{1,3}([., ]\d{3})+$/.test(v) && new Set(v.match(/[., ]/g)).size === 1) return Number(v.replace(/[., ]/g, ""));
  return Number.NaN;
}

export function decimalOrNull(raw: string): number | null {
  const v = raw.replace(/\s/g, "").replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.NaN;
}

export function moneyOrNull(raw: string): number | null {
  if (!raw.trim()) return null;
  return parseMoneyInput(raw) ?? Number.NaN;
}

/** Fields rendered by <VehicleFields> (prefix "v_"). */
export function readVehicleInput(form: FormData): VehicleInput {
  const origin = str(form, "v_origin");
  const mileage = mileageOrNull(str(form, "v_mileage"));
  const year = intOrNull(str(form, "v_modelYear"));
  return {
    vin: str(form, "v_vin") || null,
    make: str(form, "v_make"),
    model: str(form, "v_model"),
    version: str(form, "v_version") || null,
    modelYear: year,
    colour: str(form, "v_colour") || null,
    colourHex: str(form, "v_colourHex") || null,
    plate: str(form, "v_plate") || null,
    origin: origin === "usa" || origin === "other" ? origin : "eu",
    engine: str(form, "v_engine") || null,
    fuel: str(form, "v_fuel") || null,
    inspectionValidUntil: str(form, "v_inspection") || null,
    notes: str(form, "v_notes") || null,
    mileage: mileage == null ? null : { value: mileage, unit: str(form, "v_unit") === "mi" ? "mi" : "km" },
  };
}

/** Customer fields (prefix "c_"). */
export function readCustomerInput(form: FormData): NewCustomerInput {
  const channel = str(form, "c_preferredChannel");
  return {
    firstName: str(form, "c_firstName"),
    lastName: str(form, "c_lastName"),
    phone: str(form, "c_phone"),
    email: str(form, "c_email") || null,
    type: str(form, "c_type") === "company" ? "company" : "private",
    companyName: str(form, "c_companyName") || null,
    nip: str(form, "c_nip") || null,
    preferredChannel: channel === "sms" || channel === "email" || channel === "phone" ? channel : null,
    staffNotes: str(form, "c_staffNotes") || null,
    vip: bool(form, "c_vip"),
    vipNote: str(form, "c_vipNote") || null,
  };
}

/** The consent toggles (prefix "consent_") the form showed; one it didn't show stays unchanged. */
export function readConsents(form: FormData): ConsentChoices {
  return readConsentChoices(form, "consent_");
}

/** The intake protocol fields (check-in and the zlecenie's card); null when the form had none. */
export function readIntakeProtocol(form: FormData): IntakeProtocolForm | null {
  if (!form.has("protocol")) return null;
  return {
    testDrive: str(form, "testDrive"),
    wash: str(form, "wash"),
    oldParts: str(form, "oldParts"),
    dirty: bool(form, "dirty"),
    notes: str(form, "protocolNotes"),
  };
}
