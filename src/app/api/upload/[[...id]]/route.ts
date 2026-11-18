import { randomUUID } from "node:crypto";
import { FileStore } from "@tus/file-store";
import { Server } from "@tus/server";
import { canonicalMediaType } from "@/lib/media-types";
import { actorFromRequest, isSameOrigin } from "@/server/auth/request-actor";
import { isDomainError } from "@/server/errors";
import { registerUpload, uploadFinished, type MediaStage, type UploadMetadata } from "@/server/media/service";
import { uploadsDir } from "@/server/media/storage";
import { getSettings } from "@/server/settings/service";

/**
 * Resumable uploads (tus protocol, spec §4): staff phones upload photos and
 * videos in chunks that survive dropped connections. Staff-only; files land
 * in private storage and are processed by the worker.
 */
let server: Server | undefined;

function tus(): Server {
  server ??= new Server({
    path: "/api/upload",
    datastore: new FileStore({ directory: uploadsDir() }),
    relativeLocation: true,
    respectForwardedHeaders: true,
    namingFunction: () => randomUUID(),
    maxSize: async () => (await getSettings("media")).maxVideoMb * 1024 * 1024,
    async onIncomingRequest(req) {
      const actor = await actorFromRequest(req);
      if (!actor || actor.user.role === "customer") throw { status_code: 401, body: "Unauthorized\n" };
      if (req.method !== "HEAD" && !isSameOrigin(req)) throw { status_code: 403, body: "Forbidden\n" };
    },
    async onUploadCreate(req, upload) {
      const actor = await actorFromRequest(req);
      if (!actor) throw { status_code: 401, body: "Unauthorized\n" };
      const m = upload.metadata ?? {};
      const meta: UploadMetadata = {
        vehicleId: m.vehicleId ?? "",
        campaignId: m.campaignId || null,
        visitId: m.visitId || null,
        serviceItemId: m.serviceItemId || null,
        progressUpdateId: m.progressUpdateId || null,
        stage: (m.stage || null) as MediaStage | null,
        caption: m.caption || null,
        visibleToCustomer: m.visibleToCustomer === undefined || m.visibleToCustomer === null ? undefined : m.visibleToCustomer === "1",
        filename: m.filename || null,
        // Only known photo/video types, stored by their canonical name (the client sends any string).
        filetype: canonicalMediaType(m.filetype),
      };
      try {
        await registerUpload(actor, upload.id, meta, upload.size ?? 0, `uploads/${upload.id}`);
      } catch (err) {
        if (isDomainError(err)) throw { status_code: err.code === "not_found" ? 404 : 400, body: `${err.code}\n` };
        throw err;
      }
      return {};
    },
    async onUploadFinish(_req, upload) {
      await uploadFinished(upload.id);
      return {};
    },
  });
  return server;
}

const handle = (req: Request) => tus().handleWeb(req);

// GET is deliberately not exported: uploads are never downloadable here.
export { handle as POST, handle as PATCH, handle as HEAD, handle as DELETE, handle as OPTIONS };
