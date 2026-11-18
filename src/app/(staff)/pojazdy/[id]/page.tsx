/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Gallery } from "@/components/media/gallery";
import { MediaUploader } from "@/components/media/uploader";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { Field } from "@/components/ui/field";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card, EmptyState, Page } from "@/components/ui/layout";
import { StatusChip, staffStatusLabel } from "@/components/ui/status";
import { Tabs } from "@/components/ui/tabs";
import { describeJob } from "@/lib/booking";
import { formatDate, formatDayLong, formatHour, formatKm, formatMoney } from "@/lib/format";
import { formatPhone } from "@/lib/identity";
import { requireStaff } from "@/server/auth/next";
import { hasCapability } from "@/server/authz/capabilities";
import { arrivalLabel, bookingConfig, nextAppointmentForVehicle } from "@/server/booking/service";
import { isDomainError } from "@/server/errors";
import { coverUrlFor, mediaForVehicle } from "@/server/media/service";
import { openRemindersForVehicle } from "@/server/reminders/service";
import { recordRecentView } from "@/server/search/service";
import { getSettings } from "@/server/settings/service";
import { getVehicleForStaff } from "@/server/vehicles/service";
import { recommendationsForVehicle } from "@/server/visits/items";
import { vehicleHistoryForStaff } from "@/server/visits/queries";
import { archiveVehicleAction, recommendationStatusAction, setCoverAction } from "./actions";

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

