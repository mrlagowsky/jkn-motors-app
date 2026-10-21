import { and, desc, eq, inArray } from "drizzle-orm";
import { vehicleLabel } from "@/lib/vehicle";
import { recordAudit } from "../audit/log";
import { assertStaff, auditContext, type Actor } from "../authz/actor";
import { now } from "../clock";
import { db } from "../db/client";
import { mediaAssets, progressUpdates, users, visits } from "../db/schema";
import { DomainError, validationError } from "../errors";
import { mediaViews } from "../media/service";
import { notifyCustomer } from "../notify/service";
import { getSettings } from "../settings/service";
import { customerVisitPath, lockVisit } from "./service";

export type NotifyChoice = "none" | "push_email" | "sms";

/** Renovation steps (package §4), usable as stages on long projects. */
export const RENOVATION_STEPS = ["inspection", "wash_disassembly", "cleaning", "bodywork", "protection", "assembly"] as const;

/**
 * A progress update: short text plus media on the visit timeline. The poster
 * chooses the notification; updates within the bundling window (30 min)
 * produce one notification (spec §4).
 */
export async function postProgressUpdate(
  actor: Actor,
  visitId: string,
  input: {
    /** Client-generated id, so photos queued offline can reference the update before it exists. */
    id?: string | null;
    text?: string | null;
    stage?: string | null;
    notify: NotifyChoice;
    visibleToCustomer?: boolean;
    mediaIds?: string[];
    /** Photos/videos queued on the device for this update (they may still be uploading). */
    mediaQueued?: number;
  },
) {
  assertStaff(actor);
  const text = input.text?.trim() || null;
  const queued = !!input.mediaIds?.length || (input.mediaQueued ?? 0) > 0;
  if (!text && !queued) throw validationError([{ field: "text", code: "required" }]);
  if (!["none", "push_email", "sms"].includes(input.notify)) throw validationError([{ field: "notify", code: "invalid" }]);
  if (input.id && !/^[0-9a-f-]{36}$/i.test(input.id)) throw validationError([{ field: "id", code: "invalid" }]);
  return db.transaction(async (tx) => {
    const { visit, vehicle } = await lockVisit(tx, visitId);
    if (visit.lockedAt || visit.status === "cancelled") throw new DomainError("visit_locked");
    const visible = input.visibleToCustomer ?? true;
    const [update] = await tx
      .insert(progressUpdates)
      .values({
        ...(input.id ? { id: input.id } : {}),
        visitId,
        authorId: actor.user.id,
        text,
        stage: input.stage?.trim() || null,
        notify: input.notify,
        visibleToCustomer: visible,
        publishedAt: now(),
        createdBy: actor.user.id,
      })
      .returning();
    if (input.mediaIds?.length) {
      await tx
        .update(mediaAssets)
        .set({ progressUpdateId: update.id })
        .where(and(inArray(mediaAssets.id, input.mediaIds), eq(mediaAssets.visitId, visitId)));
    }
    let notified = false;
    if (input.notify !== "none" && visible) {
      const { progressBundleMinutes } = await getSettings("caps", tx);
      const last = visit.lastProgressNotifiedAt;
      const withinWindow = last && now().getTime() - last.getTime() < progressBundleMinutes * 60_000;
      if (!withinWindow) {
        // "New photos" only when there are photos; a text-only note gets its own wording.
        const [uploaded] = await tx
          .select({ id: mediaAssets.id })
          .from(mediaAssets)
          .where(eq(mediaAssets.progressUpdateId, update.id))
          .limit(1);
        const ids = await notifyCustomer(tx, {
          customerId: visit.customerId,
          templateKey: queued || uploaded ? "progress_update" : "progress_note",
          vars: { pojazd: vehicleLabel(vehicle) },
          path: customerVisitPath(vehicle.id, visit.id),
          scope: { type: "visit", visitId },
          choice: input.notify === "sms" ? "sms" : "push_email",
          senderId: actor.user.id,
        });
        if (ids.length) {
          notified = true;
          await tx.update(visits).set({ lastProgressNotifiedAt: now() }).where(eq(visits.id, visitId));
          await tx.update(progressUpdates).set({ notifiedAt: now() }).where(eq(progressUpdates.id, update.id));
        }
      }
    }
    await recordAudit(tx, auditContext(actor), {
      entity: "progress_update",
      entityId: update.id,
      action: "create",
      after: { visitId, text, notify: input.notify, notified },
    });
    return { update, notified };
  });
}

export async function updatesForVisit(visitId: string, opts: { customerView?: boolean } = {}) {
  const rows = await db
    .select({ update: progressUpdates, author: { firstName: users.firstName, photoUrl: users.photoUrl } })
    .from(progressUpdates)
    .innerJoin(users, eq(users.id, progressUpdates.authorId))
    .where(
      opts.customerView
        ? and(eq(progressUpdates.visitId, visitId), eq(progressUpdates.visibleToCustomer, true))
        : eq(progressUpdates.visitId, visitId),
    )
    .orderBy(desc(progressUpdates.publishedAt));
  if (rows.length === 0) return [];
  const media = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        inArray(mediaAssets.progressUpdateId, rows.map((r) => r.update.id)),
        ...(opts.customerView ? [eq(mediaAssets.visibleToCustomer, true), eq(mediaAssets.status, "ready")] : []),
      ),
    );
  const views = await mediaViews(media);
  return rows.map((r) => ({ ...r.update, author: r.author, media: views.filter((m) => m.progressUpdateId === r.update.id) }));
}
