import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import type { NextRequest } from "next/server";
import { getActor } from "@/server/auth/next";
import { env } from "@/server/env";
import { isDomainError } from "@/server/errors";
import { openBackupDownload } from "@/server/system/status";

export const dynamic = "force-dynamic";

/**
 * Kopie zapasowe → "Pobierz": one backup file, streamed (backups run to
 * gigabytes). ?plik=<jkn-backup-….tar.gz>&kopia=glowna|dodatkowa. Admin and
 * 2FA again (a copy of every customer's data); the name must be exactly a
 * backup in that folder (src/server/system/status.ts openBackupDownload). Audited.
 */
export async function GET(req: NextRequest) {
  const actor = await getActor();
  if (!actor || actor.user.role !== "admin") return new Response("Not found", { status: 404 });
  const sp = req.nextUrl.searchParams;
  const copy = sp.get("kopia") === "dodatkowa" ? "mirror" : "main";
  let found: Awaited<ReturnType<typeof openBackupDownload>>;
  try {
    found = await openBackupDownload(actor, { file: sp.get("plik") ?? "", copy });
  } catch (err) {
    // Back to the list after the code; the download is one tap from there.
    if (isDomainError(err) && err.code === "step_up_required") {
      return Response.redirect(new URL(`/zespol/potwierdz?next=${encodeURIComponent("/admin/system/kopie")}`, env().APP_URL), 303);
    }
    if (isDomainError(err)) return new Response("Not found", { status: 404 });
    throw err;
  }
  const stream = createReadStream(found.path);
  // Stops reading when the browser cancels the download.
  req.signal.addEventListener("abort", () => stream.destroy(), { once: true });
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      "Content-Type": "application/gzip",
      "Content-Length": String(found.bytes),
      // The name is exactly jkn-backup-YYYY-MM-DD_HHmm[-n].tar.gz: nothing to escape.
      "Content-Disposition": `attachment; filename="${found.file}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
