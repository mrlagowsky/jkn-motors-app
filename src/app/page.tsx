import { redirect } from "next/navigation";
import { getActor, homeFor } from "@/server/auth/next";

/** One app, two experiences: after sign-in, routing follows the role (spec §13). */
export default async function Home() {
  const actor = await getActor();
  redirect(actor ? homeFor(actor.user.role) : "/logowanie");
}
