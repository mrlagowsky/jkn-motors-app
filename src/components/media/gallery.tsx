"use client";

/* eslint-disable @next/next/no-img-element -- signed private URLs; next/image can't optimise them */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export type GalleryItem = {
  id: string;
  type: "photo" | "video";
  thumbUrl: string | null;
  displayUrl: string | null;
  mp4Url: string | null;
  hlsUrl: string | null;
  mimeType?: string | null;
  caption: string | null;
  status?: string;
};

/**
 * Photo/video grid with a full-screen viewer: swipe between items (scroll
 * snap), pinch-zoom (native), keyboard arrows; video never autoplays with
 * sound and plays inline (spec §8, §10.3). Captions double as alt text.
 */
export function Gallery({ items, renderOverlay }: { items: GalleryItem[]; renderOverlay?: (item: GalleryItem) => ReactNode }) {
  const t = useTranslations("media");
  const [open, setOpen] = useState<number | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const viewable = items.filter((i) => i.thumbUrl || i.displayUrl || i.mp4Url);

  const close = useCallback(() => setOpen(null), []);
  const go = useCallback(
    (delta: number) => {
      const strip = stripRef.current;
      if (!strip || open == null) return;
      const next = Math.min(viewable.length - 1, Math.max(0, open + delta));
      strip.scrollTo({ left: next * strip.clientWidth, behavior: "smooth" });
      setOpen(next);
    },
    [open, viewable.length],
  );

  useEffect(() => {
    if (open == null) return;
    const strip = stripRef.current;
    if (strip) strip.scrollTo({ left: open * strip.clientWidth });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
    // Only on open/close; `go` changes with `open`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open == null]);

  if (viewable.length === 0) return null;
  return (
    <>
      <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
        {viewable.map((m, i) => (
          <li key={m.id} className="relative">
            <button
              type="button"
              onClick={() => setOpen(i)}
              aria-label={t("open", { caption: m.caption ?? (m.type === "video" ? t("video") : t("photo")) })}
              className="block aspect-square w-full overflow-hidden rounded-media bg-bg3"
            >
              {m.thumbUrl ? (
                <img src={m.thumbUrl} alt={m.caption ?? ""} loading="lazy" className="h-full w-full object-cover" />
              ) : (
                <span className="flex h-full items-center justify-center text-[13px] text-muted">{t("video")}</span>
              )}
              {m.type === "video" && (
                <span aria-hidden="true" className="absolute right-1.5 bottom-1.5 rounded bg-brand-black/80 px-1.5 text-[11px] font-bold text-ink">
                  ▶
                </span>
              )}
            </button>
            {renderOverlay?.(m)}
          </li>
        ))}
      </ul>

      {open != null && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[90] flex flex-col bg-brand-black">
          <div className="flex items-center justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
            <span className="text-[15px] text-muted">
              {open + 1} / {viewable.length}
            </span>
            <button type="button" onClick={close} className="min-h-touch rounded-full px-4 font-bold">
              {t("close")}
            </button>
          </div>
          <div
            ref={stripRef}
            className="flex flex-1 snap-x snap-mandatory overflow-x-auto overscroll-contain"
            onScroll={(e) => {
              const el = e.currentTarget;
              const idx = Math.round(el.scrollLeft / el.clientWidth);
              if (idx !== open) setOpen(idx);
            }}
          >
            {viewable.map((m, i) => (
              <figure key={m.id} className="flex w-full shrink-0 snap-center flex-col items-center justify-center px-2">
                {m.type === "photo" ? (
                  <img
                    src={m.displayUrl ?? m.thumbUrl ?? ""}
                    alt={m.caption ?? ""}
                    className="max-h-[78dvh] max-w-full object-contain [touch-action:pinch-zoom_pan-x_pan-y]"
                  />
                ) : Math.abs(i - open) <= 1 ? (
                  <video
                    controls
                    playsInline
                    preload="metadata"
                    poster={m.thumbUrl ?? undefined}
                    className="max-h-[78dvh] max-w-full bg-brand-black"
                  >
                    {m.hlsUrl && <source src={m.hlsUrl} type="application/vnd.apple.mpegurl" />}
                    {m.mp4Url && <source src={m.mp4Url} type={m.mimeType?.startsWith("video/") ? m.mimeType : "video/mp4"} />}
                  </video>
                ) : null}
                {m.caption && <figcaption className="mt-3 max-w-prose text-center text-[15px] text-muted">{m.caption}</figcaption>}
              </figure>
            ))}
          </div>
          <div className="flex justify-between px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <button type="button" onClick={() => go(-1)} disabled={open === 0} className="min-h-touch px-4 font-bold disabled:opacity-30">
              ← {t("previous")}
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              disabled={open === viewable.length - 1}
              className="min-h-touch px-4 font-bold disabled:opacity-30"
            >
              {t("next")} →
            </button>
          </div>
        </div>
      )}
    </>
  );
}
