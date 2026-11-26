import { and, desc, eq, inArray } from "drizzle-orm";
import { mediaUrlMac, safeEqual } from "../auth/crypto";
import { recordAudit } from "../audit/log";
import { assertStaff, auditContext, type Actor } from "../authz/actor";
import { hasCapability } from "../authz/capabilities";
import { now } from "../clock";
import { hasConsent } from "../consents/service";
import { db, type DbOrTx } from "../db/client";
import { campaigns, mediaAssets, users, vehicles, visits, type MediaVariants } from "../db/schema";
import { DomainError } from "../errors";
import { enqueue } from "../jobs/boss";
import { QUEUES } from "../jobs/queues";
import { getSettings } from "../settings/service";
import { assetDirKey, removeKey } from "./storage";

export type MediaAsset = typeof mediaAssets.$inferSelect;
export type MediaStage = NonNullable<MediaAsset["stage"]>;
export const MEDIA_STAGES: MediaStage[] = ["intake", "diagnosis", "in_progress", "replaced_parts", "done"];

// ---- Signed URLs (spec §14: media only via signed, expiring URLs) ----

export function signMediaPath(assetId: string, file: string, expiresAtSec: number): string {
  const sig = mediaUrlMac(`${assetId}/${file}:${expiresAtSec}`);
  return `/api/m/${assetId}/${file}?e=${expiresAtSec}&s=${sig}`;
}

export function verifyMediaSignature(assetId: string, file: string, e: string | null, s: string | null): boolean {
  if (!e || !s || !/^\d+$/.test(e)) return false;
  if (Number(e) < Math.floor(now().getTime() / 1000)) return false;
  return safeEqual(s, mediaUrlMac(`${assetId}/${file}:${e}`));
}

/** Files that may be served for an asset; anything else is refused. */
export function servableFiles(asset: Pick<MediaAsset, "id" | "variants" | "storageKey" | "mimeType">): Map<string, { key: string; type: string }> {
  const v = asset.variants ?? {};
  const files = new Map<string, { key: string; type: string }>();
  // Processed files always live in media/<assetId>/<name>.
  const add = (name: string | undefined, type: string) => {
    if (name) files.set(name, { key: `${assetDirKey(asset.id)}/${name}`, type });
  };
  add(v.display, "image/webp");
  add(v.thumb, "image/webp");
  add(v.mp4, "video/mp4");
  if (v.hls) {
    add(v.hls.playlist, "application/vnd.apple.mpegurl");
    for (const s of v.hls.segments) add(s, "video/mp2t");
  }
  if (v.unprocessed) files.set("original", { key: asset.storageKey, type: asset.mimeType ?? "application/octet-stream" });
  return files;
}

export type MediaView = {
  id: string;
  type: "photo" | "video";
  status: MediaAsset["status"];
  stage: MediaStage | null;
  caption: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  thumbUrl: string | null;
  displayUrl: string | null;
  mp4Url: string | null;
  hlsUrl: string | null;
  mimeType: string | null;
  visibleToCustomer: boolean;
  marketingOk: boolean;
  platesBlurred: boolean;
  serviceItemId: string | null;
  progressUpdateId: string | null;
  uploadedBy: string | null;
  createdAt: Date;
};

export async function mediaViews(assets: MediaAsset[], conn: DbOrTx = db): Promise<MediaView[]> {
  const { signedUrlMinutes } = await getSettings("media", conn);
  const exp = Math.floor(now().getTime() / 1000) + signedUrlMinutes * 60;
  return assets.map((a) => {
    const v: MediaVariants = a.variants ?? {};
    const url = (file: string | undefined) => (file && a.status === "ready" ? signMediaPath(a.id, file, exp) : null);
    const originalVideo = v.unprocessed && a.type === "video" ? url("original") : null;
    const originalPhoto = v.unprocessed && a.type === "photo" ? url("original") : null;
    return {
      id: a.id,
      type: a.type,
      status: a.status,
      stage: a.stage,
      caption: a.caption,
      width: a.width,
      height: a.height,
      durationSeconds: a.durationSeconds,
      thumbUrl: url(v.thumb) ?? originalPhoto,
      displayUrl: url(v.display) ?? originalPhoto,
      mp4Url: url(v.mp4) ?? originalVideo,
      hlsUrl: v.hls ? url(v.hls.playlist) : null,
      mimeType: a.mimeType,
      visibleToCustomer: a.visibleToCustomer,
      marketingOk: a.marketingOk,
      platesBlurred: a.platesBlurred,
      serviceItemId: a.serviceItemId,
      progressUpdateId: a.progressUpdateId,
      uploadedBy: a.uploadedBy,
      createdAt: a.createdAt,
    };
  });
}

