import { and, eq, inArray } from "drizzle-orm";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CampaignView } from "@/components/customer/campaign-view";
import { Page } from "@/components/ui/layout";
import { requireCustomer } from "@/server/auth/next";
import { db } from "@/server/db/client";
import { campaigns } from "@/server/db/schema";

export const metadata: Metadata = { title: "JKN Motors" };

/** A campaign opened from its message (spec §7). */
export default async function CampaignPage({ params }: PageProps<"/kampania/[id]">) {
  await requireCustomer();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [c] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, id), inArray(campaigns.status, ["sending", "sent", "scheduled", "paused"])))
    .limit(1);
  if (!c) notFound();
  return (
    <Page>
      <CampaignView campaign={c} signedIn />
    </Page>
  );
}
