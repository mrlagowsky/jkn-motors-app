import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Page, ScreenHeader } from "@/components/ui/layout";
import { vehicleLabel } from "@/lib/vehicle";
import { dynamicRoute, requireCapability } from "@/server/auth/next";
import { assertRecentMfa, type Actor } from "@/server/authz/actor";
import { hasCapability } from "@/server/authz/capabilities";
import { isDomainError } from "@/server/errors";
import { getSettings } from "@/server/settings/service";
import { getVehicleForStaff, makeModelSuggestions } from "@/server/vehicles/service";
import { NewCustomerFlow, type AttachCar } from "./new-customer-flow";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("newCustomer");
  return { title: t("title") };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "Nowy klient z tym autem" (/nowy-klient?auto={id}, admin): a car without an
 * owner becomes the new customer's first car. Attaching asks for 2FA again, so
 * it is confirmed before the form is filled in, not after.
 */
async function carToAttach(actor: Actor, auto: string | string[] | undefined): Promise<AttachCar | null> {
  if (actor.user.role !== "admin" || typeof auto !== "string" || !UUID.test(auto)) return null;
  let data;
  try {
    data = await getVehicleForStaff(actor, auto);
  } catch (err) {
    if (isDomainError(err) && err.code === "not_found") return null;
    throw err;
  }
  if (data.owner) return null;
  const { stepUpMinutes } = await getSettings("auth");
  try {
    assertRecentMfa(actor, stepUpMinutes);
  } catch {
    redirect(dynamicRoute(`/zespol/potwierdz?next=${encodeURIComponent(`/nowy-klient?auto=${auto}`)}`));
  }
  return { id: data.vehicle.id, label: [vehicleLabel(data.vehicle), data.vehicle.plate].filter(Boolean).join(" · ") };
}

/** "New customer" at the counter, on the employee's phone (spec §3). */
export default async function NewCustomerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requireCapability("customers.create");
  const t = await getTranslations("newCustomer");
  const { auto } = await searchParams;
  const [suggestions, legal, business, attachCar] = await Promise.all([makeModelSuggestions(), getSettings("legal"), getSettings("business"), carToAttach(actor, auto)]);
  return (
    <Page>
      <ScreenHeader title={t("title")} />
      <NewCustomerFlow
        canVip={hasCapability(actor.user, "customers.vip")}
        isAdmin={actor.user.role === "admin"}
        attachCar={attachCar}
        suggestions={suggestions}
        privacyNotice={legal.privacyNoticePl}
        contactEmail={business.email}
      />
    </Page>
  );
}
