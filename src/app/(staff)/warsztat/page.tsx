import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ChevronRightIcon } from "@/components/ui/icons";
import { EmptyState, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { StatusChip } from "@/components/ui/status";
import { Tabs } from "@/components/ui/tabs";
import { describeJob } from "@/lib/booking";
import { addDaysToDay, daysBetween, warsawDay } from "@/lib/calendar";
import { formatDateTime, formatDayLong, formatDayShort, formatHour } from "@/lib/format";
import { requireOfficeView } from "@/server/auth/next";
import { bookingConfig, plannedArrivals, requestsWithoutDate, type PlannedArrival } from "@/server/booking/service";
import { now } from "@/server/clock";
import { openQuoteVisitIds } from "@/server/quotes/service";
import { staffDirectory, workshopBoard } from "@/server/visits/queries";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("staff.workshop");
  return { title: t("title") };
}

/** The job is under way (a car on hold stays with the job, owner's call 29.10). */
const WORKING = ["diagnosing", "in_progress", "on_hold", "quality_check"];
/** The car is here, but nothing happens until something else does. */
const WAITING = ["checked_in", "quote_pending", "waiting_parts"];
/** Finished, waiting for the customer: a section of its own (owner 15.12.2026 — easier with many cars). */
const READY = ["ready"];

type Row = Awaited<ReturnType<typeof workshopBoard>>[number];

/**
 * W warsztacie (spec §9, US-S01): what is on the premises and what is coming.
 * Cars being worked on, cars waiting on the yard (and for what), and every
 * planned arrival with the job — all ordered by the date of arrival, earliest
 * or latest first. "Moje" narrows the cars to the employee's own.
 */
