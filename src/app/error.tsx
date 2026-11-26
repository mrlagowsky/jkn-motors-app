"use client";

import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { classifyActionError } from "@/lib/action-errors";

/** One automatic reload per tab and minute for a stale build: never a loop. */
const RELOAD_KEY = "jkn:stale-reload";

/**
 * Server error in the brand tone (spec §13): calm, and the data is safe.
 * A page from before an update (its server action no longer exists) reloads
 * itself once; "Odśwież" always loads the current version, "Spróbuj jeszcze
 * raz" re-renders the same page.
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("common");
  const tu = useTranslations("appUpdate");
  const kind = classifyActionError(error);
  useEffect(() => {
    console.error(error);
    if (kind === "stale" && reloadOnce()) window.location.reload();
  }, [error, kind]);
  const text = kind === "stale" ? tu("stale") : kind === "maintenance" ? tu("maintenancePage") : kind === "network" ? tu("networkPage") : t("serverError");
  return (
    <main id="main" className="mx-auto flex min-h-[60dvh] max-w-md flex-col justify-center gap-6 px-4">
      <p role="alert" className="text-lg">{text}</p>
      <div className="grid gap-3">
        <Button type="button" onClick={() => window.location.reload()}>
          {tu("reload")}
        </Button>
        {kind !== "stale" && (
          <Button type="button" variant="secondary" onClick={reset}>
            {tu("tryAgain")}
          </Button>
        )}
      </div>
    </main>
  );
}

function reloadOnce(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}
