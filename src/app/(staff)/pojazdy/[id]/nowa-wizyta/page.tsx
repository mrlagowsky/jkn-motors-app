import type { Metadata, Route } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { ButtonLink } from "@/components/ui/button";
import { Card, Page, ScreenHeader } from "@/components/ui/layout";
import { staffStatusLabel } from "@/components/ui/status";
import { describeJob } from "@/lib/booking";
import { isWorkshopView } from "@/lib/capabilities";
import { formatDate, formatDateTime, formatDayLong, formatHour, formatInt } from "@/lib/format";
import { requireStaff } from "@/server/auth/next";
import { appointmentForCheckIn, arrivalLabel, bookingConfig } from "@/server/booking/service";
import { isDomainError } from "@/server/errors";
import { requestDateForCheckIn } from "@/server/requests/service";
import { getSettings } from "@/server/settings/service";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { staffDirectory } from "@/server/visits/queries";
import { archiveVehicleAction } from "../actions";
import { BackfillEntry } from "./backfill-entry";
import { CheckInForm } from "./check-in-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("checkIn");
  return { title: t("title") };
}

/**
 * Live check-in (check-in-form.tsx), or with ?wpis=historyczny a historic
 * entry (backfill-entry.tsx). A car that can't be checked in gets a notice
 * with the way forward instead of a form that would fail: already in the
 * workshop (open its zlecenie), archived (restore), or without an owner
 * (the admin attaches it to a customer).
 */
export default async function NewVisitPage({ params, searchParams }: PageProps<"/pojazdy/[id]/nowa-wizyta">) {
  const actor = await requireStaff();
  const { id } = await params;
  const { wpis, rezerwacja, prosba } = await searchParams;
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  if (wpis === "historyczny") return <BackfillEntry actor={actor} data={data} />;

  const t = await getTranslations("checkIn");
  const { vehicle, owner, activeVisit, mileage } = data;
  const workshop = isWorkshopView(actor.user);
  const header = <ScreenHeader eyebrow={`${vehicle.make} ${vehicle.model}${vehicle.plate ? ` · ${vehicle.plate}` : ""}`} title={t("title")} />;
  const backToCar = (
    <ButtonLink href={`/pojazdy/${id}` as Route} variant="secondary" block>
      {t("backToCar")}
    </ButtonLink>
  );

  if (activeVisit) {
    const ts = await getTranslations("statuses");
    return (
      <Page>
        {header}
        <Blocked title={t("alreadyInTitle")} lead={t("alreadyInLead", { number: activeVisit.number ?? "", status: staffStatusLabel(ts, activeVisit.status) })}>
          <ButtonLink href={`/wizyty/${activeVisit.id}` as Route} block>
            {t("openActive")}
          </ButtonLink>
          {backToCar}
        </Blocked>
      </Page>
    );
  }
  if (vehicle.status === "archived") {
    return (
      <Page>
        {header}
        <Blocked title={t("archivedTitle")} lead={workshop ? t("archivedAsk") : t("archivedLead")}>
          {!workshop && (
            <ActionForm action={archiveVehicleAction} submitLabel={t("restoreSubmit")} variant="primary">
              <input type="hidden" name="id" value={vehicle.id} />
              <input type="hidden" name="archived" value="0" />
            </ActionForm>
          )}
          {backToCar}
        </Blocked>
      </Page>
    );
  }
  if (!owner) {
    const admin = actor.user.role === "admin";
    return (
      <Page>
        {header}
        <Blocked title={t("noOwnerTitle")} lead={admin ? t("noOwnerLead") : t("noOwnerAsk")}>
          {admin && (
            <ButtonLink href={`/pojazdy/${id}/wlasciciel` as Route} block>
              {t("assignOwner")}
            </ButtonLink>
          )}
          {backToCar}
        </Blocked>
      </Page>
    );
  }

  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : null);
  const [staff, checklists, appointment, booking, protocol] = await Promise.all([
    // The workshop view assigns the car to whoever checks it in: no list.
    workshop ? Promise.resolve([] as Awaited<ReturnType<typeof staffDirectory>>) : staffDirectory(actor),
    getSettings("checklists"),
    appointmentForCheckIn(id, one(rezerwacja)),
    bookingConfig(),
    getSettings("intakeProtocol"),
  ]);
  // Without a booking: a date the office confirmed on a request ("Prośba o termin") — also when the car
  // comes a day early (owner's feedback 15.12.2026), so the customer doesn't keep seeing tomorrow's date.
  const requestDate = appointment ? null : await requestDateForCheckIn(id, one(prosba));
  const tb = await getTranslations("customer.appointments");
  const ts = await getTranslations("bookingServices");
  // Colleagues by first name (owner feedback 26.11.2026); a shared first name gets the surname's initial.
  const staffOptions = staff.map((s) => {
    const twin = staff.some((o) => o.id !== s.id && o.firstName === s.firstName);
    return { id: s.id, label: twin && s.lastName ? `${s.firstName} ${s.lastName.charAt(0)}.` : s.firstName };
  });
  return (
    <Page>
      {header}
      <CheckInForm
        vehicleId={id}
        staff={staffOptions}
        intakeItems={checklists.intake}
        defaultUnit={vehicle.origin === "usa" ? "mi" : "km"}
        meId={actor.user.id}
        workshop={workshop}
        lastReading={mileage ? t("lastReading", { value: `${formatInt(mileage.value)} ${mileage.unit}`, date: formatDate(mileage.readAt) }) : null}
        booking={
          appointment
            ? {
                kind: "appointment",
                id: appointment.id,
                what: describeJob(appointment.services, appointment.what, (k) => ts(k)),
                when: `${formatDayLong(appointment.day)}, ${appointment.arrivalTime ? tb("atHour", { time: formatHour(appointment.arrivalTime) }) : tb("anyHour", { hours: arrivalLabel(booking, null) })}`,
              }
            : requestDate
              ? {
                  kind: "request",
                  id: requestDate.id,
                  what: describeJob(requestDate.payload.services ?? [], requestDate.payload.what ?? null, (k) => ts(k)),
                  when: formatDateTime(requestDate.appointmentAt!),
                }
              : null
        }
        protocol={protocol}
      />
    </Page>
  );
}

/** Why the car can't be checked in, and the way forward. */
function Blocked({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <Card className="space-y-4">
      <h2 className="heading text-xl">{title}</h2>
      <p className="text-muted">{lead}</p>
      <div className="grid gap-3">{children}</div>
    </Card>
  );
}