export default async function WorkshopPage({ searchParams }: PageProps<"/warsztat">) {
  const actor = await requireOfficeView();
  const { filtr, kolejnosc } = await searchParams;
  const mine = filtr === "moje";
  const latestFirst = kolejnosc === "najpozniej";
  const t = await getTranslations("staff.workshop");
  const tw = await getTranslations("workshopBoard");
  const ta = await getTranslations("archive");
  const tl = await getTranslations("labels");
  const tq = await getTranslations("quotes");
  const tb = await getTranslations("booking");
  const ts = await getTranslations("bookingServices");
  const tqb = await getTranslations("quotesBoard");
  const [rows, open, planned, waitingRequests, staff, booking] = await Promise.all([
    workshopBoard(actor, { mine }),
    openQuoteVisitIds(),
    plannedArrivals(actor),
    requestsWithoutDate(actor),
    staffDirectory(),
    bookingConfig(),
  ]);
  const today = warsawDay(now());
  const tomorrow = addDaysToDay(today, 1);
  // Extra work waiting for the customer (an initial quote shows as its own status).
  const awaiting = new Set(open.filter((q) => q.type === "additional").map((q) => q.visitId));
  const firstName = (id: string) => staff.find((s) => s.id === id)?.firstName ?? "";

  const order = (a: Date, b: Date) => (latestFirst ? b.getTime() - a.getTime() : a.getTime() - b.getTime());
  const working = rows.filter((r) => WORKING.includes(r.status)).sort((a, b) => order(a.checkedInAt, b.checkedInAt));
  const waiting = rows.filter((r) => WAITING.includes(r.status)).sort((a, b) => order(a.checkedInAt, b.checkedInAt));
  const ready = rows.filter((r) => READY.includes(r.status)).sort((a, b) => order(a.checkedInAt, b.checkedInAt));
  const missed = planned.filter((p) => p.missed).sort((a, b) => order(a.at, b.at));
  const upcoming = planned.filter((p) => !p.missed).sort((a, b) => order(a.at, b.at));
  const days = [...new Set(upcoming.map((p) => p.day))];

  const href = (q: { filtr?: string | null; kolejnosc?: string | null }) => {
    const p = new URLSearchParams();
    const f = q.filtr === undefined ? (mine ? "moje" : null) : q.filtr;
    const k = q.kolejnosc === undefined ? (latestFirst ? "najpozniej" : null) : q.kolejnosc;
    if (f) p.set("filtr", f);
    if (k) p.set("kolejnosc", k);
    const s = p.toString();
    return (s ? `/warsztat?${s}` : "/warsztat") as Route;
  };
  // One half of a two-way switch (filter, order).
  const segment = (active: boolean) =>
    `inline-flex min-h-touch items-center px-4 text-[15px] font-semibold transition-colors ${active ? "bg-red/15 text-ink" : "text-muted hover:text-ink"}`;

  const carRow = (r: Row, section: "working" | "waiting") => {
    const onSite = daysBetween(warsawDay(r.checkedInAt), today);
    const overdue = r.eta != null && r.eta < today && r.status !== "ready";
    const names = r.assignedEmployeeIds.map(firstName).filter(Boolean);
    return (
      <li key={r.id}>
        <Link href={`/wizyty/${r.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
          <span className="min-w-0 flex-1 space-y-0.5">
            {section === "working" ? (
              <StatusChip status={r.status} />
            ) : (
              <span className={`block text-[13px] font-bold uppercase tracking-wide ${r.status === "ready" ? "text-success" : "text-warning"}`}>
                {r.status === "checked_in" && r.quoteAccepted ? tw("waitFor.accepted") : tw(`waitFor.${r.status}` as "waitFor.ready")}
              </span>
            )}
            <span className="flex flex-wrap items-center gap-2 font-bold">
              {r.make} {r.model}
              {r.vip && <span className="rounded border border-red px-1 text-[11px] text-red2">{tl("vip")}</span>}
            </span>
            <span className="block text-[15px] text-muted">{[r.plate, `${r.customerFirst} ${r.customerLast}`.trim(), r.number ? tl("orderNumber", { number: r.number }) : null].filter(Boolean).join(" · ")}</span>
            {r.customerRequest && <span className="block truncate text-[15px]">{tw("job", { what: r.customerRequest })}</span>}
            {awaiting.has(r.id) && <span className="block text-[13px] font-semibold text-warning">{tq("pendingBadge")}</span>}
            <span className="block text-[13px] text-muted">
              {tw("arrived", { date: formatDateTime(r.checkedInAt) })} · {tw("onSite", { days: onSite })}
              {r.eta && (
                <span className={overdue ? "font-bold text-danger" : ""}>
                  {" · "}
                  {tw("eta", { date: r.eta.split("-").reverse().join(".") })}
                  {overdue ? ` · ${tw("overdue")}` : ""}
                </span>
              )}
            </span>
            {names.length > 0 && <span className="block text-[13px] text-muted">{tw("assigned", { names: names.join(", ") })}</span>}
          </span>
          <ChevronRightIcon className="shrink-0 text-muted" />
        </Link>
      </li>
    );
  };

  const arrivalRow = (p: PlannedArrival) => {
    // No hour yet: the car comes some time during opening hours ("8–18").
    const time = p.time ? formatHour(p.time) : `${Number(booking.openFrom.slice(0, 2))}–${Number(booking.openTo.slice(0, 2))}`;
    const job = [describeJob(p.services, p.what, (k) => ts(k)), p.category].filter(Boolean).join(" · ");
    return (
      <li key={`${p.kind}-${p.id}`}>
        <Link
          href={(p.kind === "booking" ? `/terminarz/${p.id}` : `/do-kontaktu/prosby/${p.id}`) as Route}
          className="flex min-h-touch items-center gap-3 py-3 hover:text-red2"
        >
          <span className="flex w-[4.5rem] shrink-0 flex-col items-center rounded-[10px] border border-line px-1 py-2 text-center">
            <span className="text-[12px] leading-tight text-muted">{p.time ? tw("hour") : tw("hourAny")}</span>
            <span className="font-bold tabular-nums">{time}</span>
          </span>
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="flex flex-wrap items-center gap-2 font-bold">
              {p.make} {p.model}
              {p.vip && <span className="rounded border border-red px-1 text-[11px] text-red2">{tl("vip")}</span>}
              {/* Checked in without the booking: the Terminarz links the two ("Połącz ze zleceniem"). */}
              {p.carInside && (
                <span className="rounded border border-success/60 px-1.5 text-[11px] font-semibold uppercase tracking-wide text-success">
                  {tw("carInside")}
                  {p.activeVisit?.number ? ` · ${p.activeVisit.number}` : ""}
                </span>
              )}
            </span>
            <span className="block text-[15px] text-muted">{[p.plate, `${p.customerFirst} ${p.customerLast}`.trim()].filter(Boolean).join(" · ")}</span>
            {job && <span className="block text-[15px]">{job}</span>}
            <span className="block text-[13px] text-muted">
              {[
                p.missed ? formatDayShort(p.day) : null,
                p.kind === "booking" ? (p.bayName ?? tw("noBay")) : tw("fromRequest"),
                p.endDay ? tw("until", { day: formatDayShort(p.endDay) }) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          <ChevronRightIcon className="shrink-0 text-muted" />
        </Link>
      </li>
    );
  };

  const dayTitle = (day: string) => (day === today ? `${tw("today")} · ${formatDayLong(day)}` : day === tomorrow ? `${tw("tomorrow")} · ${formatDayLong(day)}` : formatDayLong(day));
  const onSiteCount = working.length + waiting.length + ready.length;

  return (
    <Page>
      <ScreenHeader title={t("title")} lead={tw("summary", { onSite: onSiteCount, planned: planned.length })} />
      <Tabs
        current="auta"
        items={[
          { key: "auta", label: tb("tabCars"), href: "/warsztat", count: onSiteCount },
          { key: "terminarz", label: tb("title"), href: "/terminarz" },
          { key: "wyceny", label: tqb("title"), href: "/warsztat/wyceny" },
          { key: "archiwum", label: ta("title"), href: "/warsztat/archiwum" },
        ]}
      />

      {/* Jump to a section: on a phone the planned arrivals are far down. */}
      <nav aria-label={tw("jumpTo")} className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:px-0">
        {[
          { id: "w-pracy", label: tw("jumpWorking"), n: working.length },
          { id: "na-placu", label: tw("jumpWaiting"), n: waiting.length },
          { id: "do-wydania", label: tw("jumpReady"), n: ready.length },
          { id: "przyjazdy", label: tw("jumpPlanned"), n: planned.length },
        ].map((s) => (
          <a key={s.id} href={`#${s.id}`} className="inline-flex min-h-touch shrink-0 items-center gap-2 rounded-full border border-line px-4 text-[15px] font-semibold hover:border-muted">
            {s.label}
            <span className="rounded-full bg-bg3 px-1.5 text-[12px]">{s.n}</span>
          </a>
        ))}
      </nav>

      <div className="mb-8 flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-full border border-line" role="group" aria-label={tw("filter")}>
          <Link href={href({ filtr: null })} aria-current={!mine ? "page" : undefined} className={segment(!mine)}>{tw("all")}</Link>
          <Link href={href({ filtr: "moje" })} aria-current={mine ? "page" : undefined} className={`${segment(mine)} border-l border-line`}>{tw("mine")}</Link>
        </div>
        <div className="inline-flex overflow-hidden rounded-full border border-line" role="group" aria-label={tw("sort")}>
          <Link href={href({ kolejnosc: null })} aria-current={!latestFirst ? "page" : undefined} className={segment(!latestFirst)} title={tw("sort")}>↑ {tw("sortAsc")}</Link>
          <Link href={href({ kolejnosc: "najpozniej" })} aria-current={latestFirst ? "page" : undefined} className={`${segment(latestFirst)} border-l border-line`} title={tw("sort")}>↓ {tw("sortDesc")}</Link>
        </div>
      </div>

      <div className="space-y-10">
        <section id="w-pracy" aria-labelledby="w-pracy-title" className="scroll-mt-4">
          <Eyebrow className="mb-1"><span id="w-pracy-title">{tw("sectionWorking")} · {working.length}</span></Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{tw("sectionWorkingHint")}</p>
          {working.length === 0 ? (
            <EmptyState>{rows.length === 0 && !mine ? t("empty") : tw("workingEmpty")}</EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">{working.map((r) => carRow(r, "working"))}</ul>
          )}
        </section>

        <section id="na-placu" aria-labelledby="na-placu-title" className="scroll-mt-4">
          <Eyebrow className="mb-1"><span id="na-placu-title">{tw("sectionWaiting")} · {waiting.length}</span></Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{tw("sectionWaitingHint")}</p>
          {waiting.length === 0 ? (
            <EmptyState>{tw("waitingEmpty")}</EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">{waiting.map((r) => carRow(r, "waiting"))}</ul>
          )}
        </section>

        <section id="do-wydania" aria-labelledby="do-wydania-title" className="scroll-mt-4">
          <Eyebrow className="mb-1"><span id="do-wydania-title">{tw("sectionReady")} · {ready.length}</span></Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{tw("sectionReadyHint")}</p>
          {ready.length === 0 ? (
            <EmptyState>{tw("readyEmpty")}</EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">{ready.map((r) => carRow(r, "waiting"))}</ul>
          )}
        </section>

        <section id="przyjazdy" aria-labelledby="przyjazdy-title" className="scroll-mt-4">
          <Eyebrow className="mb-1"><span id="przyjazdy-title">{tw("sectionPlanned")} · {planned.length}</span></Eyebrow>
          <p className="mb-3 text-[15px] text-muted">{tw("sectionPlannedHint")}</p>
          {mine && <p className="mb-3 text-[13px] text-muted">{tw("mineNote")}</p>}
          {missed.length > 0 && (
            <div className="mb-6 rounded-card border border-danger/60 px-4 pt-3">
              <p className="font-bold text-danger">{tw("missedTitle")}</p>
              <p className="text-[15px] text-muted">{tw("missedHint")}</p>
              <ul className="divide-y divide-line">{missed.map(arrivalRow)}</ul>
            </div>
          )}
          {upcoming.length === 0 && missed.length === 0 ? (
            <EmptyState>{tw("plannedEmpty")}</EmptyState>
          ) : (
            <div className="space-y-6">
              {days.map((day) => (
                <div key={day}>
                  <h3 className={`mb-1 font-bold ${day === today ? "text-red2" : ""}`}>{dayTitle(day)}</h3>
                  <ul className="divide-y divide-line border-y border-line">{upcoming.filter((p) => p.day === day).map(arrivalRow)}</ul>
                </div>
              ))}
            </div>
          )}
          {waitingRequests > 0 && (
            <div className="mt-4">
              <Notice tone="info">
                <Link href="/do-kontaktu?tab=prosby" className="font-semibold underline underline-offset-4">{tw("requestsWaiting", { n: waitingRequests })}</Link>
              </Notice>
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}
