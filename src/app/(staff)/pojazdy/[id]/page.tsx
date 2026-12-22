/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { buttonClass } from "@/components/ui/button-styles";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Notice, Page } from "@/components/ui/layout";
import { staffStatusLabel } from "@/components/ui/status";
import { Tabs } from "@/components/ui/tabs";
import { describeJob } from "@/lib/booking";
import { warsawClock, warsawDay } from "@/lib/calendar";
import { formatDate, formatDayLong, formatHour, formatKm } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { requireStaff } from "@/server/auth/next";
import { hasCapability, isWorkshopView } from "@/server/authz/capabilities";
import { arrivalLabel, bookingConfig, nextAppointmentForVehicle } from "@/server/booking/service";
import { isDomainError } from "@/server/errors";
import { coverUrlFor } from "@/server/media/service";
import { nextConfirmedDateForVehicle } from "@/server/requests/service";
import { recordRecentView } from "@/server/search/service";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { DaneTab } from "./dane-tab";
import { HistoryTab } from "./history-tab";
import { PhotosTab } from "./photos-tab";
import { RecommendationsTab } from "./recommendations-tab";
import { RemindersTab } from "./reminders-tab";

const TABS = ["historia", "przypomnienia", "rekomendacje", "zdjecia", "dane"] as const;
type Tab = (typeof TABS)[number];
const TAB_KEYS: Record<Tab, string> = {
  historia: "history",
  przypomnienia: "reminders",
  rekomendacje: "recommendations",
  zdjecia: "photos",
  dane: "details",
};

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("visit");
  return { title: t("vehicle") };
}

/**
 * Vehicle page — the main working screen (spec §3): header, active zlecenie,
 * actions and tab navigation; each tab's body lives in its own file.
 */
