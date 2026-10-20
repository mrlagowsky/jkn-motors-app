import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../env";

/**
 * Private media storage on the local disk (development and a single Docker
 * host). Production behind a CDN uses an S3-compatible bucket in the EU
 * (spec §12) through the same functions — adapter to add at deployment.
 * Nothing in here is ever served directly: only via signed URLs.
 */
export function storageRoot(): string {
  return path.resolve(env().STORAGE_DIR);
}

/** Resolve a storage key to a path, refusing anything that escapes the root. */
export function storagePath(key: string): string {
  const root = storageRoot();
  const p = path.resolve(root, key);
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error("Invalid storage key");
  return p;
}

export function uploadsDir(): string {
  return path.join(storageRoot(), "uploads");
}

export const assetDirKey = (assetId: string) => `media/${assetId}`;

export async function ensureAssetDir(assetId: string) {
  const dir = storagePath(assetDirKey(assetId));
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function moveIntoStorage(absoluteFrom: string, key: string) {
  const to = storagePath(key);
  await mkdir(path.dirname(to), { recursive: true });
  await rename(absoluteFrom, to);
}

export async function writeKey(key: string, data: Buffer) {
  const to = storagePath(key);
  await mkdir(path.dirname(to), { recursive: true });
  await writeFile(to, data);
}

export async function statKey(key: string) {
  try {
    return await stat(storagePath(key));
  } catch {
    return null;
  }
}

export function readKey(key: string, range?: { start: number; end: number }) {
  return createReadStream(storagePath(key), range);
}

export async function removeKey(key: string) {
  await rm(storagePath(key), { force: true, recursive: true });
}
