/**
 * localStorage-backed enum preference — the shared core behind "last-used
 * view" prefs (dispatch-mode-pref.ts, billing-tab-pref.ts). One factory so
 * every such pref gets the same guarantees without re-implementing them:
 *
 * - Validates against the literal list: a garbage/foreign stored value reads
 *   as null (the caller picks the fallback), never leaks into caller state.
 * - SSR-safe: no window → get() is null, set() is a no-op — callers may run
 *   during server render without guards.
 * - Best-effort writes: private mode / quota failures are swallowed. These
 *   are UI conveniences, not data.
 */
export interface StoredEnumPref<T extends string> {
  /** Last stored value, or null on missing/garbage/no-window (never throws). */
  get(): T | null;
  /** Persist the value. Best-effort — a write failure is swallowed. */
  set(value: T): void;
}

export function createStoredEnumPref<T extends string>(
  key: string,
  valid: readonly T[]
): StoredEnumPref<T> {
  const isValid = (v: unknown): v is T =>
    typeof v === "string" && (valid as readonly string[]).includes(v);
  return {
    get(): T | null {
      if (typeof window === "undefined") return null;
      try {
        const raw = window.localStorage.getItem(key);
        return isValid(raw) ? raw : null;
      } catch {
        return null;
      }
    },
    set(value: T): void {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // ignore — a last-used pref is a convenience, not a guarantee
      }
    },
  };
}
