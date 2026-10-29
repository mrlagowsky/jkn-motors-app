import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SlotPicker } from "@/components/customer/slot-picker";
import { ActionForm } from "@/components/ui/action-form";
import { Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { slotKey } from "@/lib/booking";
import { formatDayLong } from "@/lib/format";
import { requireCustomer } from "@/server/auth/next";
import { bookingConfig, bookingOptions, customerAppointment, dropOffTime } from "@/server/booking/service";
import { isDomainError } from "@/server/errors";
import { rescheduleOnlineAction } from "../../../engagement-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.appointments");
  return { title: t("rescheduleTitle") };
}

/** "Zmień termin" (US-C03): the same kind of work, another free drop-off, up to the change deadline. */
export default async function ReschedulePage({ params }: PageProps<"/terminy/zmien/[id]">) {
  const actor = await requireCustomer();
  const { id } = await params;
  let row;
  try {
    row = await customerAppointment(actor, id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("customer.appointments");
  const tb = await getTranslations("customer.book");
  const a = row.appointment;
  const [options, config] = await Promise.all([bookingOptions({ excludeId: a.id }), bookingConfig()]);
  const when = `${formatDayLong(a.day)}, ${t("dropOff", { part: t(a.part === "morning" ? "partMorning" : "partAfternoon"), time: dropOffTime(config, a.part) })}`;

  return (
    <Page narrow>
      <ScreenHeader title={t("rescheduleTitle")} lead={t("rescheduleLead", { when })} />
      {!row.canChange || !options.enabled ? (
        <Notice tone="info">
          {t("tooLate")}{" "}
          <Link href={`/wiadomosci?auto=${a.vehicleId}` as Route} className="font-semibold underline underline-offset-4">{t("writeToUs")}</Link>
        </Notice>
      ) : (
        <ActionForm action={rescheduleOnlineAction} submitLabel={t("rescheduleSubmit")} variant="primary">
          <input type="hidden" name="id" value={a.id} />
          <SlotPicker
            defaultCategory={a.categoryId ?? "mechanika"}
            days={options.days}
            times={options.times}
            free={options.free}
            halfDays={options.halfDays}
            current={slotKey({ day: a.day, part: a.part })}
          />
        </ActionForm>
      )}
      <p className="mt-6 text-center">
        <Link href="/terminy" className="inline-flex min-h-touch items-center font-semibold underline underline-offset-4">{tb("toAppointments")}</Link>
      </p>
    </Page>
  );
}
