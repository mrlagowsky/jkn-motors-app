/* eslint-disable @next/next/no-img-element -- signed private media URLs */
import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Gallery } from "@/components/media/gallery";
import { MediaUploader } from "@/components/media/uploader";
import { ActionForm } from "@/components/ui/action-form";
import { Card, EmptyState } from "@/components/ui/layout";
import { mediaForVehicle } from "@/server/media/service";
import { getSettings } from "@/server/settings/service";
import { setCoverAction } from "./actions";

/** Tab "Zdjęcia": add photos of the car, the gallery, and picking the cover photo. */
export async function PhotosTab({ vehicleId, coverId }: { vehicleId: string; coverId: string | null }) {
  const t = await getTranslations("vehiclePage");
  const [media, photos] = await Promise.all([getSettings("media"), mediaForVehicle(vehicleId)]);
  const ready = photos.filter((p) => p.status === "ready");
  return (
    <div className="space-y-6">
      <Card>
        <Eyebrow className="mb-3">{t("addPhotos")}</Eyebrow>
        <MediaUploader vehicleId={vehicleId} defaultStage={null} showStage={false} maxVideoMinutes={media.maxVideoMinutes} />
      </Card>
      {photos.length === 0 ? (
        <EmptyState>{t("photosEmpty")}</EmptyState>
      ) : (
        <div className="space-y-4">
          <Gallery items={ready} />
          <ul className="space-y-2">
            {ready
              .filter((p) => p.type === "photo" && p.id !== coverId)
              .slice(0, 6)
              .map((p) => (
                <li key={p.id} className="flex items-center gap-3">
                  {p.thumbUrl && <img src={p.thumbUrl} alt={p.caption ?? ""} className="h-12 w-16 rounded-media object-cover" />}
                  <ActionForm action={setCoverAction} submitLabel={t("setCover")} block={false} className="flex-1">
                    <input type="hidden" name="vehicleId" value={vehicleId} />
                    <input type="hidden" name="assetId" value={p.id} />
                  </ActionForm>
                </li>
              ))}
          </ul>
        </div>
      )}
    </div>
  );
}
