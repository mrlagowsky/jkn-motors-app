import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Field } from "@/components/ui/field";
import { Card, Notice } from "@/components/ui/layout";
import { formatDate } from "@/lib/format";
import type { Actor } from "@/server/authz/actor";
import { seesCustomerData } from "@/server/authz/privacy";
import { vehicleOwnershipHistory } from "@/server/vehicles/service";
import type { VehicleStaffData } from "./dane-tab";
import { detachVehicleAction } from "./wlasciciel/actions";

/**
 * "Właściciel" on the car's Dane tab (owner feedback 26.11.2026, F6): the owner
 * since when, the ownership history, and for the admin "Zmień właściciela" /
 * "Przypisz do klienta" and "Odepnij od klienta (sprzedane)". The workshop view
 * doesn't get this card (names and history are office data).
 */
export async function OwnerCard({ actor, data }: { actor: Actor; data: VehicleStaffData }) {
  if (!seesCustomerData(actor)) return null;
  const t = await getTranslations("vehicleOwner");
  const tv = await getTranslations("vehiclePage");
  const { vehicle, owner, activeVisit } = data;
  const history = await vehicleOwnershipHistory(actor, vehicle.id);
  const current = owner ? history.find((h) => h.to === null && h.customerId === owner.id) : undefined;
  const isAdmin = actor.user.role === "admin";
  const ownerName = owner ? `${owner.firstName} ${owner.lastName}`.trim() : "";

  return (
    <Card id="wlasciciel">
      <Eyebrow className="mb-3">{t("cardTitle")}</Eyebrow>
      {owner ? (
        <p>
          <Link href={`/klienci/${owner.id}` as Route} className="font-bold underline underline-offset-4">
            {ownerName}
          </Link>
          {current && <span className="text-muted"> · {t("since", { date: formatDate(current.from) })}</span>}
        </p>
      ) : (
        <>
          <p className="font-bold text-warning">{tv("noOwner")}</p>
          <p className="mt-1 text-[15px] text-muted">{t("noneLead")}</p>
        </>
      )}

      {history.length > 0 && (
        <details className="mt-4" open={!owner}>
          <summary className="min-h-touch cursor-pointer content-center font-semibold">{t("historyTitle")}</summary>
          <ul className="mt-2 divide-y divide-line text-[15px]">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap justify-between gap-x-3 py-2">
                <Link href={`/klienci/${h.customerId}` as Route} className="font-semibold underline-offset-4 hover:underline">
                  {`${h.firstName} ${h.lastName}`.trim()}
                </Link>
                <span className="text-muted">
                  {h.to ? t("period", { from: formatDate(h.from), to: formatDate(h.to) }) : t("periodOpen", { from: formatDate(h.from) })}
                  {h.endReason && t.has(`endReasons.${h.endReason}`) ? ` · ${t(`endReasons.${h.endReason}` as "endReasons.detached")}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {!isAdmin ? (
        <p className="mt-4 text-[15px] text-muted">{t("adminOnly")}</p>
      ) : activeVisit ? (
        <div className="mt-4">
          <Notice tone="info">{t("inWorkshop")}</Notice>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <Link href={`/pojazdy/${vehicle.id}/wlasciciel` as Route} className={buttonClass(owner ? "secondary" : "primary", true)}>
            {owner ? t("change") : t("attach")}
          </Link>
          {owner && (
            <details>
              <summary className="min-h-touch cursor-pointer content-center font-semibold text-danger">{t("detach")}</summary>
              <p className="my-3 text-[15px] text-muted">{t("detachLead")}</p>
              <ActionForm action={detachVehicleAction} submitLabel={t("detach")} variant="danger" confirm={t("detachConfirm", { name: ownerName })}>
                <input type="hidden" name="vehicleId" value={vehicle.id} />
                <Field id="detach-reason" name="reason" label={t("detachReason")} autoComplete="off" maxLength={500} />
              </ActionForm>
            </details>
          )}
        </div>
      )}
    </Card>
  );
}
