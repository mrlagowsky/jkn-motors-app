"use client";

import { Button } from "@/components/ui/button";

/** Opens the browser's print dialog (on a phone: share → print / save as PDF). */
export function PrintButton({ label }: { label: string }) {
  return (
    <Button type="button" block onClick={() => window.print()}>
      {label}
    </Button>
  );
}
