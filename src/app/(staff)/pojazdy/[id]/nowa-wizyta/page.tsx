import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { describeJob } from "@/lib/booking";
import { formatDayLong, formatHour } from "@/lib/format";
import { warsawDay } from "@/lib/calendar";
import { requireStaff } from "@/server/auth/next";
import { arrivalLabel, bookingConfig, nextAppointmentForVehicle } from "@/server/booking/service";
import { now } from "@/server/clock";
import { isDomainError } from "@/server/errors";
import { getSettings } from "@/server/settings/service";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { staffDirectory } from "@/server/visits/queries";
import { CheckInForm } from "./check-in-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("checkIn");
  return { title: t("title") };
}

export default async function NewVisitPage({ params, searchParams }: PageProps<"/pojazdy/[id]/nowa-wizyta">) {
  const actor = await requireStaff();
  const { id } = await params;
  const { wpis, rezerwacja } = await searchParams;
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("checkIn");
  const backfill = wpis === "historyczny";
  const [staff, checklists, next, booking] = await Promise.all([staffDirectory(), getSettings("checklists"), nextAppointmentForVehicle(id), bookingConfig()]);
  // The car's booking: the one opened from the Terminarz, or today's.
  const appointment = next && (next.id === rezerwacja || next.day <= warsawDay(now())) ? next : null;
  const tb = await getTranslations("customer.appointments");
  const ts = await getTranslations("bookingServices");
  return (
    <Page>
      <ScreenHeader eyebrow={`${data.vehicle.make} ${data.vehicle.model}${data.vehicle.plate ? ` · ${data.vehicle.plate}` : ""}`} title={backfill ? t("backfillTitle") : t("title")} />
      <CheckInForm
        vehicleId={id}
        staff={staff}
        intakeItems={checklists.intake}
        backfill={backfill}
        defaultUnit={data.vehicle.origin === "usa" ? "mi" : "km"}
        meId={actor.user.id}
        booking={
          appointment
            ? {
                id: appointment.id,
                what: describeJob(appointment.services, appointment.what, (k) => ts(k)),
                when: `${formatDayLong(appointment.day)}, ${appointment.arrivalTime ? tb("atHour", { time: formatHour(appointment.arrivalTime) }) : tb("anyHour", { hours: arrivalLabel(booking, null) })}`,
              }
            : null
        }
      />
    </Page>
  );
}
