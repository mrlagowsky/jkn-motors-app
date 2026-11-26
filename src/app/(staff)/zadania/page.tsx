import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ArrivalList } from "@/components/staff/arrival-list";
import { ChevronRightIcon } from "@/components/ui/icons";
import { EmptyState, Page, ScreenHeader } from "@/components/ui/layout";
import { StatusChip } from "@/components/ui/status";
import { addDaysToDay, daysBetween, warsawDay } from "@/lib/calendar";
import { requireStaff } from "@/server/auth/next";
import { plannedArrivals } from "@/server/booking/service";
import { now } from "@/server/clock";
import { activeVisitsByVehicle } from "@/server/vehicles/service";
import { workshopTasks, type WorkshopTask } from "@/server/visits/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("workshopView.tasks");
  return { title: t("title") };
}

/**
 * Zadania (owner feedback 26.11.2026, F13): the workshop view's home. Today's and
 * tomorrow's arrivals with "Przyjmij", then my cars and the rest of the workshop as
 * numbered cards in task order, each with its next step. Customers by first name only.
 */
export default async function TasksPage() {
  const actor = await requireStaff();
  const t = await getTranslations("workshopView.tasks");
  const tn = await getTranslations("workshopView.next");
  const tl = await getTranslations("labels");
  const tc = await getTranslations("workshopView");
  const today = warsawDay(now());
  const tomorrow = addDaysToDay(today, 1);
  const [{ mine, others }, planned] = await Promise.all([workshopTasks(actor), plannedArrivals(actor)]);
  const arrivals = planned.filter((p) => p.day <= tomorrow).sort((a, b) => a.at.getTime() - b.at.getTime());
  const active = await activeVisitsByVehicle([...new Set(arrivals.map((a) => a.vehicleId))]);
  const inside = new Map([...active].map(([vehicleId, v]) => [vehicleId, { id: v.id, number: v.number }]));
  // A car already in needs no invitation to check in: it is on the list below.
  const expected = arrivals.filter((a) => !inside.has(a.vehicleId));
  const total = mine.length + others.length;

  const card = (task: WorkshopTask, n: number) => {
    const onSite = daysBetween(warsawDay(task.checkedInAt), today);
    return (
      <li key={task.id}>
        <Link
          href={`/wizyty/${task.id}` as Route}
          className="jkn-rise flex gap-3 rounded-card border border-line bg-bg2 p-4 transition-[border-color,transform] duration-200 hover:border-muted active:scale-[0.99]"
        >
          <span aria-hidden="true" className="display w-8 shrink-0 text-[1.6rem] leading-none text-muted tabular-nums">
            {n}
          </span>
          <span className="min-w-0 flex-1 space-y-1.5">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-[17px] font-bold">
                {task.make} {task.model}
              </span>
              {task.vip && <span className="rounded border border-red px-1 text-[11px] font-bold text-red2">{tl("vip")}</span>}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              {task.plate && <span className="rounded border border-line bg-bg3 px-2 py-0.5 font-mono text-[15px] font-bold tracking-wide">{task.plate}</span>}
              <StatusChip status={task.status} />
            </span>
            <span className={`block text-[15px] font-semibold ${task.next.actionable ? "text-warning" : "text-muted"}`}>
              {t("nextStep", { step: tn(task.next.step) })}
            </span>
            {task.customerRequest && <span className="block truncate text-[15px]">{t("job", { what: task.customerRequest })}</span>}
            <span className="block text-[13px] text-muted">
              {[task.number ? tl("orderNumber", { number: task.number }) : null, t("onSite", { days: onSite }), tc("customerFirstName", { name: task.customerFirst })]
                .filter(Boolean)
                .join(" · ")}
              {task.eta && (
                <span className={task.overdue ? "font-bold text-danger" : ""}>
                  {" · "}
                  {t("eta", { date: task.eta.split("-").reverse().slice(0, 2).join(".") })}
                  {task.overdue ? ` · ${t("overdue")}` : ""}
                </span>
              )}
            </span>
            {task.assigned.length > 0 && <span className="block text-[13px] text-muted">{t("assigned", { names: task.assigned.join(", ") })}</span>}
          </span>
          <ChevronRightIcon className="shrink-0 self-center text-muted" />
        </Link>
      </li>
    );
  };

  return (
    <Page>
      <ScreenHeader title={t("title")} lead={total > 0 ? t("lead", { total, mine: mine.length }) : undefined} />
      <div className="space-y-10">
        {expected.length > 0 && (
          <section aria-labelledby="przyjazdy-title">
            <Eyebrow className="mb-3"><span id="przyjazdy-title">{t("arrivalsTitle")} · {expected.length}</span></Eyebrow>
            <ArrivalList arrivals={expected} inside={inside} today={today} />
          </section>
        )}

        <section aria-labelledby="moje-title">
          <Eyebrow className="mb-3"><span id="moje-title">{t("mineTitle")} · {mine.length}</span></Eyebrow>
          {mine.length === 0 ? (
            <EmptyState>{total === 0 ? t("empty") : t("mineEmpty")}</EmptyState>
          ) : (
            <ol className="space-y-3">{mine.map((task, i) => card(task, i + 1))}</ol>
          )}
        </section>

        {others.length > 0 && (
          <section aria-labelledby="pozostale-title">
            <Eyebrow className="mb-3"><span id="pozostale-title">{t("othersTitle")} · {others.length}</span></Eyebrow>
            <ol className="space-y-3">{others.map((task, i) => card(task, mine.length + i + 1))}</ol>
          </section>
        )}
      </div>
    </Page>
  );
}
