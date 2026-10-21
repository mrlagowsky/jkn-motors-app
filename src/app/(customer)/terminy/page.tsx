import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@/components/ui/button-styles";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { formatKm } from "@/lib/format";
import { requireCustomer } from "@/server/auth/next";
import { openRemindersForVehicles } from "@/server/reminders/service";
import { customerGarage } from "@/server/visits/queries";
import Link from "next/link";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.appointments");
  return { title: t("title") };
}

/**
 * Terminy: upcoming and overdue dates for all the customer's cars (spec §8).
 * Snooze and "already done" arrive with the reminder engine in phase 2.
 */
export default async function AppointmentsPage() {
  const actor = await requireCustomer();
  const t = await getTranslations("customer.appointments");
  const tc = await getTranslations("car");
  const cars = await customerGarage(actor);
  const reminders = await openRemindersForVehicles(cars.map((c) => c.id));
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      {reminders.length === 0 ? (
        <EmptyState>{t("empty")}</EmptyState>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {reminders.map((r) => {
            const car = cars.find((c) => c.id === r.vehicleId);
            return (
              <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                <span>
                  <span className="block font-bold">{r.title}</span>
                  <span className="block text-[15px] text-muted">{car ? car.nickname || `${car.make} ${car.model}` : ""}</span>
                  <span className={`text-[15px] ${r.state === "overdue" ? "text-danger" : "text-muted"}`}>
                    {[r.dueDate ? tc("due", { date: r.dueDate.split("-").reverse().join(".") }) : null, r.dueKm != null ? tc("dueKm", { km: formatKm(r.dueKm) }) : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Link href="/umow" className={buttonClass("secondary")}>{tc("book")}</Link>
              </li>
            );
          })}
        </ul>
      )}
    </Page>
  );
}
