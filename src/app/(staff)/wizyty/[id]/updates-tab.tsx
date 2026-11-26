import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Gallery } from "@/components/media/gallery";
import { Card, EmptyState } from "@/components/ui/layout";
import { formatDate, formatTime } from "@/lib/format";
import { getSettings } from "@/server/settings/service";
import { UpdateComposer } from "./update-composer";
import { STAGE_FOR_STATUS, type VisitData } from "./visit-data";

/**
 * Tab "Aktualności": post a progress update (photos, notify) and the feed.
 * `simple` (workshop view, "Zdjęcia i postęp"): the stage follows the status,
 * notify is none or push + e-mail, and every photo of the zlecenie is shown read-only.
 */
export async function UpdatesTab({ data, simple = false }: { data: VisitData; simple?: boolean }) {
  const t = await getTranslations("visit");
  const tl = await getTranslations("labels");
  const tw = await getTranslations("workshopView.visit");
  const { visit, vehicle, updates, media } = data;
  const mediaSettings = await getSettings("media");
  const locked = !!visit.lockedAt;
  const stageLabel = (s: string | null) =>
    !s ? null : s.startsWith("renovation:") ? tl(`renovationSteps.${s.slice(11)}` as "renovationSteps.inspection") : tl(`stages.${s}` as "stages.done");
  const ready = media.filter((m) => m.status === "ready");

  return (
    <div className="space-y-6">
      {!locked && (
        <Card>
          {simple && <p className="mb-4 text-[15px] text-muted">{tw("composerLead")}</p>}
          <UpdateComposer
            visitId={visit.id}
            vehicleId={vehicle.id}
            maxVideoMinutes={mediaSettings.maxVideoMinutes}
            {...(simple ? { simpleStage: STAGE_FOR_STATUS[visit.status] ?? "in_progress" } : {})}
          />
        </Card>
      )}
      {updates.length === 0 ? (
        <EmptyState>{t("updatesEmpty")}</EmptyState>
      ) : (
        <ol className="space-y-4">
          {updates.map((u) => (
            <Card as="li" key={u.id}>
              <p className="label mb-2 text-muted">
                {t("updateMeta", { name: u.author.firstName, time: `${formatDate(u.publishedAt)} ${formatTime(u.publishedAt)}` })}
                {u.media.length ? ` · ${t("mediaCount", { count: u.media.length })}` : ""}
                {stageLabel(u.stage) ? ` · ${stageLabel(u.stage)}` : ""}
                {!u.visibleToCustomer ? ` · ${t("internal")}` : ""}
                {u.notify !== "none" ? ` · ${u.notifiedAt ? tl(`notify.${u.notify}`) : t("updateNotNotified")}` : ""}
              </p>
              {u.text && <p className="mb-3 whitespace-pre-line">{u.text}</p>}
              <Gallery items={u.media} />
            </Card>
          ))}
        </ol>
      )}
      {simple && ready.length > 0 && (
        <section>
          <Eyebrow className="mb-3">{tw("galleryTitle")}</Eyebrow>
          <Gallery items={ready} />
        </section>
      )}
    </div>
  );
}