// ---- Uploads ----

export type UploadMetadata = {
  vehicleId: string;
  /** Campaign images (admin only): no car. */
  campaignId?: string | null;
  visitId?: string | null;
  serviceItemId?: string | null;
  progressUpdateId?: string | null;
  stage?: MediaStage | null;
  caption?: string | null;
  visibleToCustomer?: boolean;
  filename?: string | null;
  filetype?: string | null;
};

/**
 * Called when an upload starts (tus onUploadCreate). Validates the target and
 * records the asset as "uploading". Intake photos are internal by default.
 */
export async function registerUpload(actor: Actor, uploadId: string, meta: UploadMetadata, size: number, storageKey: string) {
  assertStaff(actor);
  const type = meta.filetype?.startsWith("video/") ? "video" : meta.filetype?.startsWith("image/") ? "photo" : null;
  if (!type) throw new DomainError("validation", { issues: [{ field: "file", code: "unsupported_type" }] });
  const media = await getSettings("media");
  if (type === "video" && size > media.maxVideoMb * 1024 * 1024) {
    throw new DomainError("validation", { issues: [{ field: "file", code: "too_large" }] });
  }
  if (type === "photo" && size > 60 * 1024 * 1024) {
    throw new DomainError("validation", { issues: [{ field: "file", code: "too_large" }] });
  }
  if (meta.campaignId) {
    // A campaign image: admins only, photos only, made for marketing (R8 does not apply to it).
    if (actor.user.role !== "admin" || type !== "photo") throw new DomainError("forbidden");
    const [c] = await db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, meta.campaignId)).limit(1);
    if (!c) throw new DomainError("not_found");
    await db.insert(mediaAssets).values({
      id: uploadId,
      type,
      vehicleId: null,
      campaignId: c.id,
      caption: meta.caption?.trim().slice(0, 500) || null,
      storageKey,
      originalName: meta.filename?.slice(0, 200) ?? null,
      mimeType: meta.filetype ?? null,
      size,
      status: "uploading",
      visibleToCustomer: false,
      marketingOk: true,
      uploadedBy: actor.user.id,
      createdBy: actor.user.id,
    });
    return;
  }
  const [vehicle] = await db.select({ id: vehicles.id }).from(vehicles).where(eq(vehicles.id, meta.vehicleId)).limit(1);
  if (!vehicle) throw new DomainError("not_found");
  if (meta.visitId) {
    const [visit] = await db.select().from(visits).where(eq(visits.id, meta.visitId)).limit(1);
    if (!visit || visit.vehicleId !== meta.vehicleId) throw new DomainError("not_found");
    if (visit.lockedAt) throw new DomainError("visit_locked");
  }
  const stage = meta.stage && MEDIA_STAGES.includes(meta.stage) ? meta.stage : null;
  await db.insert(mediaAssets).values({
    id: uploadId,
    type,
    vehicleId: meta.vehicleId,
    visitId: meta.visitId ?? null,
    serviceItemId: meta.serviceItemId ?? null,
    progressUpdateId: meta.progressUpdateId ?? null,
    stage,
    caption: meta.caption?.trim().slice(0, 500) || null,
    storageKey,
    originalName: meta.filename?.slice(0, 200) ?? null,
    mimeType: meta.filetype ?? null,
    size,
    status: "uploading",
    visibleToCustomer: meta.visibleToCustomer ?? stage !== "intake",
    uploadedBy: actor.user.id,
    createdBy: actor.user.id,
  });
}

