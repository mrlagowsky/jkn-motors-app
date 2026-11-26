import { getTranslations } from "next-intl/server";
import { Eyebrow } from "@/components/brand/speed-lines";
import { MileageCarForm } from "@/components/customer/mileage-car-form";
import { ActionForm } from "@/components/ui/action-form";
import { Notice } from "@/components/ui/layout";
import type { shortLinks } from "@/server/db/schema";
import { mileageLinkCars, mileageQuestionsOff } from "@/server/vehicles/mileage-link";
import { mileageByTokenAction, stopMileageByTokenAction } from "./actions";

/**
 * /s/[token] for a mileage question (F8), signed out: each car still owned
 * by the link's customer with its last reading and a form, then "Nie pytaj
 * mnie więcej". No plate, VIN or anything else of the account.
 */
export async function MileageLinkView({ link, token }: { link: typeof shortLinks.$inferSelect; token: string }) {
  const t = await getTranslations("mileageRequest");
  const [cars, off] = await Promise.all([mileageLinkCars(link), mileageQuestionsOff(link.customerId)]);
  if (cars.length === 0) return <Notice tone="info">{t("linkNoCars")}</Notice>;
  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <Eyebrow>{t("eyebrow")}</Eyebrow>
        <h1 className="display text-[clamp(2rem,9vw,3rem)]">{t("title")}</h1>
        <p className="text-muted">{t("lead")}</p>
      </header>
      <div className="space-y-4">
        {cars.map((car) => (
          <MileageCarForm key={car.id} action={mileageByTokenAction} hidden={{ token }} car={car} />
        ))}
      </div>
      <section className="space-y-3 border-t border-line pt-6">
        {off ? (
          <p className="text-[15px] text-muted">{t("stoppedAlready")}</p>
        ) : (
          <>
            <ActionForm action={stopMileageByTokenAction} submitLabel={t("stop")} variant="ghost" confirm={t("stopConfirm")}>
              <input type="hidden" name="token" value={token} />
            </ActionForm>
            <p className="text-center text-[13px] text-muted">{t("stopHint")}</p>
          </>
        )}
      </section>
    </div>
  );
}
