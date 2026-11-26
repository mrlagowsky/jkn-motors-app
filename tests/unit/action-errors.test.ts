import { afterEach, describe, expect, it, vi } from "vitest";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { getRedirectError } from "next/dist/client/components/redirect";
import { classifyActionError, onActionError, STALE_BUILD_EVENT } from "@/lib/action-errors";

/**
 * How a server action call that failed on the way is told apart (F9, after an
 * update): the errors Next 16 throws in the browser (server-action-reducer.js).
 */
describe("classifyActionError", () => {
  it("a stale page (the action's ID is gone after an update)", () => {
    expect(classifyActionError(new UnrecognizedActionError('Server Action "7f00" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action'))).toBe("stale");
    // Matched by message too (a bundled copy of the class, older Next texts).
    expect(classifyActionError(new Error('Server Action "abc" was not found on the server.'))).toBe("stale");
    expect(classifyActionError(new Error("Failed to find Server Action \"abc\". This request might be from an older or newer deployment."))).toBe("stale");
  });

  it("the maintenance answer (front proxy 503 JSON, Cloudflare page)", () => {
    expect(classifyActionError(new Error("An unexpected response was received from the server."))).toBe("maintenance");
  });

  it("no network (Chrome, Safari, Firefox wording)", () => {
    expect(classifyActionError(new TypeError("Failed to fetch"))).toBe("network");
    expect(classifyActionError(new TypeError("Load failed"))).toBe("network");
    expect(classifyActionError(new TypeError("NetworkError when attempting to fetch resource."))).toBe("network");
  });

  it("anything else is not classified: redirects, notFound, real bugs", () => {
    expect(classifyActionError(getRedirectError("/wizyty/1", "push"))).toBeNull();
    expect(classifyActionError(new Error("NEXT_HTTP_ERROR_FALLBACK;404"))).toBeNull();
    expect(classifyActionError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBeNull();
    expect(classifyActionError(new Error("Coś innego"))).toBeNull();
    expect(classifyActionError("Failed to fetch")).toBeNull();
    expect(classifyActionError(null)).toBeNull();
  });
});

/**
 * `.catch(onActionError)` on a server action called outside useServerForm (search
 * as you type, the duplicate check on blur): a failure on the way never reaches
 * error.tsx, so nothing typed on the page is lost.
 */
describe("onActionError", () => {
  afterEach(() => vi.unstubAllGlobals());

  function fakeWindow() {
    const target = new EventTarget();
    const seen: string[] = [];
    target.addEventListener(STALE_BUILD_EVENT, (e) => seen.push(e.type));
    vi.stubGlobal("window", target);
    return seen;
  }

  it("known failures resolve to null: the caller keeps its previous result", async () => {
    const seen = fakeWindow();
    await expect(Promise.reject(new TypeError("Failed to fetch")).catch(onActionError)).resolves.toBeNull();
    await expect(Promise.reject(new Error("An unexpected response was received from the server.")).catch(onActionError)).resolves.toBeNull();
    expect(seen).toEqual([]);
  });

  it("a stale build also tells the build watcher to offer a reload", async () => {
    const seen = fakeWindow();
    await expect(Promise.reject(new UnrecognizedActionError('Server Action "7f00" was not found on the server.')).catch(onActionError)).resolves.toBeNull();
    expect(seen).toEqual([STALE_BUILD_EVENT]);
  });

  it("a successful call passes through untouched", async () => {
    await expect(Promise.resolve([1, 2]).catch(onActionError)).resolves.toEqual([1, 2]);
  });

  it("anything else is rethrown, so real bugs and redirects still reach Next", async () => {
    const seen = fakeWindow();
    const bug = new TypeError("Cannot read properties of undefined (reading 'id')");
    await expect(Promise.reject(bug).catch(onActionError)).rejects.toBe(bug);
    const redirect = getRedirectError("/wizyty/1", "push");
    await expect(Promise.reject(redirect).catch(onActionError)).rejects.toBe(redirect);
    expect(seen).toEqual([]);
  });

  it("works without a window (server-side import)", () => {
    expect(onActionError(new Error('Server Action "abc" was not found on the server.'))).toBeNull();
  });
});
