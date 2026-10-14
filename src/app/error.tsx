"use client";

import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** Server error in the brand tone (spec §13): calm, and the data is safe. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("common");
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main id="main" className="mx-auto flex min-h-[60dvh] max-w-md flex-col justify-center gap-6 px-4">
      <p className="text-lg">{t("serverError")}</p>
      <Button type="button" variant="secondary" onClick={reset}>
        {t("continue")}
      </Button>
    </main>
  );
}
