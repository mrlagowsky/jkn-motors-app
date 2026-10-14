"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Eyebrow } from "@/components/brand/speed-lines";
import { Button } from "@/components/ui/button";

type BeforeInstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

/**
 * "Add to home screen" guide (spec §13): custom instructions on iPhone (Share →
 * "Do ekranu początkowego"), the native prompt on Android when available.
 */
export function InstallGuide() {
  const t = useTranslations("install");
  const [platform, setPlatform] = useState<"ios" | "android" | "other">("other");
  const [installed, setInstalled] = useState(false);
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const ua = navigator.userAgent;
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const id = window.setTimeout(() => {
      setInstalled(standalone);
      setPlatform(/iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "other");
    }, 0);
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("beforeinstallprompt", onPrompt);
    };
  }, []);

  if (installed) {
    return <p className="text-muted">{t("installed")}</p>;
  }

  return (
    <section aria-labelledby="install-title" className="space-y-3">
      <Eyebrow>
        <span id="install-title">{t("title")}</span>
      </Eyebrow>
      <p className="text-muted">{t("lead")}</p>
      {platform !== "android" && <p>{t("ios")}</p>}
      {platform !== "ios" && <p>{t("android")}</p>}
      {prompt && (
        <Button
          type="button"
          variant="secondary"
          onClick={async () => {
            await prompt.prompt();
            setPrompt(null);
          }}
        >
          {t("button")}
        </Button>
      )}
    </section>
  );
}
