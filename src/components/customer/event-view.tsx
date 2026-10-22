/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { buttonClass } from "@/components/ui/button-styles";
import { MapPinIcon } from "@/components/ui/icons";
import { Card, Notice } from "@/components/ui/layout";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import type { EventView as Data } from "@/server/events/service";

/** Branded event page (spec §7): title, date, place with a map link, description, photo, places left, RSVP. */
export async function EventView({ data, photoUrl, rsvp }: { data: Data; photoUrl: string | null; rsvp: ReactNode }) {
  const t = await getTranslations("events");
  const { event, placesLeft, myRsvp, blocker } = data;
  const map = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.place)}`;
  return (
    <div className="space-y-6">
      {photoUrl && <img src={photoUrl} alt="" className="aspect-video w-full rounded-card object-cover" />}
      <header className="space-y-2">
        <Eyebrow>{t("eyebrow")}</Eyebrow>
        <h1 className="display text-[clamp(2rem,9vw,3rem)]">{event.title}</h1>
        <p className="text-lg font-semibold">
          {formatDateTime(event.startsAt)}
          {/* Same day: only the end time ("10:00–13:00"). */}
          {event.endsAt ? (formatDate(event.endsAt) === formatDate(event.startsAt) ? `–${formatTime(event.endsAt)}` : ` – ${formatDateTime(event.endsAt)}`) : ""}
        </p>
        <a href={map} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-touch items-center gap-2 underline underline-offset-4">
          <MapPinIcon /> {event.place}
        </a>
      </header>
      {event.description && <p className="whitespace-pre-line">{event.description}</p>}
      <Card>
        {placesLeft != null && <p className="mb-2 font-semibold">{placesLeft > 0 ? t("placesLeft", { n: placesLeft }) : t("full")}</p>}
        {event.rsvpDeadline && <p className="mb-3 text-[15px] text-muted">{t("deadline", { date: formatDateTime(event.rsvpDeadline) })}</p>}
        {myRsvp && <Notice tone={myRsvp.status === "yes" ? "success" : "info"}>{t(`mine_${myRsvp.status}`)}</Notice>}
        <div className="mt-4">{blocker ? <p className="text-muted">{t(`blocker_${blocker}`)}</p> : rsvp}</div>
      </Card>
      <a href={map} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", true)}>
        <MapPinIcon /> {t("directions")}
      </a>
    </div>
  );
}
