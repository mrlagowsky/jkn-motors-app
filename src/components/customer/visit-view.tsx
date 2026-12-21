/* eslint-disable @next/next/no-img-element -- staff photos are plain public paths */
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Gallery } from "@/components/media/gallery";
import { Card, EmptyState } from "@/components/ui/layout";
import { StatusChip, StatusTimeline } from "@/components/ui/status";
import { IntakeProtocolSummary } from "@/components/staff/intake-protocol-fields";
import { formatDate, formatKm, formatMoney, formatPriceRange, formatTime } from "@/lib/format";
import type { visitViewForCustomer } from "@/server/visits/queries";
import { QuoteCards, QuoteWaitingNotice } from "./quote-card";

type View = Awaited<ReturnType<typeof visitViewForCustomer>>;

/**
 * Customer view of one visit (spec §8): status timeline, estimated ready
 * date, progress feed with photos/videos, the team, work done (gross; net and
 * VAT for companies), quality check and parts shown. Costs are omitted on
 * read-only links. An unpriced item (0 grosze, F4) comes with gross/net null
 * and shows no amount; "Razem" is shown only when something is priced.
 */
export async function CustomerVisitView({ view, signInNext }: { view: View; /** Read-only link: where signing in leads. */ signInNext?: string }) {
  const t = await getTranslations("customerVisit");
  const tl = await getTranslations("labels");
  const tc = await getTranslations("car");
  const tp = await getTranslations("intakeProtocol");
  const { visit, items, totals, changes, media, updates, team } = view;
  const reached = changes.map((c) => c.to);
  const active = !["delivered", "cancelled"].includes(visit.status);
  // Until the car is finished, the list is the scope of work rather than work done.
  const workOngoing = active && visit.status !== "ready" && !visit.isBackfill;
  // A waiting initial quote already lists the proposed items with their prices.
  const inQuote = view.quotes.some((q) => q.status === "sent" && q.type === "initial");
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <p className="eyebrow flex flex-wrap items-center gap-2">
          {/* Historic entries have no order number: their title says what they are. */}
          <span>{visit.number ? t("title", { number: visit.number }) : visit.externalWorkshopName ? tc("external") : tc("backfill")}</span>
          <StatusChip status={visit.status} audience="customer" />
        </p>
        <h1 className="display text-[clamp(1.8rem,8vw,2.6rem)]">{view.vehicle.nickname || `${view.vehicle.make} ${view.vehicle.model}`}</h1>
        {active && visit.eta && <p className="text-lg">{t("eta", { date: visit.eta.split("-").reverse().join(".") })}</p>}
        {visit.isBackfill && visit.externalWorkshopName && <p className="text-warning">{visit.externalWorkshopName}</p>}
      </header>

      <QuoteCards view={view} part="open" />
      {signInNext && view.quoteWaiting && <QuoteWaitingNotice next={signInNext} />}

      {!visit.isBackfill && visit.status !== "cancelled" && (
        <Card>
          <Eyebrow className="mb-3">{t("timeline")}</Eyebrow>
          <StatusTimeline status={visit.status} reached={reached} />
        </Card>
      )}

      {team.length > 0 && (
        <Card>
          <Eyebrow className="mb-3">{active ? t("team") : t("teamPast")}</Eyebrow>
          <ul className="flex flex-wrap gap-4">
            {team.map((m) => (
              <li key={m.firstName} className="flex items-center gap-2">
                {m.photoUrl ? (
                  <img src={m.photoUrl} alt="" className="h-10 w-10 rounded-full object-cover" />
                ) : (
                  <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded-full bg-bg3 font-bold">
                    {m.firstName.slice(0, 1)}
                  </span>
                )}
                <span className="font-semibold">{m.firstName}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <section aria-labelledby="feed-title">
        <Eyebrow className="mb-3"><span id="feed-title">{t("feed")}</span></Eyebrow>
        {updates.length === 0 ? (
          <EmptyState>{t("feedEmpty")}</EmptyState>
        ) : (
          <ol className="space-y-4">
            {updates.map((u) => (
              <Card as="li" key={u.id}>
                <p className="label mb-2 text-muted">
                  {u.author.firstName} · {formatDate(u.publishedAt)} {formatTime(u.publishedAt)}
                </p>
                {u.text && <p className="mb-3 whitespace-pre-line">{u.text}</p>}
                <Gallery items={u.media} />
              </Card>
            ))}
          </ol>
        )}
      </section>

      {media.length > 0 && (
        <section aria-labelledby="media-title">
          <Eyebrow className="mb-3"><span id="media-title">{t("media")}</span></Eyebrow>
          <Gallery items={media} />
        </section>
      )}

      {!inQuote && <Card>
        <Eyebrow className="mb-3">{visit.workProposed ? t("itemsProposed") : workOngoing ? t("itemsInProgress") : t("items")}</Eyebrow>
        {items.length === 0 ? (
          <p className="text-muted">{t("itemsEmpty")}</p>
        ) : (
          <ul className="divide-y divide-line">
            {items.map((i) => (
              <li key={i.id} className="py-3">
                <p className="flex justify-between gap-3">
                  <span className="font-semibold">{i.name}</span>
                  {i.gross != null && <span className="shrink-0 text-right">{formatPriceRange(i.gross, i.grossMax)}</span>}
                </p>
                <p className="text-[15px] text-muted">
                  {[
                    // Done work in the past tense; work still to do as what it will be. "Inne" says
                    // nothing to a customer (owner 15.12.2026): no kind word for kind "other".
                    i.kind === "other" ? null : i.performedBy || !workOngoing ? tl(`kinds.${i.kind}`) : tl(`kindsPlanned.${i.kind}`),
                    i.component,
                    i.performedBy ? t("doneBy", { name: i.performedBy }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {i.estimated && <p className="text-[13px] text-warning">{t("estimated")}</p>}
                {i.description && <p className="text-[15px]">{i.description}</p>}
                {i.parts.length > 0 && <p className="text-[15px] text-muted">{t("parts", { list: i.parts.map((p) => `${p.qty}× ${p.name}${p.brand ? ` ${p.brand}` : ""}`).join(", ") })}</p>}
                {i.torqueConfirmed && (i.performedBy || !workOngoing) && <p className="text-[13px] text-success">{t("torque")}</p>}
                {i.net != null && <p className="text-[13px] text-muted">{formatMoney(i.net)} {tl("net")} · {tl("vat")} {i.vatRate}%</p>}
              </li>
            ))}
          </ul>
        )}
        {totals && items.length > 0 && (
          <div className="mt-3 border-t border-line pt-3">
            {totals.net != null && (
              <p className="flex justify-between text-muted"><span>{tl("net")}</span><span>{formatMoney(totals.net)}</span></p>
            )}
            {totals.vat != null && (
              <p className="flex justify-between text-muted"><span>{tl("vat")}</span><span>{formatMoney(totals.vat)}</span></p>
            )}
            <p className="display mt-1 flex justify-between text-2xl"><span>{t("total")}</span><span>{formatPriceRange(totals.gross, totals.grossMax)}</span></p>
            {totals.grossMax != null && <p className="mt-1 text-[13px] text-muted">{t("rangeNote")}</p>}
          </div>
        )}
      </Card>}

      {/* What was agreed at check-in (owner 15.12.2026): test drive, wash, old parts. */}
      {visit.intakeProtocol && !visit.isBackfill && (
        <Card>
          <Eyebrow className="mb-3">{tp("customerTitle")}</Eyebrow>
          <IntakeProtocolSummary value={visit.intakeProtocol} />
        </Card>
      )}

      <QuoteCards view={view} part="history" />

      {(visit.qualityCheckedBy || visit.partsShown || visit.summaryForCustomer || visit.mileageOutKm != null) && (
        <Card>
          <Eyebrow className="mb-3">{t("summary")}</Eyebrow>
          {visit.summaryForCustomer && <p className="mb-2 whitespace-pre-line">{visit.summaryForCustomer}</p>}
          {visit.qualityCheckedBy && <p className="text-[15px]">{t("qcBy", { name: visit.qualityCheckedBy })}</p>}
          {visit.partsShown && <p className="text-[15px]">{t("partsShown")}</p>}
          {visit.mileageOutKm != null && <p className="text-[15px] text-muted">{t("mileageOut", { km: formatKm(visit.mileageOutKm) })}</p>}
        </Card>
      )}
    </div>
  );
}
