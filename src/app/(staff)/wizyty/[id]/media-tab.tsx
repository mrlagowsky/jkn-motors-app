/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import { getTranslations } from "next-intl/server";
import { Gallery } from "@/components/media/gallery";
import { MediaUploader } from "@/components/media/uploader";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Select, Toggle } from "@/components/ui/field";
import { Card, EmptyState } from "@/components/ui/layout";
import { formatDateTime } from "@/lib/format";
import type { Actor } from "@/server/authz/actor";
import { hasCapability } from "@/server/authz/capabilities";
import { getSettings } from "@/server/settings/service";
import { deleteMediaAction, mediaFlagsAction } from "./actions";
import { nameOfFrom, STAGE_FOR_STATUS, type VisitData } from "./visit-data";

/** Tab "Media": upload, gallery, and per-file flags (visible, plates blurred, R8 marketing) and delete. */
export async function MediaTab({ actor, data }: { actor: Actor; data: VisitData }) {
  const t = await getTranslations("visit");
  const tl = await getTranslations("labels");
  const tc = await getTranslations("common");
  const tm = await getTranslations("media");
  const { visit, vehicle, media, names } = data;
  const mediaSettings = await getSettings("media");
  const nameOf = nameOfFrom(names);
  const locked = !!visit.lockedAt;
  const editable = !locked || hasCapability(actor.user, "records.edit_closed");
  const stageLabel = (s: string | null) =>
    !s ? null : s.startsWith("renovation:") ? tl(`renovationSteps.${s.slice(11)}` as "renovationSteps.inspection") : tl(`stages.${s}` as "stages.done");

  return (
    <div className="space-y-6">
      {!locked && (
        <Card>
          <MediaUploader vehicleId={vehicle.id} visitId={visit.id} defaultStage={STAGE_FOR_STATUS[visit.status] ?? "in_progress"} maxVideoMinutes={mediaSettings.maxVideoMinutes} />
        </Card>
      )}
      {media.length === 0 ? (
        <EmptyState>{t("mediaEmpty")}</EmptyState>
      ) : (
        <>
          <Gallery items={media.filter((m) => m.status === "ready")} />
          <ul className="space-y-3">
            {media.map((m) => (
              <Card as="li" key={m.id}>
                <div className="flex gap-3">
                  {m.thumbUrl ? <img src={m.thumbUrl} alt={m.caption ?? ""} className="h-20 w-24 shrink-0 rounded-media object-cover" /> : <div className="h-20 w-24 shrink-0 rounded-media bg-bg3" />}
                  <div className="min-w-0 text-[15px]">
                    <p className="font-semibold">{m.type === "video" ? tm("video") : tm("photo")} · {stageLabel(m.stage) ?? "—"}</p>
                    <p className="text-muted">{nameOf(m.uploadedBy)} · {formatDateTime(m.createdAt)}</p>
                    {m.status === "processing" || m.status === "uploading" ? <p className="text-info">{t("processing")}</p> : null}
                    {m.status === "failed" && <p className="text-danger">{t("failed")}</p>}
                    {m.mp4Url && !m.hlsUrl && m.type === "video" && m.status === "ready" && <p className="text-[13px] text-muted">{t("unprocessed")}</p>}
                  </div>
                </div>
                {/* A closed visit's media are its record: changes need records.edit_closed and a reason (spec §4). */}
                {editable && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-[15px] font-semibold">{tc("edit")}</summary>
                    <div className="mt-3 space-y-3">
                      <ActionForm action={mediaFlagsAction} submitLabel={tc("save")}>
                        <input type="hidden" name="assetId" value={m.id} />
                        <Field id={`caption-${m.id}`} name="caption" label={tm("caption")} defaultValue={m.caption ?? ""} />
                        <Select id={`stage-${m.id}`} name="stage" label={tm("stage")} defaultValue={m.stage ?? ""}>
                          <option value="">—</option>
                          {(["intake", "diagnosis", "in_progress", "replaced_parts", "done"] as const).map((s) => (
                            <option key={s} value={s}>{tl(`stages.${s}`)}</option>
                          ))}
                        </Select>
                        <Toggle id={`vis-${m.id}`} name="visibleToCustomer" label={t("visible")} defaultChecked={m.visibleToCustomer} />
                        <Toggle id={`blur-${m.id}`} name="platesBlurred" label={t("platesBlurred")} defaultChecked={m.platesBlurred} />
                        <Toggle id={`mkt-${m.id}`} name="marketingOk" label={t("marketing")} defaultChecked={m.marketingOk} />
                        {locked && <Field id={`media-reason-${m.id}`} name="editReason" label={t("editReason")} />}
                      </ActionForm>
                      <ActionForm action={deleteMediaAction} submitLabel={t("deleteMedia")} variant="danger" confirm={t("deleteConfirm")}>
                        <input type="hidden" name="assetId" value={m.id} />
                        <input type="hidden" name="visitId" value={visit.id} />
                        {locked && <Field id={`media-delete-reason-${m.id}`} name="editReason" label={t("editReason")} />}
                      </ActionForm>
                    </div>
                  </details>
                )}
              </Card>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
