/**
 * Offline-first upload queue for staff phones (spec §4, §13): files are kept
 * in IndexedDB until the server confirms them, uploads are resumable (tus)
 * and retry automatically when signal returns. Browser-only module.
 */
import { createStore, del, entries, set } from "idb-keyval";
import * as tus from "tus-js-client";
import { randomId } from "./uuid";

export type QueuedUpload = {
  id: string;
  file: Blob;
  name: string;
  type: string;
  metadata: Record<string, string>;
  createdAt: number;
  attempts: number;
  error?: string;
};

export type QueueState = {
  pending: number;
  current: { name: string; progress: number } | null;
  offline: boolean;
  failed: { name: string; error: string }[];
  /** Increments whenever an upload finishes, so screens can refresh. */
  completed: number;
};

let store: ReturnType<typeof createStore> | null = null;
const db = () => (store ??= createStore("jkn-uploads", "queue"));

let running = false;
let state: QueueState = { pending: 0, current: null, offline: false, failed: [], completed: 0 };
const listeners = new Set<(s: QueueState) => void>();

function emit(patch: Partial<QueueState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
}

export function subscribe(listener: (s: QueueState) => void) {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

export async function enqueueUploads(files: File[], metadata: Record<string, string>) {
  for (const file of files) {
    const id = randomId();
    const item: QueuedUpload = {
      id,
      file,
      name: file.name || "plik",
      type: file.type || "application/octet-stream",
      metadata,
      createdAt: Date.now() + Math.random(),
      attempts: 0,
    };
    await set(id, item, db());
  }
  const all = await entries(db());
  emit({ pending: all.length });
  void processQueue();
}

function uploadOne(item: QueuedUpload): Promise<void> {
  return new Promise((resolve, reject) => {
    const upload = new tus.Upload(item.file, {
      endpoint: "/api/upload",
      chunkSize: 8 * 1024 * 1024,
      retryDelays: [0, 2000, 5000, 15000],
      metadata: { ...item.metadata, filename: item.name, filetype: item.type },
      // One stable fingerprint per queued file, so a restarted app resumes the same upload.
      fingerprint: async () => `jkn-upload-${item.id}`,
      storeFingerprintForResuming: true,
      removeFingerprintOnSuccess: true,
      onProgress: (sent, total) => emit({ current: { name: item.name, progress: total ? Math.round((sent / total) * 100) : 0 } }),
      onSuccess: () => resolve(),
      onError: (err) => reject(err),
    });
    upload
      .findPreviousUploads()
      .then((previous) => {
        if (previous.length) upload.resumeFromPreviousUpload(previous[0]);
        upload.start();
      })
      .catch(reject);
  });
}

function statusOf(err: unknown): number | null {
  const res = (err as { originalResponse?: { getStatus(): number } | null }).originalResponse;
  return res ? res.getStatus() : null;
}

export async function processQueue() {
  if (running) return;
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    emit({ offline: true });
    return;
  }
  running = true;
  emit({ offline: false });
  try {
    for (;;) {
      const all = (await entries(db())) as [string, QueuedUpload][];
      emit({ pending: all.length });
      const next = all.map(([, v]) => v).sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!next) break;
      try {
        await uploadOne(next);
        await del(next.id, db());
        emit({ completed: state.completed + 1 });
      } catch (err) {
        const status = statusOf(err);
        // 4xx other than auth/conflict: the server refused this file — drop it and say why.
        if (status && status >= 400 && status < 500 && status !== 401 && status !== 409 && status !== 423) {
          await del(next.id, db());
          emit({ failed: [...state.failed, { name: next.name, error: String(status) }] });
          continue;
        }
        await set(next.id, { ...next, attempts: next.attempts + 1, error: String(err) }, db());
        emit({ offline: typeof navigator !== "undefined" && !navigator.onLine });
        break;
      }
    }
  } finally {
    running = false;
    const all = await entries(db());
    emit({ current: null, pending: all.length });
  }
}

let started = false;
/** Start retrying on connectivity changes; call once from the staff layout. */
export function startQueue() {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("online", () => void processQueue());
  window.addEventListener("offline", () => emit({ offline: true }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void processQueue();
  });
  void processQueue();
  // Periodic retry for flaky signal in the hall.
  window.setInterval(() => void processQueue(), 30_000);
}

/** Video limit check before queueing (spec §4: up to 5 minutes). */
export function videoDurationSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(v.duration) ? v.duration : null);
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    v.src = url;
  });
}

export function dismissFailures() {
  emit({ failed: [] });
}