export default async function VehiclePage({ params, searchParams }: PageProps<"/pojazdy/[id]">) {
  const actor = await requireStaff();
  const { id } = await params;
  // A mistyped or truncated link is "not found", not a database error.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const sp = await searchParams;
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "historia";
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  await recordRecentView(actor, "vehicle", id);
  const t = await getTranslations("vehiclePage");
  const ts = await getTranslations("statuses");
  const { vehicle, owner, mileage, activeVisit } = data;
  const covers = await coverUrlFor([vehicle.coverPhotoId]);
  const coverUrl = vehicle.coverPhotoId ? covers.get(vehicle.coverPhotoId) : null;
  const canCosts = hasCapability(actor.user, "costs.view");
  const [booking, nextBooking, nextDate] = await Promise.all([bookingConfig(), nextAppointmentForVehicle(id), nextConfirmedDateForVehicle(actor, id)]);
  const tb = await getTranslations("booking");
  const tsv = await getTranslations("bookingServices");
  const tw = await getTranslations("workshopView");
  // The simple workshop view (owner feedback 26.11.2026): owner by first name, no booking, reminders, archive or historic entries.
  const simple = isWorkshopView(actor.user);
  const archived = vehicle.status === "archived";
  // A car without an owner or an archived one can't be checked in or booked (both refused by the server too).
  const canCheckIn = !archived && !!owner;
  const isAdmin = actor.user.role === "admin";

  return (
    <Page>
      <div className="-mx-4 mb-5 overflow-hidden sm:mx-0 sm:rounded-card">
        {coverUrl ? (
          <img src={coverUrl} alt={`${vehicle.make} ${vehicle.model}`} className="aspect-video w-full object-cover" />
        ) : (
          <div className="flex aspect-[16/6] w-full items-end bg-gradient-to-br from-bg3 to-bg p-4" />
        )}
      </div>
      <header className="mb-5 space-y-2">
        <p className="eyebrow">
          {[vehicle.plate, vehicle.modelYear, vehicle.colour].filter(Boolean).join(" · ")}
          {vehicle.status === "archived" ? ` · ${t("archived")}` : ""}
        </p>
        <h1 className="display text-[clamp(2rem,9vw,3rem)]">
          {vehicle.make} {vehicle.model}
        </h1>
        <p className="text-muted">
          {!owner ? (
            <>
              {t("owner")}: <span className="font-semibold text-warning">{t("noOwner")}</span>
            </>
          ) : simple ? (
            // Workshop view: the first name only — no surname, phone, SMS or customer card.
            tw("customerFirstName", { name: owner.firstName })
          ) : (
            <>
              {t("owner")}:{" "}
              <Link href={`/klienci/${owner.id}` as Route} className="font-semibold text-ink underline underline-offset-4">
                {owner.firstName} {owner.lastName}
              </Link>
              {owner.phone ? ` · ${formatPhone(owner.phone)}` : ""}
              {owner.phone && hasCapability(actor.user, "sms.send") && (
                <>
                  {" · "}
                  <Link href={`/klienci/${owner.id}/sms?auto=${vehicle.id}` as Route} className="font-semibold text-ink underline underline-offset-4">
                    {t("sendSms")}
                  </Link>
                </>
              )}
            </>
          )}
        </p>
        {mileage && (
          <p className="text-muted">
            {t("mileage")}: <span className="font-bold text-ink">{formatKm(mileage.valueKm)}</span> · {formatDate(mileage.readAt)}
          </p>
        )}
      </header>

      {activeVisit && (
        <Link href={`/wizyty/${activeVisit.id}` as Route} className="mb-5 flex min-h-touch items-center justify-between gap-3 rounded-card border border-red/70 bg-red/10 px-4 py-3">
          <span className="font-bold">{t("activeVisit", { number: activeVisit.number ?? "", status: staffStatusLabel(ts, activeVisit.status) })}</span>
          <ChevronRightIcon />
        </Link>
      )}
      {nextBooking && !activeVisit && (
        // The workshop view has no Terminarz: the booking opens the check-in instead.
        <Link
          href={(simple ? `/pojazdy/${vehicle.id}/nowa-wizyta?rezerwacja=${nextBooking.id}` : `/terminarz/${nextBooking.id}`) as Route}
          className="mb-5 flex min-h-touch items-center justify-between gap-3 rounded-card border border-line bg-bg2 px-4 py-3 hover:border-muted"
        >
          <span>
            <span className="label block text-muted">{tb("nextBooking")}</span>
            <span className="font-bold">{`${formatDayLong(nextBooking.day)}, ${nextBooking.arrivalTime ? tb("atHour", { time: formatHour(nextBooking.arrivalTime) }) : tb("anyHourLong", { hours: arrivalLabel(booking, null) })}`}</span>
            <span className="block text-[15px] text-muted">{describeJob(nextBooking.services, nextBooking.what, (k) => tsv(k))}</span>
          </span>
          <ChevronRightIcon />
        </Link>
      )}
      {nextDate && !nextBooking && !activeVisit && (
        // A date confirmed on a request (or booked by phone) while the Terminarz is off.
        <Link
          href={(simple ? `/pojazdy/${vehicle.id}/nowa-wizyta?prosba=${nextDate.id}` : `/do-kontaktu/prosby/${nextDate.id}`) as Route}
          className="mb-5 flex min-h-touch items-center justify-between gap-3 rounded-card border border-line bg-bg2 px-4 py-3 hover:border-muted"
        >
          <span>
            <span className="label block text-muted">{tb("nextConfirmed")}</span>
            <span className="font-bold">{`${formatDayLong(warsawDay(nextDate.appointmentAt!))}, ${tb("atHour", { time: formatHour(warsawClock(nextDate.appointmentAt!)) })}`}</span>
            <span className="block text-[15px] text-muted">{describeJob(nextDate.payload.services ?? [], nextDate.payload.what ?? "", (k) => tsv(k))}</span>
          </span>
          <ChevronRightIcon />
        </Link>
      )}
      {/* Why this car can't be checked in, and what to do about it (F9, F6). */}
      {!activeVisit && archived && (
        <div className="mb-5">
          <Notice tone="warning">
            {tw("vehicle.archivedNotice")} {simple ? tw("vehicle.archivedWorkshop") : tw("vehicle.archivedOffice")}
          </Notice>
        </div>
      )}
      {!activeVisit && !archived && !owner && (
        <div className="mb-5">
          <Notice tone="warning">{isAdmin ? tw("vehicle.ownerlessAdmin") : tw("vehicle.ownerlessNotice")}</Notice>
        </div>
      )}
      <div className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {activeVisit?.status === "ready" && hasCapability(actor.user, "records.close") ? (
          // Work finished: the next step is handing the car over; after that it can be checked in again.
          <Link href={`/wizyty/${activeVisit.id}?tab=kontrola#wydanie` as Route} className={`${buttonClass("primary")} col-span-2 sm:col-span-1`}>{t("handOver")}</Link>
        ) : activeVisit ? (
          <Link href={`/wizyty/${activeVisit.id}?tab=aktualnosci` as Route} className={`${buttonClass("primary")} col-span-2 sm:col-span-1`}>{t("addUpdate")}</Link>
        ) : canCheckIn ? (
          <Link href={`/pojazdy/${vehicle.id}/nowa-wizyta` as Route} className={`${buttonClass("primary")} col-span-2 sm:col-span-1`}>{t("newVisit")}</Link>
        ) : !archived && !owner && isAdmin ? (
          <Link href={`/pojazdy/${vehicle.id}/wlasciciel` as Route} className={`${buttonClass("primary")} col-span-2 sm:col-span-1`}>{tw("vehicle.assignOwner")}</Link>
        ) : null}
        {/* Also without the Terminarz: a customer who calls gets a date, not a car on the yard (owner 22.12.2026). */}
        {!simple && canCheckIn && (
          <Link href={`/pojazdy/${vehicle.id}/rezerwacja` as Route} className={buttonClass("secondary")}>{tb("newTitle")}</Link>
        )}
        {!simple && <Link href={`/pojazdy/${vehicle.id}/przypomnienie` as Route} className={buttonClass("secondary")}>{t("addReminder")}</Link>}
        <Link href={`/pojazdy/${vehicle.id}/rekomendacja` as Route} className={`${buttonClass("secondary")} ${simple ? "col-span-2 sm:col-span-1" : ""}`}>{t("addRecommendation")}</Link>
      </div>

      <Tabs current={tab} items={TABS.map((k) => ({ key: k, label: t(`tabs.${TAB_KEYS[k]}`), href: `/pojazdy/${vehicle.id}?tab=${k}` }))} />

      {tab === "historia" && <HistoryTab actor={actor} vehicleId={vehicle.id} canCosts={canCosts} canBackfill={!simple && canCheckIn} />}
      {tab === "przypomnienia" && <RemindersTab vehicleId={vehicle.id} />}
      {tab === "rekomendacje" && <RecommendationsTab vehicleId={vehicle.id} canCosts={canCosts} />}
      {tab === "zdjecia" && <PhotosTab vehicleId={vehicle.id} coverId={vehicle.coverPhotoId} />}
      {tab === "dane" && <DaneTab actor={actor} data={data} />}
    </Page>
  );
}