/** Upload complete: queue server-side processing (resize / transcode). */
export async function uploadFinished(uploadId: string) {
  const [row] = await db
    .update(mediaAssets)
    .set({ status: "processing" })
    .where(and(eq(mediaAssets.id, uploadId), eq(mediaAssets.status, "uploading")))
    .returning({ id: mediaAssets.id });
  if (row) await enqueue(QUEUES.mediaProcess, { assetId: row.id }, { singletonKey: row.id });
}

// ---- Flags and editing ----

const UUID = /^[0-9a-f-]{36}$/i;

async function lockAsset(tx: DbOrTx, assetId: string) {
  if (!UUID.test(assetId)) throw new DomainError("not_found");
  const [asset] = await tx.select().from(mediaAssets).where(eq(mediaAssets.id, assetId)).for("update").limit(1);
  if (!asset) throw new DomainError("not_found");
  return asset;
}

/**
 * Photos and videos of a closed (locked) visit are part of its record — the
 * R3 diagnosis video, the R6 parts photos: changing what they show or
 * deleting them needs records.edit_closed and a reason, kept in the audit
 * (spec §4), like any edit of a closed visit. Returns the reason to record.
 */
async function closedVisitReason(tx: DbOrTx, actor: Actor, asset: MediaAsset, reason: string | null | undefined) {
  if (!asset.visitId) return null;
  const [visit] = await tx.select({ lockedAt: visits.lockedAt }).from(visits).where(eq(visits.id, asset.visitId)).limit(1);
  if (!visit?.lockedAt) return null;
  if (!hasCapability(actor.user, "records.edit_closed")) throw new DomainError("visit_locked");
  if (!reason?.trim()) throw new DomainError("reason_required");
  return reason.trim();
}

export async function updateMedia(
  actor: Actor,
  assetId: string,
  input: {
    caption?: string | null;
    stage?: MediaStage | null;
    visibleToCustomer?: boolean;
    platesBlurred?: boolean;
    marketingOk?: boolean;
    /** Required when the visit is closed (records.edit_closed). */
    editReason?: string | null;
  },
) {
  assertStaff(actor);
  await db.transaction(async (tx) => {
    const asset = await lockAsset(tx, assetId);
    const next = {
      caption: input.caption !== undefined ? input.caption?.trim().slice(0, 500) || null : asset.caption,
      stage: input.stage !== undefined ? input.stage : asset.stage,
      visibleToCustomer: input.visibleToCustomer ?? asset.visibleToCustomer,
      platesBlurred: input.platesBlurred ?? asset.platesBlurred,
      marketingOk: input.marketingOk ?? asset.marketingOk,
    };
    // The marketing flags (R8, with its own consent check) aren't the visit's record; the rest is.
    const recordChanged = next.caption !== asset.caption || next.stage !== asset.stage || next.visibleToCustomer !== asset.visibleToCustomer;
    const reason = recordChanged ? await closedVisitReason(tx, actor, asset, input.editReason) : null;
    if (next.marketingOk && !asset.marketingOk && asset.vehicleId) {
      // R8: never in marketing without the customer's consent, plates blurred first. The consent is the
      // holder's at the time: the visit's customer for a visit photo (an earlier owner's), else the current owner.
      const [visit] = asset.visitId ? await tx.select({ customerId: visits.customerId }).from(visits).where(eq(visits.id, asset.visitId)) : [];
      const [vehicle] = visit ? [] : await tx.select({ ownerId: vehicles.currentOwnerId }).from(vehicles).where(eq(vehicles.id, asset.vehicleId));
      const holderId = visit?.customerId ?? vehicle?.ownerId ?? null;
      if (!holderId || !(await hasConsent(holderId, "media_use", tx))) throw new DomainError("rule_r8_media_consent");
      if (!next.platesBlurred) throw new DomainError("rule_r8_plates");
    }
    if (!next.platesBlurred) next.marketingOk = false;
    await tx.update(mediaAssets).set(next).where(eq(mediaAssets.id, assetId));
    await recordAudit(tx, auditContext(actor), {
      entity: "media",
      entityId: assetId,
      action: "update",
      before: {
        caption: asset.caption,
        stage: asset.stage,
        visibleToCustomer: asset.visibleToCustomer,
        platesBlurred: asset.platesBlurred,
        marketingOk: asset.marketingOk,
      },
      after: next,
      reason,
    });
  });
}

