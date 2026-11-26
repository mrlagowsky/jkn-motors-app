import { getTranslations } from "next-intl/server";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select } from "@/components/ui/field";
import { Card } from "@/components/ui/layout";
import { formatDate, formatKm } from "@/lib/format";
import type { FormState } from "@/server/actions";

/**
 * One car's "Jaki masz przebieg?" form (F8): the car, its last reading (no
 * plate or VIN) and mileage + unit. Used signed in (/garaz/przebieg) and by
 * the mileage-question link without signing in (/s/[token]).
 */
export async function MileageCarForm({
  action,
  hidden,
  car,
  autoFocus = false,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  hidden: Record<string, string>;
  car: { id: string; label: string; unit: "km" | "mi"; last: { value: number; unit: "km" | "mi"; valueKm: number; readAt: Date } | null };
  autoFocus?: boolean;
}) {
  const t = await getTranslations("mileageRequest");
  const tl = await getTranslations("labels");
  const last = car.last
    ? t("last", {
        value: car.last.unit === "mi" ? `${car.last.value.toLocaleString("pl-PL")} ${tl("mi")}` : formatKm(car.last.valueKm),
        date: formatDate(car.last.readAt),
      })
    : t("lastNone");
  return (
    <Card as="article">
      <h2 className="heading text-xl">{car.label}</h2>
      <p className="mb-4 text-[15px] text-muted">{last}</p>
      <ActionForm action={action} submitLabel={t("save")} variant="primary">
        {Object.entries(hidden).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <input type="hidden" name="vehicleId" value={car.id} />
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Field id={`mileage-${car.id}`} name="mileage" inputMode="numeric" autoComplete="off" label={t("mileage")} autoFocus={autoFocus} />
          <Select id={`unit-${car.id}`} name="unit" label={t("unit")} defaultValue={car.unit}>
            <option value="km">{tl("km")}</option>
            <option value="mi">{tl("mi")}</option>
          </Select>
        </div>
      </ActionForm>
    </Card>
  );
}
