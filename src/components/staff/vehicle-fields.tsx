"use client";

import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import { Field, Select, TextArea } from "@/components/ui/field";
import { Notice } from "@/components/ui/layout";
import { checkVin, FUEL_SUGGESTIONS, normalizeVin } from "@/lib/vehicle";
import { VinScanner } from "./vin-scanner";

export type VehicleDefaults = {
  vin?: string | null;
  make?: string | null;
  model?: string | null;
  version?: string | null;
  modelYear?: number | null;
  colour?: string | null;
  colourHex?: string | null;
  plate?: string | null;
  origin?: "eu" | "usa" | "other";
  engine?: string | null;
  fuel?: string | null;
  inspectionValidUntil?: string | null;
  notes?: string | null;
};

/**
 * Vehicle fields (spec §3): VIN with live check, barcode scan and NHTSA vPIC
 * decode (staff confirm before saving), suggestions from earlier entries,
 * miles accepted for US cars. Field names are prefixed with "v_".
 */
export function VehicleFields({
  defaults = {},
  errors = {},
  suggestions,
  withMileage = true,
}: {
  defaults?: VehicleDefaults;
  errors?: Record<string, string>;
  suggestions: { makes: string[]; models: { make: string; model: string }[] };
  withMileage?: boolean;
}) {
  const t = useTranslations("vehicleForm");
  const to = useTranslations("labels.origins");
  const tl = useTranslations("labels");
  const [vin, setVin] = useState(defaults.vin ?? "");
  const [make, setMake] = useState(defaults.make ?? "");
  const [model, setModel] = useState(defaults.model ?? "");
  const [year, setYear] = useState(defaults.modelYear ? String(defaults.modelYear) : "");
  const [engine, setEngine] = useState(defaults.engine ?? "");
  const [fuel, setFuel] = useState(defaults.fuel ?? "");
  const [origin, setOrigin] = useState(defaults.origin ?? "eu");
  const [hex, setHex] = useState(defaults.colourHex ?? "#111111");
  const [useHex, setUseHex] = useState(!!defaults.colourHex);
  const [scanning, setScanning] = useState(false);
  const [decode, setDecode] = useState<"idle" | "loading" | "ok" | "failed">("idle");

  const check = vin.trim() ? checkVin(vin) : null;
  const vinNote =
    check && check.ok ? (check.checkDigit === "valid" ? t("checkDigitOk") : check.checkDigit === "mismatch" ? t("checkDigitMismatch") : null) : null;

  const onScan = useCallback((value: string) => {
    setVin(value);
    setScanning(false);
  }, []);

  async function decodeVin() {
    const r = checkVin(vin);
    if (!r.ok) return;
    setDecode("loading");
    try {
      const res = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(r.vin)}?format=json`, {
        signal: AbortSignal.timeout(8000),
      });
      const data = (await res.json()) as { Results?: Record<string, string>[] };
      const d = data.Results?.[0];
      if (!d || (!d.Make && !d.Model)) throw new Error("empty");
      const title = (s: string) => s.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
      if (d.Make) setMake(title(d.Make));
      if (d.Model) setModel(d.Model);
      if (d.ModelYear) setYear(d.ModelYear);
      const eng = [d.DisplacementL ? `${Number(d.DisplacementL).toFixed(1)} l` : null, d.EngineCylinders ? `${d.EngineCylinders} cyl.` : null, d.EngineHP ? `${d.EngineHP} KM` : null]
        .filter(Boolean)
        .join(" · ");
      if (eng) setEngine(eng);
      const f = d.FuelTypePrimary?.toLowerCase() ?? "";
      if (f.includes("gasoline")) setFuel("benzyna");
      else if (f.includes("diesel")) setFuel("diesel");
      else if (f.includes("electric")) setFuel("elektryczny");
      if (r.vin.match(/^[1-5]/)) setOrigin("usa");
      setDecode("ok");
    } catch {
      setDecode("failed");
    }
  }

  const modelOptions = suggestions.models.filter((m) => !make || m.make.toLowerCase() === make.toLowerCase());
  return (
    <div className="space-y-5">
      <div>
        <Field
          id="v_vin"
          name="v_vin"
          label={t("vin")}
          hint={vinNote ?? t("vinHint")}
          value={vin}
          onChange={(e) => setVin(normalizeVin(e.target.value).slice(0, 17))}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          className="[&_input]:font-mono [&_input]:tracking-wider"
          error={errors.vin}
        />
        <div className="mt-2 flex gap-2">
          <button type="button" onClick={() => setScanning(true)} className="min-h-touch flex-1 rounded-full border border-line font-semibold">
            {t("scanVin")}
          </button>
          <button
            type="button"
            onClick={() => void decodeVin()}
            disabled={!check?.ok || decode === "loading"}
            className="min-h-touch flex-1 rounded-full border border-line font-semibold disabled:opacity-40"
          >
            {decode === "loading" ? t("decoding") : t("decodeVin")}
          </button>
        </div>
        {decode === "ok" && <div className="mt-2"><Notice tone="info">{t("decoded")}</Notice></div>}
        {decode === "failed" && <div className="mt-2"><Notice tone="warning">{t("decodeFailed")}</Notice></div>}
      </div>
      {scanning && <VinScanner onResult={onScan} onClose={() => setScanning(false)} />}

      <datalist id="dl-makes">
        {suggestions.makes.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <datalist id="dl-models">
        {modelOptions.map((m) => (
          <option key={`${m.make}-${m.model}`} value={m.model} />
        ))}
      </datalist>
      <datalist id="dl-fuel">
        {FUEL_SUGGESTIONS.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field id="v_make" name="v_make" label={t("make")} list="dl-makes" value={make} onChange={(e) => setMake(e.target.value)} required error={errors.make} />
        <Field id="v_model" name="v_model" label={t("model")} list="dl-models" value={model} onChange={(e) => setModel(e.target.value)} required error={errors.model} />
        <Field id="v_version" name="v_version" label={t("version")} defaultValue={defaults.version ?? ""} />
        <Field id="v_modelYear" name="v_modelYear" label={t("modelYear")} inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, "").slice(0, 4))} error={errors.modelYear} />
        <Field id="v_plate" name="v_plate" label={t("plate")} defaultValue={defaults.plate ?? ""} autoCapitalize="characters" />
        <Select id="v_origin" name="v_origin" label={t("origin")} value={origin} onChange={(e) => setOrigin(e.target.value as typeof origin)}>
          {(["eu", "usa", "other"] as const).map((o) => (
            <option key={o} value={o}>
              {to(o)}
            </option>
          ))}
        </Select>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <Field id="v_colour" name="v_colour" label={t("colour")} defaultValue={defaults.colour ?? ""} placeholder="np. Rosso Corsa" />
          <label className="mt-2 flex min-h-touch items-center gap-3 text-[15px]">
            <input type="checkbox" checked={useHex} onChange={(e) => setUseHex(e.target.checked)} className="h-5 w-5 accent-[var(--red)]" />
            {t("colourHex")}
            <input
              type="color"
              value={hex}
              onChange={(e) => {
                setHex(e.target.value);
                setUseHex(true);
              }}
              aria-label={t("colourHex")}
              className="h-9 w-12 cursor-pointer rounded border border-line bg-bg2"
            />
          </label>
          <input type="hidden" name="v_colourHex" value={useHex ? hex.toUpperCase() : ""} />
        </div>
        {withMileage && (
          <div>
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <Field id="v_mileage" name="v_mileage" label={t("mileage")} inputMode="numeric" error={errors.mileage} />
              <Select id="v_unit" name="v_unit" label={t("unit")} defaultValue={origin === "usa" ? "mi" : "km"} key={origin}>
                <option value="km">{tl("km")}</option>
                <option value="mi">{tl("mi")}</option>
              </Select>
            </div>
          </div>
        )}
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field id="v_engine" name="v_engine" label={t("engine")} value={engine} onChange={(e) => setEngine(e.target.value)} />
        <Field id="v_fuel" name="v_fuel" label={t("fuel")} list="dl-fuel" value={fuel} onChange={(e) => setFuel(e.target.value)} />
        <Field
          id="v_inspection"
          name="v_inspection"
          type="date"
          label={t("inspectionValidUntil")}
          defaultValue={defaults.inspectionValidUntil ?? ""}
          error={errors.inspectionValidUntil}
        />
      </div>
      <TextArea id="v_notes" name="v_notes" label={t("notes")} defaultValue={defaults.notes ?? ""} rows={2} />
    </div>
  );
}
