"use client";

/**
 * useUrlState — mirrors a piece of client state into the URL query string so
 * every screen state is a shareable / refreshable deep link.
 *
 * Deliberately window-based (history.replaceState / pushState) instead of
 * useSearchParams: these pages are statically prerendered client components, so
 * the server render never sees a query string — initializing from
 * useSearchParams would either hydration-mismatch or force a <Suspense> boundary
 * around every page just for filters. Instead the first paint uses the caller's
 * default and an effect applies the URL value right after mount, then keeps the
 * URL updated on change.
 *
 * HISTORY MODE (per-key, opt-in):
 *   - "replace" (DEFAULT): filter/keystroke tweaks (q, filters) must NOT pollute
 *     the Back button — they writeback via history.replaceState.
 *   - "push": navigational, view-scale state (a load drawer, a tab, table⇄board)
 *     writes a new history entry via history.pushState, so Back steps between
 *     those states. Pair with `defaultValue` so a Back/Forward that removes the
 *     param can revert the state to its default (see popstate below).
 *
 * POPSTATE: with the popstate listener, Back/Forward re-hydrate the state from
 * the (new) URL. When the param is present it decodes+applies; when the param is
 * absent it applies `defaultValue` (if given) so Back can undo a push. Without
 * `defaultValue` an absent param on Back is a no-op (the state simply holds).
 *
 * `value === null` means "not active" and removes the param (clean URLs: only
 * non-default state appears). `decode` returning null rejects a malformed param
 * (the state keeps its default) — never trust the query string.
 */
import { useEffect, useRef } from "react";

export interface UrlCodec<T> {
  encode: (v: T) => string | null;
  decode: (s: string) => T | null;
}

export interface UrlStateOptions<T> {
  /** "push" writes a history entry (Back steps between states); default "replace". */
  mode?: "push" | "replace";
  /**
   * Value to apply when a popstate (Back/Forward) lands on a URL where this param
   * is ABSENT. Only meaningful with mode:"push" — lets Back revert the state that
   * a push created. Omit for replace-mode keys (they never create history anyway).
   */
  defaultValue?: T;
}

/** Identity codec for plain string params (search boxes). */
export const stringCodec: UrlCodec<string> = {
  encode: (v) => v || null,
  decode: (s) => s || null,
};

/**
 * Identity codec for a nullable string param (e.g. an open-entity id where the
 * state itself is `string | null`). Lets `defaultValue: null` type-check for a
 * push-mode param whose Back-revert target is "closed / cleared".
 */
export const nullableStringCodec: UrlCodec<string | null> = {
  encode: (v) => v || null,
  decode: (s) => s || null,
};

/** Codec for a closed set of string literals; rejects anything else. */
export function enumCodec<T extends string>(allowed: readonly T[]): UrlCodec<T> {
  return {
    encode: (v) => v,
    decode: (s) => (allowed.includes(s as T) ? (s as T) : null),
  };
}

export function useUrlState<T>(
  key: string,
  value: T | null,
  // NoInfer keeps `apply`/`options` OUT of T inference — a React setter's type is
  // Dispatch<SetStateAction<T>>, which would otherwise widen T to SetStateAction<T>
  // once `options` is present and break the codec match. T is driven by value+codec.
  apply: (v: NoInfer<T>) => void,
  codec: UrlCodec<T>,
  options?: UrlStateOptions<NoInfer<T>>
): void {
  // Refs so the mount-effect reads the LATEST apply/codec/options without
  // re-running. Synced in an effect (declared FIRST so it runs before the
  // hydrate effect below) — React Compiler forbids ref writes during render.
  const applyRef = useRef(apply);
  const codecRef = useRef(codec);
  const optionsRef = useRef(options);
  useEffect(() => {
    applyRef.current = apply;
    codecRef.current = codec;
    optionsRef.current = options;
  });
  const hydrated = useRef(false);
  // The write-back effect (#3) runs in the SAME mount commit as the hydrate
  // effect (#1), AFTER #1 flips `hydrated` but BEFORE #1's setState re-renders —
  // so its first run still holds the pre-hydration DEFAULT value. Writing then
  // would delete/overwrite the param the user arrived with (and, in push mode,
  // inject a phantom history entry the next re-render immediately supersedes,
  // swallowing the user's first Back press). So skip the write-back's very first
  // run: it can never carry new information (either state already equals the URL,
  // or #1's pending setState will re-run #3 with the correct value).
  const wroteOnce = useRef(false);
  // Set while a popstate-driven apply is settling, so the write-back effect that
  // fires from the resulting state change does NOT push a duplicate history entry
  // over the one the browser just navigated to. Cleared on the next macrotask
  // after the state flush.
  const applyingPop = useRef(false);

  // Read the param for `key` out of the current URL and apply it. Shared by the
  // mount hydrate and the popstate listener. On an absent param, applies the
  // caller's defaultValue (push-mode revert) if one was provided.
  const readAndApply = useRef((fromPopstate: boolean) => {
    const raw = new URLSearchParams(window.location.search).get(key);
    if (raw != null) {
      const v = codecRef.current.decode(raw);
      if (v != null) {
        if (fromPopstate) applyingPop.current = true;
        applyRef.current(v);
      }
    } else if (fromPopstate) {
      const def = optionsRef.current?.defaultValue;
      if (def !== undefined) {
        applyingPop.current = true;
        applyRef.current(def);
      }
    }
  });

  // 1) Mount: hydrate state from the URL (deep link / refresh / shared link).
  useEffect(() => {
    readAndApply.current(false);
    hydrated.current = true;
  }, [key]);

  // 2) popstate: Back/Forward changed the URL under us — re-hydrate from it.
  //    The write-back effect clears `applyingPop` when the apply changes state;
  //    but if the popstate value equals current state, no re-render fires and the
  //    flag would stick and swallow the NEXT genuine change. So also clear it on
  //    the next macrotask as a floor — by then any state flush has run.
  useEffect(() => {
    const onPop = () => {
      readAndApply.current(true);
      setTimeout(() => {
        applyingPop.current = false;
      }, 0);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [key]);

  // 3) Change: write back. Skipped until hydration so the default value can't
  //    clobber the param the user arrived with before (1) applies it. Skipped
  //    when the change was itself caused by a popstate apply, so Back/Forward
  //    navigation is not immediately overwritten by a duplicate history write.
  useEffect(() => {
    if (!hydrated.current) return;
    if (applyingPop.current) {
      applyingPop.current = false;
      return;
    }
    // Skip the first post-hydration run — it holds the stale pre-hydration value
    // (see wroteOnce). The URL the user arrived with is already correct; only a
    // genuine later `value` change should write.
    if (!wroteOnce.current) {
      wroteOnce.current = true;
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const encoded = value == null ? null : codecRef.current.encode(value);
    if (encoded == null || encoded === "") params.delete(key);
    else params.set(key, encoded);
    const qs = params.toString();
    const url = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    // No-op guard: if the computed URL already matches the current one, don't
    // write. In push mode this is the difference between a real navigation and a
    // phantom history entry (re-encoding a value that produced the URL we're
    // already on — e.g. right after hydration re-applies the arrived value).
    const current = window.location.pathname + window.location.search;
    if (url === current) return;
    const write =
      optionsRef.current?.mode === "push"
        ? window.history.pushState
        : window.history.replaceState;
    write.call(window.history, window.history.state, "", url);
  }, [key, value]);
}
