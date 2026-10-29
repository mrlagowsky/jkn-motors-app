import { asc, inArray } from "drizzle-orm";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select, TextArea } from "@/components/ui/field";
import { Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { DAY_PARTS } from "@/lib/booking";
import { addDaysToDay, warsawDay } from "@/lib/calendar";
import { requireStaff } from "@/server/auth/next";
import { BOOKING_CATEGORIES, bookingConfig, dropOffTime, listBays } from "@/server/booking/service";
import { now } from "@/server/clock";
import { db } from "@/server/db/client";
import { serviceCategories } from "@/server/db/schema";
import { isDomainError } from "@/server/errors";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { staffBookAction } from "../../../terminarz/actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("booking");
  return { title: t("newTitle") };
}

/** Booking made by staff (US-S01): kind of work, day and half-day, a bay or none; the customer is told at once. */
export default async function StaffBookingPage({ params }: PageProps<"/pojazdy/[id]/rezerwacja">) {
  const actor = await requireStaff();
  const { id } = await params;
  let data;
  try {
    data = await getVehicleForStaff(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("booking");
  const [config, bays, names] = await Promise.all([
    bookingConfig(),
    listBays(),
    db.select({ id: serviceCategories.id, name: serviceCategories.name }).from(serviceCategories).where(inArray(serviceCategories.id, [...BOOKING_CATEGORIES])).orderBy(asc(serviceCategories.sortOrder)),
  ]);
  const { vehicle, owner } = data;
  const tomorrow = addDaysToDay(warsawDay(now()), 1);

  return (
    <Page narrow>
      <ScreenHeader eyebrow={`${vehicle.make} ${vehicle.model}${vehicle.plate ? ` · ${vehicle.plate}` : ""} · ${owner.firstName} ${owner.lastName}`.trim()} title={t("newTitle")} lead={t("newLead")} />
      {!config.enabled ? (
        <Notice tone="warning">
          {t("disabled")}{" "}
          {actor.user.role === "admin" && (
            <Link href={"/admin/ustawienia" as Route} className="font-semibold underline underline-offset-4">{t("openSettings")}</Link>
          )}
        </Notice>
      ) : (
        <ActionForm action={staffBookAction} submitLabel={t("submit")} variant="primary">
          <input type="hidden" name="vehicleId" value={vehicle.id} />
          <Select id="categoryId" name="categoryId" label={t("category")} defaultValue="mechanika">
            {BOOKING_CATEGORIES.map((c) => (
              <option key={c} value={c}>{names.find((n) => n.id === c)?.name ?? c}</option>
            ))}
          </Select>
          <Field id="what" name="what" label={t("what")} />
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <Field id="day" name="day" type="date" min={warsawDay(now())} label={t("day")} defaultValue={tomorrow} />
            <Select id="part" name="part" label={t("part")} defaultValue="morning">
              {DAY_PARTS.map((p) => (
                <option key={p} value={p}>{`${t(p)} · ${dropOffTime(config, p)}`}</option>
              ))}
            </Select>
          </div>
          <Select id="bay" name="bay" label={t("bayChoice")} defaultValue="auto">
            <option value="auto">{t("bayAuto")}</option>
            {bays.filter((b) => b.active).map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
            <option value="none">{t("noBay")}</option>
          </Select>
          <TextArea id="note" name="note" label={t("note")} rows={2} />
        </ActionForm>
      )}
    </Page>
  );
}
