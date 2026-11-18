/**
 * The photo and video types staff may upload, by canonical name. Anything
 * else is refused at upload, and an original is only ever served back with one
 * of these types: a client-supplied type such as "video/mp4, text/html" must
 * never reach a browser (it would render as a page on the app's origin).
 */
const MEDIA_TYPES: Record<string, string> = {
  "image/jpeg": "image/jpeg",
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/png": "image/png",
  "image/webp": "image/webp",
  "image/gif": "image/gif",
  "image/avif": "image/avif",
  "image/heic": "image/heic",
  "image/heif": "image/heif",
  "image/heic-sequence": "image/heic-sequence",
  "image/heif-sequence": "image/heif-sequence",
  "image/tiff": "image/tiff",
  "video/mp4": "video/mp4",
  "video/quicktime": "video/quicktime",
  "video/webm": "video/webm",
  "video/3gpp": "video/3gpp",
  "video/3gpp2": "video/3gpp2",
  "video/x-m4v": "video/x-m4v",
  "video/mpeg": "video/mpeg",
  "video/ogg": "video/ogg",
  "video/x-matroska": "video/x-matroska",
  "video/x-msvideo": "video/x-msvideo",
  "video/avi": "video/x-msvideo",
};

/** "video/webm;codecs=vp8" → "video/webm"; null for anything not on the list. */
export function canonicalMediaType(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const essence = raw.split(";")[0].trim().toLowerCase();
  return Object.hasOwn(MEDIA_TYPES, essence) ? MEDIA_TYPES[essence] : null;
}
