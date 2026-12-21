"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * The unread badge lives in the customer layout, which is not rendered again
 * on client navigation: after this page marked the inbox read, refresh once
 * so the badge goes away (owner 15.12.2026: "1 nieprzeczytana", but nothing new).
 */
export function InboxSeen() {
  const router = useRouter();
  useEffect(() => {
    router.refresh();
  }, [router]);
  return null;
}