/** Vehicle page — the main working screen (spec §3). */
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
  const tv = await getTranslations("vehicleForm");
  const tl = await getTranslations("labels");
  const ts = await getTranslations("statuses");
  const tr = await getTranslations("recommendationForm");
  const { vehicle, owner, mileage, readings, activeVisit } = data;
  const covers = await coverUrlFor([vehicle.coverPhotoId]);
  const coverUrl = vehicle.coverPhotoId ? covers.get(vehicle.coverPhotoId) : null;
  const canCosts = hasCapability(actor.user, "costs.view");
  const [media, booking, nextBooking] = await Promise.all([getSettings("media"), bookingConfig(), nextAppointmentForVehicle(id)]);
  const tb = await getTranslations("booking");
  const tsv = await getTranslations("bookingServices");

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
        </p>
        {mileage && (
          <p className="text-muted">
            {t("mileage")}: <span className="font-bold text-ink">{formatKm(mileage.valueKm)}</span> · {formatDate(mileage.readAt)}
          </p>
        )}
      </header>

      {activeVisit && (
        <Link href={`/wizyty/${activeVisit.id}` as Route} className="mb-5 flex min-h-touch items-center justify-between gap-3 rounded-card border border-red/70 bg-red/10 px-4 py-3">
          <span className="font-bold">{t("activeVisit", { number: activeVisit.number, status: staffStatusLabel(ts, activeVisit.status) })}</span>
          <ChevronRightIcon />
        </Link>
      )}
      {nextBooking && !activeVisit && (
        <Link href={`/terminarz/${nextBooking.id}` as Route} className="mb-5 flex min-h-touch items-center justify-between gap-3 rounded-card border border-line bg-bg2 px-4 py-3 hover:border-muted">
          <span>
            <span className="label block text-muted">{tb("nextBooking")}</span>
            <span className="font-bold">{`${formatDayLong(nextBooking.day)}, ${nextBooking.arrivalTime ? tb("atHour", { time: formatHour(nextBooking.arrivalTime) }) : tb("anyHourLong", { hours: arrivalLabel(booking, null) })}`}</span>
            <span className="block text-[15px] text-muted">{describeJob(nextBooking.services, nextBooking.what, (k) => tsv(k))}</span>
          </span>
          <ChevronRightIcon />
        </Link>
      )}
      <div className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {activeVisit?.status === "ready" ? (
          // Work finished: the next step is handing the car over; after that it can be checked in again.
          <Link href={`/wizyty/${activeVisit.id}?tab=kontrola#wydanie` as Route} className={`${buttonClass("primary")} col-span-2 sm:col-span-1`}>{t("handOver")}</Link>
        ) : activeVisit ? (
          <Link href={`/wizyty/${activeVisit.id}?tab=aktualnosci` as Route} className={`${buttonClass("primary")} col-span-2 sm:col-span-1`}>{t("addUpdate")}</Link>
        ) : (
          <Link href={`/pojazdy/${vehicle.id}/nowa-wizyta` as Route} className={`${buttonClass("primary")} col-span-2 sm:col-span-1`}>{t("newVisit")}</Link>
        )}
        {booking.enabled && vehicle.status !== "archived" && (
          <Link href={`/pojazdy/${vehicle.id}/rezerwacja` as Route} className={buttonClass("secondary")}>{tb("newTitle")}</Link>
        )}
        <Link href={`/pojazdy/${vehicle.id}/przypomnienie` as Route} className={buttonClass("secondary")}>{t("addReminder")}</Link>
        <Link href={`/pojazdy/${vehicle.id}/rekomendacja` as Route} className={buttonClass("secondary")}>{t("addRecommendation")}</Link>
      </div>

      <Tabs current={tab} items={TABS.map((k) => ({ key: k, label: t(`tabs.${TAB_KEYS[k]}`), href: `/pojazdy/${vehicle.id}?tab=${k}` }))} />

      {tab === "historia" && (
        <HistoryTab vehicleId={vehicle.id} canCosts={canCosts} labels={{ empty: t("historyEmpty"), external: t("external"), backfill: t("backfill"), addBackfill: t("addBackfill") }} />
      )}
      {tab === "przypomnienia" && <RemindersTab vehicleId={vehicle.id} />}
      {tab === "rekomendacje" && (
        <RecommendationsTab vehicleId={vehicle.id} canCosts={canCosts} labels={{ empty: t("recsEmpty"), decline: tr("decline"), declineReason: tr("declineReason"), scheduled: tr("scheduled"), reopen: tr("reopen") }} />
      )}
      {tab === "zdjecia" && (
        <div className="space-y-6">
          <Card>
            <Eyebrow className="mb-3">{t("addPhotos")}</Eyebrow>
            <MediaUploader vehicleId={vehicle.id} defaultStage={null} showStage={false} maxVideoMinutes={media.maxVideoMinutes} />
          </Card>
          <PhotosTab vehicleId={vehicle.id} coverId={vehicle.coverPhotoId} labels={{ empty: t("photosEmpty"), setCover: t("setCover") }} />
        </div>
      )}
      {tab === "dane" && (
        <div className="space-y-6">
          <Card>
            <dl className="grid gap-3 sm:grid-cols-2">
              {[
                [tv("vin"), vehicle.vin],
                [tv("version"), vehicle.version],
                [tv("origin"), tl(`origins.${vehicle.origin}`)],
                [tv("engine"), vehicle.engine],
                [tv("fuel"), vehicle.fuel],
                [tv("inspectionValidUntil"), vehicle.inspectionValidUntil ? vehicle.inspectionValidUntil.split("-").reverse().join(".") : null],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="label text-muted">{label}</dt>
                  <dd className={label === tv("vin") ? "font-mono break-all" : ""}>{value || "—"}</dd>
                </div>
              ))}
            </dl>
            {vehicle.notes && <p className="mt-4 whitespace-pre-line text-muted">{vehicle.notes}</p>}
            <Link href={`/pojazdy/${vehicle.id}/edycja` as Route} className={`${buttonClass("secondary", true)} mt-4`}>{t("editDetails")}</Link>
          </Card>
          <Card>
            <Eyebrow className="mb-3">{t("readingsTitle")}</Eyebrow>
            <ul className="space-y-1 text-[15px]">
              {readings.map((r) => (
                <li key={r.id} className="flex justify-between">
                  <span>{r.unit === "mi" ? `${r.value} mi (${formatKm(r.valueKm)})` : formatKm(r.valueKm)}</span>
                  <span className="text-muted">{formatDate(r.readAt)} · {tl(`mileageSource.${r.source}`)}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <ActionForm
              action={archiveVehicleAction}
              submitLabel={vehicle.status === "archived" ? t("restore") : t("archive")}
              variant={vehicle.status === "archived" ? "secondary" : "danger"}
            >
              <input type="hidden" name="id" value={vehicle.id} />
              <input type="hidden" name="archived" value={vehicle.status === "archived" ? "0" : "1"} />
              {vehicle.status !== "archived" && <Field id="archive-reason" name="reason" label={t("archiveReason")} />}
            </ActionForm>
          </Card>
        </div>
      )}
    </Page>
  );

  async function HistoryTab({ vehicleId, canCosts, labels }: { vehicleId: string; canCosts: boolean; labels: Record<string, string> }) {
    const list = await vehicleHistoryForStaff(actor, vehicleId);
    return (
      <div className="space-y-4">
        {list.length === 0 ? (
          <EmptyState>{labels.empty}</EmptyState>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {list.map((v) => (
              <li key={v.id}>
                <Link href={`/wizyty/${v.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                  <span className="min-w-0">
                    <span className="block font-bold">
                      {formatDate(v.checkedInAt)} · {v.number}
                    </span>
                    <span className="block truncate text-[15px] text-muted">
                      {[v.mileageInKm != null ? formatKm(v.mileageInKm) : null, v.itemNames.slice(0, 3).join(", ") || null].filter(Boolean).join(" · ")}
                    </span>
                    {(v.isBackfill || v.externalWorkshopName) && (
                      <span className="text-[13px] text-warning">{v.externalWorkshopName ? `${labels.external}: ${v.externalWorkshopName}` : labels.backfill}</span>
                    )}
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <StatusChip status={v.status} />
                    {canCosts && v.total ? <span className="text-[13px] text-muted">{formatMoney(v.total)}</span> : null}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Link href={`/pojazdy/${vehicleId}/nowa-wizyta?wpis=historyczny` as Route} className={buttonClass("ghost", true)}>{labels.addBackfill}</Link>
      </div>
    );
  }

  async function RemindersTab({ vehicleId }: { vehicleId: string }) {
    const list = await openRemindersForVehicle(vehicleId);
    if (list.length === 0) return <EmptyState>{t("remindersEmpty")}</EmptyState>;
    return (
      <ul className="divide-y divide-line border-y border-line">
        {list.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-3 py-3">
            <span>
              <span className="block font-semibold">{r.title}</span>
              <span className="text-[15px] text-muted">
                {[r.dueDate ? t("due", { date: r.dueDate.split("-").reverse().join(".") }) : null, r.dueKm != null ? t("dueKm", { km: formatKm(r.dueKm) }) : null]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="text-[13px] text-muted">{tl(`reminderStates.${r.state}`)}</span>
          </li>
        ))}
      </ul>
    );
  }

  async function RecommendationsTab({ vehicleId, canCosts, labels }: { vehicleId: string; canCosts: boolean; labels: Record<string, string> }) {
    const list = await recommendationsForVehicle(vehicleId);
    if (list.length === 0) return <EmptyState>{labels.empty}</EmptyState>;
    return (
      <ul className="space-y-3">
        {list.map((r) => (
          <Card as="li" key={r.id} className={r.severity === "urgent" && r.status === "open" ? "border-danger/60" : ""}>
            <p className="label mb-1 flex justify-between gap-2 text-muted">
              <span className={r.severity === "urgent" ? "text-danger" : r.severity === "soon" ? "text-warning" : ""}>{tl(`severity.${r.severity}`)}</span>
              <span>{tl(`recStatus.${r.status}`)}</span>
            </p>
            <p className="font-bold">{r.title}</p>
            {r.reason && <p className="text-muted">{r.reason}</p>}
            <p className="text-[15px] text-muted">
              {[r.dueDate ? t("due", { date: r.dueDate.split("-").reverse().join(".") }) : null, r.dueKm != null ? t("dueKm", { km: formatKm(r.dueKm) }) : null,
                canCosts && (r.costMinGrosze != null || r.costMaxGrosze != null) ? `${formatMoney(r.costMinGrosze ?? 0)} – ${formatMoney(r.costMaxGrosze ?? r.costMinGrosze ?? 0)}` : null]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {r.declinedReason && <p className="text-[15px] text-muted">{r.declinedReason}</p>}
            {(r.status === "open" || r.status === "scheduled") && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {r.status === "open" && (
                  <ActionForm action={recommendationStatusAction} submitLabel={labels.scheduled}>
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="status" value="scheduled" />
                  </ActionForm>
                )}
                <ActionForm action={recommendationStatusAction} submitLabel={labels.decline} variant="ghost">
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="status" value="declined" />
                  <Field id={`reason-${r.id}`} name="reason" label={labels.declineReason} />
                </ActionForm>
              </div>
            )}
            {r.status === "declined" && (
              <div className="mt-3">
                <ActionForm action={recommendationStatusAction} submitLabel={labels.reopen} variant="ghost">
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="status" value="open" />
                </ActionForm>
              </div>
            )}
          </Card>
        ))}
      </ul>
    );
  }

  async function PhotosTab({ vehicleId, coverId, labels }: { vehicleId: string; coverId: string | null; labels: Record<string, string> }) {
    const photos = await mediaForVehicle(vehicleId);
    if (photos.length === 0) return <EmptyState>{labels.empty}</EmptyState>;
    const ready = photos.filter((p) => p.status === "ready");
    return (
      <div className="space-y-4">
        <Gallery items={ready} />
        <ul className="space-y-2">
          {ready
            .filter((p) => p.type === "photo" && p.id !== coverId)
            .slice(0, 6)
            .map((p) => (
              <li key={p.id} className="flex items-center gap-3">
                {p.thumbUrl && <img src={p.thumbUrl} alt={p.caption ?? ""} className="h-12 w-16 rounded-media object-cover" />}
                <ActionForm action={setCoverAction} submitLabel={labels.setCover} block={false} className="flex-1">
                  <input type="hidden" name="vehicleId" value={vehicleId} />
                  <input type="hidden" name="assetId" value={p.id} />
                </ActionForm>
              </li>
            ))}
        </ul>
      </div>
    );
  }
}
