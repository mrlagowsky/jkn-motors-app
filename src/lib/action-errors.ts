/**
 * Why a server action call failed on the way, not in our code (client-safe).
 *
 * - "stale": the page runs an older build than the server, so the action's
 *   ID no longer exists (after an update). Next throws UnrecognizedActionError.
 * - "maintenance": something other than Next answered — the front proxy's
 *   503 during an update, or Cloudflare while the computer restarts. Next
 *   throws "An unexpected response was received from the server.".
 * - "network": the request never got an answer (no signal, tunnel down).
 *
 * Anything else (a redirect, notFound, a bug) is not classified and is
 * rethrown by the caller. Matching is by name and message on purpose:
 * unstable_isUnrecognizedActionError is unstable and not in the docs.
 */
export type ActionErrorKind = "stale" | "maintenance" | "network";

/** Raised on `window` when an action hit a stale build, so the build watcher can offer a reload. */
export const STALE_BUILD_EVENT = "jkn:stale-build";

export function classifyActionError(err: unknown): ActionErrorKind | null {
  if (!(err instanceof Error)) return null;
  const message = err.message ?? "";
  if (err.name === "UnrecognizedActionError" || /Server Action ".*" was not found on the server/.test(message) || /Failed to find Server Action/i.test(message)) {
    return "stale";
  }
  if (message === "An unexpected response was received from the server.") return "maintenance";
  // Chrome "Failed to fetch", Safari "Load failed", Firefox "NetworkError when attempting to fetch resource."
  if (err.name === "TypeError" && /failed to fetch|load failed|networkerror|network request failed/i.test(message)) return "network";
  return null;
}

/**
 * `.catch()` handler for a server action called outside useServerForm (search
 * as you type, a check on blur, inside startTransition): a failure on the way
 * must not throw into error.tsx and wipe what was typed on the page.
 * Returns null for a known kind (the caller keeps its previous result); a stale
 * build also tells the build watcher to offer a reload. Anything else is
 * rethrown, so real bugs (and redirects) still reach Next.
 *
 *   const r = await searchAction(q).catch(onActionError);
 *   if (r) setResults(r);
 */
export function onActionError(err: unknown): null {
  const kind = classifyActionError(err);
  if (!kind) throw err;
  if (kind === "stale" && typeof window !== "undefined") window.dispatchEvent(new Event(STALE_BUILD_EVENT));
  return null;
}
