import { redirect } from "next/navigation";
import { getActor, homeFor } from "@/server/auth/next";

/** One app, two experiences: after sign-in, routing follows the role and view (spec §13, F13). */
export default async function Home() {
  const actor = await getActor();
  redirect(actor ? homeFor(actor.user) : "/logowanie");
}
