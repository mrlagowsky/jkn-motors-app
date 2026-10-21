"use client";

import { signOutAction } from "@/app/sign-out-action";
import { Button } from "./button";

/** Sign out and wipe this device's offline copies of personal pages. */
export function SignOutButton({ label }: { label: string }) {
  return (
    <form
      action={signOutAction}
      onSubmit={() => {
        navigator.serviceWorker?.controller?.postMessage("clear-pages");
      }}
    >
      <Button type="submit" variant="secondary" block>
        {label}
      </Button>
    </form>
  );
}
