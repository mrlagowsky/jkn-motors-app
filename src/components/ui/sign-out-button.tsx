"use client";

import { useEffect, useState } from "react";
import { signOutAction } from "@/app/sign-out-action";
import { Button } from "./button";

/** This device's push subscription, if notifications were turned on here. */
async function pushSubscription() {
  const reg = await navigator.serviceWorker?.getRegistration();
  return (await reg?.pushManager?.getSubscription()) ?? null;
}

/**
 * Sign out and wipe this device's offline copies of personal pages. The push
 * subscription goes too: the server unbinds it from the account (its endpoint
 * is sent with the form) and the browser drops it, so the next person on a
 * shared phone starts without the previous account's notifications.
 */
export function SignOutButton({ label }: { label: string }) {
  const [endpoint, setEndpoint] = useState("");

  useEffect(() => {
    let cancelled = false;
    pushSubscription()
      .then((sub) => {
        if (!cancelled && sub) setEndpoint(sub.endpoint);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <form
      action={signOutAction}
      onSubmit={() => {
        navigator.serviceWorker?.controller?.postMessage("clear-pages");
        void pushSubscription()
          .then((sub) => sub?.unsubscribe())
          .catch(() => {});
      }}
    >
      <input type="hidden" name="pushEndpoint" value={endpoint} />
      <Button type="submit" variant="secondary" block>
        {label}
      </Button>
    </form>
  );
}
