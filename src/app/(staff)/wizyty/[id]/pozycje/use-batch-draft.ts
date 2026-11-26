"use client";

import { useEffect, useRef, useState } from "react";
import { restorableBatch } from "./batch-logic";
import { purgeOldDrafts, readDraft, sameValues, storedDraft, type StoredDraft } from "./item-logic";

/** A random id for one form instance (crypto.randomUUID needs https; the workshop LAN may be plain http). */
function newBatchId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Autosaved draft of a batch form (spec §13: a dropped connection never
 * loses work), like the single item form's: only what was typed is kept;
 * it comes back while the record still has the values it started from and
 * nothing it would have saved is there. The batch id stays with a sent draft,
 * so sending it again returns what was already saved instead of a copy.
 */
export function useBatchDraft<T>({
  storageKey,
  initial,
  base = initial,
  merge,
  current,
  names,
}: {
  storageKey: string;
  /** What this entry shows first (e.g. with the quick-add chip's pozycja ticked). */
  initial: T;
  /**
   * What every entry to the same record shares; the draft is stored against
   * it, so another entry (another chip, plain "Dodaj pozycje") brings it back
   * instead of dropping it. Keep it stable (useMemo). Default: `initial`.
   */
  base?: T;
  /** What this entry adds to a restored draft (e.g. ticks the chip's pozycja in). */
  merge?: (draft: T) => T;
  /** What the record has now (the zlecenie's pozycje, the car's historic entries). */
  current: { id: string; name: string }[];
  /** The names a draft would add (to recognise a save that went through). */
  names: (draft: T) => string[];
}) {
  const [value, setValue] = useState<T>(initial);
  const [restored, setRestored] = useState(false);
  const [batchId, setBatchId] = useState("");
  const touched = useRef(false);
  const restoredFor = useRef<string | null>(null);
  const namesRef = useRef(names);
  const mergeRef = useRef(merge);
  useEffect(() => {
    namesRef.current = names;
    mergeRef.current = merge;
  });

  useEffect(() => {
    if (restoredFor.current === storageKey) return;
    let stored: StoredDraft<T> | null = null;
    try {
      purgeOldDrafts(localStorage, Date.now());
      stored = readDraft<T>(localStorage.getItem(storageKey));
      if (stored && !restorableBatch(stored, { initial, base, merge: mergeRef.current, current, names: namesRef.current })) {
        // Stale (saved since, changed elsewhere) or nothing new: gone for good.
        localStorage.removeItem(storageKey);
        stored = null;
      }
    } catch {
      // Storage unavailable (private mode): drafts are a convenience only.
      stored = null;
    }
    // Deferred, so a Strict Mode re-run (which clears this timer) restores it too.
    // Through another entry (e.g. a quick-add chip): its pozycja joins the draft.
    const merge = mergeRef.current;
    const id = window.setTimeout(() => {
      restoredFor.current = storageKey;
      setBatchId(stored?.submitted && stored.batchId ? stored.batchId : newBatchId());
      if (!stored) return;
      touched.current = true;
      setValue(merge ? merge(stored.draft) : stored.draft);
      setRestored(true);
    }, 0);
    return () => window.clearTimeout(id);
  }, [storageKey, initial, base, current]);

  useEffect(() => {
    if (!touched.current) return;
    try {
      if (sameValues(value, initial)) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, storedDraft(base, value, Date.now(), undefined, batchId || undefined));
    } catch {
      // ignore
    }
  }, [storageKey, value, initial, base, batchId]);

  function edit(next: (prev: T) => T) {
    touched.current = true;
    setValue(next);
  }

  function discard() {
    touched.current = false;
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
    setValue(initial);
    setRestored(false);
  }

  /** On submit: the draft stays until the save is known to have worked (the next visit drops it then). */
  function keepOnSubmit() {
    if (!touched.current || sameValues(value, initial)) return;
    try {
      localStorage.setItem(storageKey, storedDraft(base, value, Date.now(), current.map((c) => c.id), batchId || undefined));
    } catch {
      // ignore
    }
  }

  return { value, edit, restored, discard, keepOnSubmit, batchId };
}
