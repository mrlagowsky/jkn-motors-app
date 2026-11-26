import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Field } from "@/components/ui/field";
import { Card } from "@/components/ui/layout";
import { formatDate, formatKm } from "@/lib/format";
import type { Actor } from "@/server/authz/actor";
import { seesCustomerData } from "@/server/authz/privacy";
import type { getVehicleForStaff } from "@/server/vehicles/service";
import { archiveVehicleAction } from "./actions";
import { VehicleIntervalsCard } from "./intervals-card";
import { MileageQuestionLine } from "./mileage-question-line";
import { OwnerCard } from "./owner-card";

export type VehicleStaffData = Awaited<ReturnType<typeof getVehicleForStaff>>;

/**
 * Tab "Dane": car details, mileage readings, archive. Further cards (owner,
 * per-car service intervals) are separate component files included here.
 */
export async function DaneTab({ actor, data }: { actor: Actor; data: VehicleStaffData }) {
  const t = await getTranslations("vehiclePage");
  const tv = await getTranslations("vehicleForm");
  const tl = await getTranslations("labels");
  const { vehicle, readings } = data;
  return (
    <div className="space-y-6">
      <Card>
        <dl className="grid gap-3 sm:grid-cols-2">
          {[
            [tv("vin"), vehicle.vin],
            [tv("version"), vehicle.version],
            [tv("origin"), tl(`origins.${vehicle.origin}`)],
            [tv("engine"), vehicle.engine],
            [tv("fuel"), vehicle.fuel],
            [tv("inspectionValidUntil"), vehicle.inspectionValidUntil ? vehicle.inspectionValidUntil.split("-").reverse().join(".") : null],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="label text-muted">{label}</dt>
              <dd className={label === tv("vin") ? "font-mono break-all" : ""}>{value || "—"}</dd>
            </div>
          ))}
        </dl>
        {vehicle.notes && <p className="mt-4 whitespace-pre-line text-muted">{vehicle.notes}</p>}
        <Link href={`/pojazdy/${vehicle.id}/edycja` as Route} className={`${buttonClass("secondary", true)} mt-4`}>{t("editDetails")}</Link>
      </Card>
      <Card>
        <Eyebrow className="mb-3">{t("readingsTitle")}</Eyebrow>
        <ul className="space-y-1 text-[15px]">
          {readings.map((r) => (
            <li key={r.id} className="flex justify-between">
              <span>{r.unit === "mi" ? `${r.value} mi (${formatKm(r.valueKm)})` : formatKm(r.valueKm)}</span>
              <span className="text-muted">{formatDate(r.readAt)} · {tl(`mileageSource.${r.source}`)}</span>
            </li>
          ))}
        </ul>
        <MileageQuestionLine askedAt={vehicle.mileageRequestedAt} readings={readings} />
      </Card>
      <VehicleIntervalsCard vehicleId={vehicle.id} />
      <OwnerCard actor={actor} data={data} />
      {seesCustomerData(actor) && <Card>
        <ActionForm
          action={archiveVehicleAction}
          submitLabel={vehicle.status === "archived" ? t("restore") : t("archive")}
          variant={vehicle.status === "archived" ? "secondary" : "danger"}
        >
          <input type="hidden" name="id" value={vehicle.id} />
          <input type="hidden" name="archived" value={vehicle.status === "archived" ? "0" : "1"} />
          {vehicle.status !== "archived" && <Field id="archive-reason" name="reason" label={t("archiveReason")} />}
        </ActionForm>
      </Card>}
    </div>
  );
}
