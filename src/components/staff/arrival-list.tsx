import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@/components/ui/button-styles";
import { describeJob } from "@/lib/booking";
import { addDaysToDay } from "@/lib/calendar";
import { formatDayShort, formatHour } from "@/lib/format";
import type { PlannedArrival } from "@/server/booking/service";

export type CarInside = { id: string; number: string | null };

/**
 * Cars expected today (and missed or tomorrow's), each with one main action:
 * "Przyjmij" (check-in from the booking) or, when the car is already in,
 * "W warsztacie →". Customer: first name only in the workshop view (masked
 * on the server); used by Zadania and Przyjmij auto.
 */
export async function ArrivalList({ arrivals, inside, today }: { arrivals: PlannedArrival[]; inside: ReadonlyMap<string, CarInside>; today: string }) {
  const t = await getTranslations("workshopView.tasks");
  const tw = await getTranslations("workshopBoard");
  const tl = await getTranslations("labels");
  const ts = await getTranslations("bookingServices");
  const tc = await getTranslations("workshopView");
  const tomorrow = addDaysToDay(today, 1);
  return (
    <ul className="divide-y divide-line border-y border-line">
      {arrivals.map((p) => {
        const visit = inside.get(p.vehicleId);
        const name = `${p.customerFirst} ${p.customerLast}`.trim();
        const job = describeJob(p.services, p.what, (k) => ts(k));
        const when = p.day < today ? `${t("missed")} · ${formatDayShort(p.day)}` : p.day === today ? t("today") : p.day === tomorrow ? t("tomorrow") : formatDayShort(p.day);
        const checkInHref = (p.kind === "booking" ? `/pojazdy/${p.vehicleId}/nowa-wizyta?rezerwacja=${p.id}` : `/pojazdy/${p.vehicleId}/nowa-wizyta?prosba=${p.id}`) as Route;
        return (
          <li key={`${p.kind}-${p.id}`} className="flex gap-3 py-3">
            <span className={`flex w-[4.5rem] shrink-0 flex-col items-center self-start rounded-[10px] border px-1 py-2 text-center ${p.day < today ? "border-danger/60" : "border-line"}`}>
              <span className="text-[12px] leading-tight text-muted">{p.time ? tw("hour") : tw("hourAny")}</span>
              <span className="font-bold tabular-nums">{p.time ? formatHour(p.time) : "—"}</span>
            </span>
            <span className="min-w-0 flex-1 space-y-1">
              <span className={`block text-[13px] font-bold uppercase tracking-wide ${p.day < today ? "text-danger" : p.day === today ? "text-red2" : "text-muted"}`}>{when}</span>
              <Link href={`/pojazdy/${p.vehicleId}` as Route} className="flex flex-wrap items-center gap-2 font-bold hover:text-red2">
                {p.make} {p.model}
                {p.vip && <span className="rounded border border-red px-1 text-[11px] text-red2">{tl("vip")}</span>}
              </Link>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] text-muted">
                {p.plate && <span className="rounded border border-line bg-bg3 px-1.5 font-mono text-[14px] font-semibold tracking-wide text-ink">{p.plate}</span>}
                {name && <span>{tc("customerFirstName", { name })}</span>}
              </span>
              {job && <span className="block text-[15px]">{job}</span>}
              <span className="block pt-1">
                {visit ? (
                  <Link href={`/wizyty/${visit.id}` as Route} className={`${buttonClass("secondary")} px-5`}>
                    {t("inWorkshop")}
                  </Link>
                ) : (
                  <Link href={checkInHref} className={`${buttonClass("primary")} px-6`}>
                    {t("checkIn")}
                  </Link>
                )}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