/** Delete a photo or video with its files; on a closed visit only with records.edit_closed and a reason. */
export async function deleteMedia(actor: Actor, assetId: string, editReason?: string | null) {
  assertStaff(actor);
  const asset = await db.transaction(async (tx) => {
    const found = await lockAsset(tx, assetId);
    const reason = await closedVisitReason(tx, actor, found, editReason);
    const [row] = await tx.delete(mediaAssets).where(eq(mediaAssets.id, assetId)).returning();
    await tx.update(vehicles).set({ coverPhotoId: null }).where(eq(vehicles.coverPhotoId, assetId));
    await recordAudit(tx, auditContext(actor), {
      entity: "media",
      entityId: assetId,
      action: "delete",
      before: { type: row.type, stage: row.stage, caption: row.caption, visitId: row.visitId, uploadedBy: row.uploadedBy, createdAt: row.createdAt },
      reason,
    });
    return row;
  });
  await removeKey(assetDirKey(asset.id));
  if (!asset.storageKey.startsWith("media/")) await removeKey(asset.storageKey);
}

/** The car's cover photo (cropped 16:9 in the UI). */
export async function setCoverPhoto(actor: Actor, vehicleId: string, assetId: string) {
  assertStaff(actor);
  const [asset] = await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.vehicleId, vehicleId))).limit(1);
  if (!asset || asset.type !== "photo") throw new DomainError("not_found");
  await db.update(vehicles).set({ coverPhotoId: assetId }).where(eq(vehicles.id, vehicleId));
}

export async function mediaForVisit(visitId: string, opts: { customerView?: boolean } = {}) {
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(
      opts.customerView
        ? and(eq(mediaAssets.visitId, visitId), eq(mediaAssets.visibleToCustomer, true), eq(mediaAssets.status, "ready"))
        : eq(mediaAssets.visitId, visitId),
    )
    .orderBy(desc(mediaAssets.createdAt));
  return mediaViews(rows);
}

export async function mediaForVehicle(vehicleId: string, opts: { customerView?: boolean; visitIds?: string[]; limit?: number } = {}) {
  const conds = [eq(mediaAssets.vehicleId, vehicleId)];
  if (opts.customerView) {
    conds.push(eq(mediaAssets.visibleToCustomer, true), eq(mediaAssets.status, "ready"));
    // Customers only see media from their own visits (plus car photos without a visit).
    if (opts.visitIds) {
      if (opts.visitIds.length === 0) return [];
      conds.push(inArray(mediaAssets.visitId, opts.visitIds));
    }
  }
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(and(...conds))
    .orderBy(desc(mediaAssets.createdAt))
    .limit(opts.limit ?? 120);
  return mediaViews(rows);
}

export async function coverUrlFor(assetIds: (string | null)[]) {
  const ids = assetIds.filter((x): x is string => !!x);
  if (ids.length === 0) return new Map<string, string | null>();
  const rows = await db.select().from(mediaAssets).where(inArray(mediaAssets.id, ids));
  const views = await mediaViews(rows);
  return new Map(views.map((v) => [v.id, v.displayUrl]));
}

export async function uploaderNames(ids: (string | null)[]) {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (list.length === 0) return new Map<string, { firstName: string; photoUrl: string | null }>();
  const rows = await db.select({ id: users.id, firstName: users.firstName, photoUrl: users.photoUrl }).from(users).where(inArray(users.id, list));
  return new Map(rows.map((r) => [r.id, { firstName: r.firstName, photoUrl: r.photoUrl }]));
}
