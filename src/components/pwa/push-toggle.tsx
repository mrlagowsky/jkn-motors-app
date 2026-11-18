"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { savePushSubscriptionAction } from "@/app/push-actions";

function urlBase64ToUint8Array(base64: string) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

type SubscriptionJson = { endpoint: string; keys: { p256dh: string; auth: string } };

/**
 * "Włącz powiadomienia" (spec §3, §6). Web push only when the server has
 * VAPID keys; on iPhone only after the app is added to the home screen —
 * SMS and e-mail remain the fallback. An existing subscription is saved
 * again on every visit, so it belongs to whoever is signed in on this device
 * now (and survives a restore of the database).
 */
export function PushToggle({ vapidPublicKey }: { vapidPublicKey: string | null }) {
  const t = useTranslations("push");
  const [state, setState] = useState<"unknown" | "unsupported" | "denied" | "enabled" | "available">("unknown");
  const [ios, setIos] = useState(false);

  useEffect(() => {
    const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && !!vapidPublicKey;
    const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
    let cancelled = false;
    (async () => {
      let next: typeof state = "available";
      if (!supported) next = "unsupported";
      else if (Notification.permission === "denied") next = "denied";
      else {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          // Offline: keep showing it as on; the next visit saves it.
          const saved = await savePushSubscriptionAction(sub.toJSON() as SubscriptionJson).catch(() => ({ ok: true }));
          next = saved.ok ? "enabled" : "unsupported";
        }
      }
      if (!cancelled) {
        setIos(isIos);
        setState(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [vapidPublicKey]);

  async function enable() {
    if (!vapidPublicKey) return;
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      setState("denied");
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) });
    if ((await savePushSubscriptionAction(sub.toJSON() as SubscriptionJson)).ok) {
      setState("enabled");
    } else {
      // A push service we don't send to: SMS and e-mail stay the way to reach this customer.
      await sub.unsubscribe();
      setState("unsupported");
    }
  }

  if (state === "unknown") return null;
  return (
    <div className="space-y-2">
      {state === "available" && (
        <Button type="button" variant="secondary" block onClick={() => void enable()}>
          {t("enable")}
        </Button>
      )}
      {state === "enabled" && <p className="text-success">{t("enabled")}</p>}
      {state === "denied" && <p className="text-muted">{t("denied")}</p>}
      {state === "unsupported" && <p className="text-[15px] text-muted">{t("unsupported")}</p>}
      {ios && state !== "enabled" && <p className="text-[15px] text-muted">{t("iosHint")}</p>}
    </div>
  );
}
