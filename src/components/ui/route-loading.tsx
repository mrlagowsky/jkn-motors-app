import { getTranslations } from "next-intl/server";
import { SpeedLines } from "@/components/brand/speed-lines";

/**
 * The screen shown at once after a tap while a dynamic staff page renders
 * (the route folders' loading.tsx): the page frame, moving speed lines and
 * "Ładowanie…", so a slow connection never looks like an ignored tap.
 * Only in the most used route folders: each loading.tsx makes visible links
 * to that route prefetch the layout (one light request per link).
 */
export async function RouteLoading() {
  const t = await getTranslations("common");
  return (
    <main id="main" aria-busy="true" className="mx-auto w-full max-w-3xl px-4 pt-8 pb-36 sm:px-6 sm:pt-10">
      <div role="status" className="mb-8 space-y-3">
        <p className="eyebrow flex items-center gap-3">
          <SpeedLines animated />
          <span>{t("loading")}</span>
        </p>
        <div aria-hidden="true" className="h-10 w-2/3 animate-pulse rounded-[10px] bg-bg2" />
      </div>
      <div aria-hidden="true" className="space-y-4">
        <div className="h-28 animate-pulse rounded-card border border-line bg-bg2" />
        <div className="h-20 animate-pulse rounded-card border border-line bg-bg2" />
        <div className="h-20 animate-pulse rounded-card border border-line bg-bg2" />
      </div>
    </main>
  );
}
