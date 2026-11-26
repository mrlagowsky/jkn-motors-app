/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import type { Metadata, Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Gallery } from "@/components/media/gallery";
import { ActionForm } from "@/components/ui/action-form";
import { buttonClass } from "@/components/ui/button-styles";
import { CountUp } from "@/components/ui/count-up";
import { Field, Select } from "@/components/ui/field";
import { ChevronRightIcon } from "@/components/ui/icons";
import { Card, EmptyState, Page } from "@/components/ui/layout";
import { formatDate, formatKm, formatMoney } from "@/lib/format";
import { requireCustomer } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { customerVehiclePage } from "@/server/visits/queries";
import { notNowAction } from "../../engagement-actions";
import { setNicknameAction, updateMileageAction } from "../actions";
import { VinReveal } from "./vin-reveal";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("customer.garage");
  return { title: t("title") };
}

/** Car page (spec §8): hero, data, mileage, Teraz, Najbliższe terminy, Rekomendacje, Historia, Zdjęcia. */
export default async function CarPage({ params, searchParams }: PageProps<"/garaz/[vehicleId]">) {
  const actor = await requireCustomer();
  const { vehicleId } = await params;
  const { q, przebieg } = await searchParams;
  // From a mileage question (?przebieg=1#przebieg): the mileage card stands out and its field takes the focus.
  const askedMileage = przebieg === "1";
  let data;
  try {
    data = await customerVehiclePage(actor, vehicleId);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const t = await getTranslations("car");
  const ts = await getTranslations("statuses");
  const tl = await getTranslations("labels");
  const tv = await getTranslations("vehicleForm");
  const tn = await getTranslations("nav.customer");
  const ta = await getTranslations("customer.appointments");
  const tm = await getTranslations("mileageRequest");
  const { vehicle, coverUrl, mileage, activeVisit, reminders, recommendations, history, photos, isCompany } = data;
  const query = typeof q === "string" ? q.trim().toLowerCase() : "";
  const shownHistory = query ? history.filter((h) => [h.summary, h.number, h.previousNumber].some((s) => s?.toLowerCase().includes(query))) : history;

  return (
    <Page>
      <div className="jkn-rise -mx-4 mb-6 overflow-hidden sm:mx-0 sm:rounded-card">
        {coverUrl ? (
          <img src={coverUrl} alt={`${vehicle.make} ${vehicle.model}`} className="aspect-video w-full object-cover" />
        ) : (
          <div aria-hidden="true" className="aspect-[16/6] w-full bg-gradient-to-br from-bg3 to-bg" />
        )}
      </div>
      <header className="mb-8 space-y-2">
        <p className="eyebrow">{[vehicle.modelYear, vehicle.colour, vehicle.plate].filter(Boolean).join(" · ")}</p>
        <h1 className="display text-[clamp(2rem,9vw,3rem)]">{vehicle.nickname || `${vehicle.make} ${vehicle.model}`}</h1>
        {vehicle.nickname && <p className="text-muted">{vehicle.make} {vehicle.model}</p>}
        {vehicle.vin && (
          <p className="flex items-center gap-2 text-muted">
            <span className="label">{t("vin")}</span> <VinReveal vin={vehicle.vin} />
          </p>
        )}
      </header>

      <div className="space-y-6">
        <Card>
          <Eyebrow className="mb-3">{t("now")}</Eyebrow>
          {activeVisit ? (
            <Link href={`/garaz/${vehicle.id}/wizyty/${activeVisit.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 rounded-media border border-red/60 bg-red/10 px-4 py-3">
              <span>
                <span className="block text-lg font-bold">{ts(activeVisit.status)}</span>
                {activeVisit.eta && <span className="text-[15px]">{t("pickup", { date: activeVisit.eta.split("-").reverse().join(".") })}</span>}
              </span>
              <span className="flex items-center gap-1 font-semibold">{t("openVisit")} <ChevronRightIcon /></span>
            </Link>
          ) : (
            <p className="text-muted">{t("nowEmpty")}</p>
          )}
        </Card>

        <Card id="przebieg" className={askedMileage ? "border-red/60" : ""}>
          <Eyebrow className="mb-3">{t("mileage")}</Eyebrow>
          {askedMileage && <p className="mb-3 text-[15px]">{tm("lead")}</p>}
          <p className="display mb-1 text-3xl">
            {mileage ? (
              // A US car's odometer reads miles: show what the customer sees on the dash.
              mileage.unit === "mi" ? (
                <>
                  <CountUp value={mileage.value} /> {tl("mi")}
                  <span className="mt-1 block text-[15px] font-normal normal-case tracking-normal text-muted">{formatKm(mileage.valueKm)}</span>
                </>
              ) : (
                <>
                  <CountUp value={mileage.valueKm} /> {tl("km")}
                </>
              )
            ) : (
              "—"
            )}
          </p>
          <p className="mb-4 text-[15px] text-muted">{mileage ? tm("lastDate", { date: formatDate(mileage.readAt) }) : tm("lastNone")}</p>
          <ActionForm action={updateMileageAction} submitLabel={t("updateMileage")}>
            <input type="hidden" name="vehicleId" value={vehicle.id} />
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <Field id="mileage" name="mileage" inputMode="numeric" autoComplete="off" label={t("mileage")} autoFocus={askedMileage} />
              <Select id="unit" name="unit" label={t("unit")} defaultValue={vehicle.origin === "usa" ? "mi" : "km"}>
                <option value="km">{tl("km")}</option>
                <option value="mi">{tl("mi")}</option>
              </Select>
            </div>
          </ActionForm>
        </Card>

        <Card>
          <Eyebrow className="mb-3">{t("upcoming")}</Eyebrow>
          {reminders.length === 0 ? (
            <p className="text-muted">{ta("empty")}</p>
          ) : (
            <ul className="divide-y divide-line">
              {reminders.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                  <span>
                    <span className="block font-semibold">{r.title}</span>
                    <span className={`block text-[15px] ${r.state === "overdue" ? "text-danger" : r.state === "due" || r.state === "due_soon" ? "text-warning" : "text-muted"}`}>
                      {[r.dueDate ? t("due", { date: r.dueDate.split("-").reverse().join(".") }) : null, r.dueKm != null ? t("dueKm", { km: formatKm(r.dueKm) }) : null].filter(Boolean).join(" · ")}
                    </span>
                    {r.whyItMatters && <span className="block text-[15px] text-muted">{r.whyItMatters}</span>}
                  </span>
                  <Link href={`/umow?przypomnienie=${r.id}` as Route} className={buttonClass("secondary")}>{t("book")}</Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {recommendations.length > 0 && (
          <Card>
            <Eyebrow className="mb-3">{t("recommendations")}</Eyebrow>
            <ul className="space-y-4">
              {recommendations.map((r) => (
                <li key={r.id}>
                  <p className={`label ${r.severity === "urgent" ? "text-danger" : r.severity === "soon" ? "text-warning" : "text-muted"}`}>{tl(`severity.${r.severity}`)}</p>
                  <p className="font-bold">{r.title}</p>
                  {r.reason && <p className="text-muted">{r.reason}</p>}
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <Link href={`/umow?rekomendacja=${r.id}` as Route} className={buttonClass("primary")}>{tn("book")}</Link>
                    <Link href={`/wiadomosci?pytanie=${encodeURIComponent(r.title)}&auto=${vehicle.id}` as Route} className={buttonClass("secondary")}>{t("ask")}</Link>
                  </div>
                  <ActionForm action={notNowAction} submitLabel={t("notNow")} variant="ghost" className="mt-2">
                    <input type="hidden" name="recommendationId" value={r.id} />
                    <input type="hidden" name="vehicleId" value={vehicle.id} />
                  </ActionForm>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <section aria-labelledby="history-title">
          <Eyebrow className="mb-3"><span id="history-title">{t("history")}</span></Eyebrow>
          {history.length > 3 && (
            <form className="mb-3" role="search">
              <Field id="q" name="q" type="search" label={t("historySearch")} defaultValue={query} />
            </form>
          )}
          {shownHistory.length === 0 ? (
            <EmptyState>{t("historyEmpty")}</EmptyState>
          ) : (
            <ol className="divide-y divide-line border-y border-line">
              {shownHistory.map((h) => (
                <li key={h.id}>
                  <Link href={`/garaz/${vehicle.id}/wizyty/${h.id}` as Route} className="flex min-h-touch items-center justify-between gap-3 py-3 hover:text-red2">
                    <span className="min-w-0">
                      <span className="block font-bold">{formatDate(h.deliveredAt ?? h.checkedInAt)}{h.mileageInKm != null ? ` · ${formatKm(h.mileageInKm)}` : ""}</span>
                      <span className="block truncate text-[15px] text-muted">{h.summary || "—"}</span>
                      {(h.isBackfill || h.externalWorkshopName) && (
                        <span className="text-[13px] text-warning">{h.externalWorkshopName ? t("external") : t("backfill")}</span>
                      )}
                    </span>
                    <span className="shrink-0 text-right text-[15px]">
                      {/* F4: money is null when nothing on the visit is priced — no amount at all. */}
                      {h.money ? formatMoney(h.money.gross) : null}
                      {isCompany && h.money?.net != null ? <span className="block text-[12px] text-muted">{formatMoney(h.money.net)} {tl("net")}</span> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section aria-labelledby="photos-title">
          <Eyebrow className="mb-3"><span id="photos-title">{t("photos")}</span></Eyebrow>
          {photos.length === 0 ? <EmptyState>{t("photosEmpty")}</EmptyState> : <Gallery items={photos} />}
        </section>

        <Card>
          <ActionForm action={setNicknameAction} submitLabel={t("saveNickname")}>
            <input type="hidden" name="vehicleId" value={vehicle.id} />
            <Field id="nickname" name="nickname" label={t("nickname")} defaultValue={vehicle.nickname ?? ""} maxLength={40} />
          </ActionForm>
          {vehicle.inspectionValidUntil && (
            <p className="mt-4 text-[15px] text-muted">
              {tv("inspectionValidUntil")}: {vehicle.inspectionValidUntil.split("-").reverse().join(".")}
            </p>
          )}
        </Card>
      </div>
    </Page>
  );
}
