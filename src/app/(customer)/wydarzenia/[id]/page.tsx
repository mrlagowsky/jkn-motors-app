import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { EventView } from "@/components/customer/event-view";
import { RsvpForm } from "@/components/customer/rsvp-form";
import { Page } from "@/components/ui/layout";
import { requireCustomer } from "@/server/auth/next";
import { isDomainError } from "@/server/errors";
import { eventForCustomer } from "@/server/events/service";
import { coverUrlFor } from "@/server/media/service";
import { rsvpAction } from "../../engagement-actions";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("events");
  return { title: t("eyebrow") };
}

/** Event invitation with RSVP for the signed-in customer (spec §7, §8). */
export default async function EventPage({ params }: PageProps<"/wydarzenia/[id]">) {
  const actor = await requireCustomer();
  const { id } = await params;
  let data;
  try {
    data = await eventForCustomer(id, actor.user.id);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") notFound();
    throw err;
  }
  const photo = data.event.photoAssetId ? (await coverUrlFor([data.event.photoAssetId])).get(data.event.photoAssetId) ?? null : null;
  return (
    <Page>
      <EventView
        data={data}
        photoUrl={photo}
        rsvp={
          <RsvpForm
            action={rsvpAction}
            hidden={{ eventId: data.event.id }}
            plusOnesAllowed={data.event.plusOnesAllowed}
            cars={data.cars}
            current={data.myRsvp ? { status: data.myRsvp.status, guests: data.myRsvp.guests, vehicleId: data.myRsvp.vehicleId } : null}
          />
        }
      />
    </Page>
  );
}
