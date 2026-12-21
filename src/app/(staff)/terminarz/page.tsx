import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select } from "@/components/ui/field";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card, Collapsible, EmptyState, Notice, Page, ScreenHeader } from "@/components/ui/layout";
import { Tabs } from "@/components/ui/tabs";
import { DAY_PARTS, describeJob, holds, type DayPart } from "@/lib/booking";
import { addDaysToDay, warsawDay, weekdayOf } from "@/lib/calendar";
import { formatDayLong, formatDayShort, formatHour } from "@/lib/format";
import { requireOfficeView } from "@/server/auth/next";
import { dayBoard, weekStrip } from "@/server/booking/service";
import { now } from "@/server/clock";
import { staffCounts } from "@/server/visits/queries";
import { addClosureAction, removeClosureAction } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("booking");
  return { title: t("title") };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

type Row = Awaited<ReturnType<typeof dayBoard>>["bookings"][number];

/**
 * Terminarz (US-S01): a week strip with arrivals and load, then one day by
 * bay and half-day — who comes, who is on the lift, what is closed. Bookings
 * without a bay are listed apart. Admins close bays or the whole workshop.
 */
export default async function SchedulePage({ searchParams }: PageProps<"/terminarz">) {
  const actor = await requireOfficeView();
  const sp = await searchParams;
  const today = warsawDay(now());
  const day = typeof sp.dzien === "string" && DATE.test(sp.dzien) ? sp.dzien : today;
  const monday = addDaysToDay(day, 1 - weekdayOf(day));
  const t = await getTranslations("booking");
  const tw = await getTranslations("staff.workshop");
  const ts = await getTranslations("bookingServices");
  const ta = await getTranslations("archive");
  const tqb = await getTranslations("quotesBoard");
  const [board, week, counts] = await Promise.all([dayBoard(actor, day), weekStrip(actor, monday), staffCounts(actor)]);
  const isAdmin = actor.user.role === "admin";
  const href = (d: string) => `/terminarz?dzien=${d}` as Route;
  const { openFrom, splitAt, openTo } = board.config;
  const partLabel = (p: DayPart) => `${t(p)} · ${p === "morning" ? `${formatHour(openFrom)}–${formatHour(splitAt)}` : `${formatHour(splitAt)}–${formatHour(openTo)}`}`;

  const bookingCard = (r: Row, part: DayPart) => {
    const a = r.appointment;
    const startsHere = a.day === day && a.part === part;
    return (
      <Link
        key={a.id}
        href={`/terminarz/${a.id}` as Route}
        className={`flex items-center justify-between gap-2 rounded-[10px] border px-3 py-2 transition-colors hover:border-muted ${
          a.status === "no_show" ? "border-line opacity-60" : startsHere ? "border-red/60 bg-red/5" : "border-line bg-bg3/40"
        }`}
      >
        <span className="min-w-0">
          <span className="block truncate font-semibold">
            {r.make} {r.model}
            {r.plate ? <span className="font-normal text-muted"> · {r.plate}</span> : null}
          </span>
          <span className="block truncate text-[13px] text-muted">
            {[`${r.customerFirst} ${r.customerLast}`.trim(), describeJob(a.services, a.what, (k) => ts(k))].filter(Boolean).join(" · ")}
          </span>
          <span className="block text-[13px]">
            {[
              startsHere ? (a.arrivalTime ? t("atHour", { time: formatHour(a.arrivalTime) }) : t("anyHourShort")) : null,
              a.status !== "scheduled" ? t(`status_${a.status}`) : null,
              !startsHere ? (a.day === day ? t("continuesMorning") : t("continues", { day: formatDayShort(a.day) })) : null,
              a.endDay !== day ? t("until", { day: formatDayShort(a.endDay) }) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        <ChevronRightIcon className="shrink-0 text-muted" />
      </Link>
    );
  };

  const unassigned = board.bookings.filter((r) => !r.appointment.bayId);

  return (
    <Page>
      <ScreenHeader title={tw("title")} />
      <Tabs
        current="terminarz"
        items={[
          { key: "auta", label: t("tabCars"), href: "/warsztat", count: counts.inWorkshop },
          { key: "terminarz", label: t("title"), href: "/terminarz" },
          { key: "wyceny", label: tqb("title"), href: "/warsztat/wyceny" },
          { key: "archiwum", label: ta("title"), href: "/warsztat/archiwum" },
        ]}
      />
      {!board.config.enabled && (
        <div className="mb-6">
          <Notice tone="warning">
            {t("disabled")}{" "}
            {isAdmin && (
              <Link href="/admin/ustawienia" className="font-semibold underline underline-offset-4">{t("openSettings")}</Link>
            )}
          </Notice>
        </div>
      )}

      <nav aria-label={t("weekNav")} className="mb-6">
        <div className="mb-2 flex items-center justify-between">
          <Link href={href(addDaysToDay(monday, -7))} className="inline-flex min-h-touch items-center px-2 font-semibold text-muted hover:text-ink">← {t("prevWeek")}</Link>
          {day !== today && <Link href="/terminarz" className="inline-flex min-h-touch items-center px-2 font-semibold underline underline-offset-4">{t("today")}</Link>}
          <Link href={href(addDaysToDay(monday, 7))} className="inline-flex min-h-touch items-center px-2 font-semibold text-muted hover:text-ink">{t("nextWeek")} →</Link>
        </div>
        <ul className="grid grid-cols-7 gap-1">
          {week.map((w) => {
            const active = w.day === day;
            const pct = w.load.total ? Math.round((w.load.taken / w.load.total) * 100) : 0;
            return (
              <li key={w.day}>
                <Link
                  href={href(w.day)}
                  aria-current={active ? "date" : undefined}
                  className={`flex min-h-[72px] flex-col items-center justify-between rounded-[10px] border px-1 py-2 text-center transition-colors ${
                    active ? "border-red bg-red/10" : "border-line hover:border-muted"
                  } ${w.open ? "" : "opacity-50"}`}
                >
                  <span className="text-[12px] leading-tight text-muted">{formatDayShort(w.day).split(" ")[0]}</span>
                  <span className={`font-bold leading-tight ${w.day === today ? "text-red2" : ""}`}>{w.day.slice(8, 10)}</span>
                  {w.open ? (
                    <span className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-bg3" aria-label={t("loadLabel", { taken: w.load.taken, total: w.load.total })}>
                      <span className={`block h-full ${pct >= 90 ? "bg-red" : "bg-muted"}`} style={{ width: `${pct}%` }} />
                    </span>
                  ) : (
                    <span className="text-[11px] text-muted">{t("closedShort")}</span>
                  )}
                  {w.arrivals > 0 && <span className="text-[11px] font-semibold">{t("arrivalsShort", { n: w.arrivals })}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <h2 className="display mb-4 text-2xl">
        {formatDayLong(day)}
        {!board.open && <span className="ml-2 align-middle text-[15px] font-semibold text-muted normal-case">{t("closedDay")}</span>}
      </h2>

      <div className="space-y-4">
        {board.bays.map((b) => (
          <Card key={b.id} className={b.active ? "" : "opacity-60"}>
            <p className="mb-3 flex items-center justify-between gap-2">
              <span className="font-bold">{b.name}</span>
              <span className="text-[13px] text-muted">{t(`bayType_${b.type}`)}</span>
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {DAY_PARTS.map((p) => {
                const here = board.bookings.filter((r) => r.appointment.bayId === b.id && holds(r.appointment, { day, part: p }));
                const closed = board.closures.find((c) => (c.bayId === null || c.bayId === b.id) && (c.part === null || c.part === p));
                return (
                  <div key={p}>
                    <p className="label mb-1 text-muted">{partLabel(p)}</p>
                    <div className="space-y-2">
                      {here.map((r) => bookingCard(r, p))}
                      {closed ? (
                        <p className="rounded-[10px] border border-dashed border-line px-3 py-2 text-[15px] text-muted">
                          {t("closed")}{closed.reason ? ` · ${closed.reason}` : ""}
                        </p>
                      ) : here.length === 0 ? (
                        <p className="rounded-[10px] border border-dashed border-line px-3 py-2 text-[15px] text-muted">{t("free")}</p>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        ))}
      </div>

      {unassigned.length > 0 && (
        <section className="mt-6">
          <Eyebrow className="mb-3">{t("noBay")}</Eyebrow>
          <div className="space-y-2">{unassigned.map((r) => bookingCard(r, r.appointment.day === day ? r.appointment.part : "morning"))}</div>
        </section>
      )}

      {board.cancelled.length > 0 && (
        <section className="mt-6">
          <Eyebrow className="mb-3">{t("cancelledTitle")}</Eyebrow>
          <ul className="divide-y divide-line border-y border-line text-[15px] text-muted">
            {board.cancelled.map((r) => (
              <li key={r.appointment.id} className="py-2">
                <Link href={`/terminarz/${r.appointment.id}` as Route} className="hover:text-ink">
                  {r.make} {r.model} · {`${r.customerFirst} ${r.customerLast}`.trim()}
                  {r.appointment.cancelReason ? ` · ${r.appointment.cancelReason}` : ""}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {board.bookings.length === 0 && board.bays.length === 0 && <EmptyState>{t("empty")}</EmptyState>}
      <p className="mt-6 text-[15px] text-muted">{t("newHint")}</p>

      {isAdmin && (
        <Card className="mt-6">
          {board.closures.length > 0 && (
            <ul className="mb-4 space-y-2">
              {board.closures.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {c.bayId ? board.bays.find((b) => b.id === c.bayId)?.name : t("wholeWorkshop")} · {c.fromDay === c.toDay ? formatDayShort(c.fromDay) : `${formatDayShort(c.fromDay)} – ${formatDayShort(c.toDay)}`}
                    {c.part ? ` · ${t(c.part)}` : ""}
                    {c.reason ? <span className="text-muted"> · {c.reason}</span> : null}
                  </span>
                  <ActionForm action={removeClosureAction} submitLabel={t("removeClosure")} variant="ghost" block={false} className="contents">
                    <input type="hidden" name="id" value={c.id} />
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
          <Collapsible open={false} label={t("closureTitle")}>
            <ActionForm action={addClosureAction} submitLabel={t("closureSubmit")}>
              <Select id="closure-bay" name="bayId" label={t("closureBay")} defaultValue="">
                <option value="">{t("wholeWorkshop")}</option>
                {board.bays.filter((b) => b.active).map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </Select>
              <div className="grid grid-cols-2 gap-2">
                <Field id="closure-from" name="fromDay" type="date" label={t("closureFrom")} defaultValue={day} />
                <Field id="closure-to" name="toDay" type="date" label={t("closureTo")} defaultValue={day} />
              </div>
              <Select id="closure-part" name="part" label={t("closurePart")} defaultValue="">
                <option value="">{t("wholeDay")}</option>
                {DAY_PARTS.map((p) => (
                  <option key={p} value={p}>{t(p)}</option>
                ))}
              </Select>
              <Field id="closure-reason" name="reason" label={t("closureReason")} />
            </ActionForm>
          </Collapsible>
        </Card>
      )}
    </Page>
  );
}
