/**
 * DataTable v2 persistence — SAME localStorage key format
 * (`bc.table.<persistKey>`) and SAME JSON shape
 * (`{ sorting: SortingState; columnVisibility: VisibilityState }`) as v1's
 * `@/components/kit/data-table-persist.ts`, so a user's already-saved
 * preferences keep working unchanged after the import swap (parity item 2).
 *
 * `readPersistedState`/`writePersistedState` take an OPTIONAL injectable
 * `StorageLike` so the read/parse/validate path is unit-testable without
 * jsdom (this repo's vitest runs node-env only — no `window`/`localStorage`
 * global exists). Real callers omit the second argument and get
 * `window.localStorage` (guarded for SSR exactly like v1).
 *
 * ZERO SERVER IMPORTS (C-8).
 */
import type { PersistedTableState, SortDescriptor, StorageLike } from "./types";

export function persistedStateKey(persistKey: string): string {
  return `bc.table.${persistKey}`;
}

function isSortDescriptor(value: unknown): value is SortDescriptor {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { id?: unknown }).id === "string" &&
    typeof (value as { desc?: unknown }).desc === "boolean"
  );
}

/**
 * Pure JSON→state adapter — the "shape adapter" the migration plan calls
 * for. Deliberately AT LEAST as permissive as v1's `readPersistedState`
 * (which only checked `Array.isArray(parsed?.sorting)`): every value v1
 * accepted, this accepts too (real entries are always
 * `{id: string, desc: boolean}` — nothing that passed v1's check fails this
 * one), plus per-element validation so a corrupt individual entry degrades
 * gracefully instead of round-tripping garbage into the sort comparator.
 */
export function adaptPersistedJson(raw: string | null): PersistedTableState | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const sortingRaw = (parsed as { sorting?: unknown }).sorting;
    const visibilityRaw = (parsed as { columnVisibility?: unknown }).columnVisibility;
    const density = (parsed as { density?: unknown }).density;
    return {
      ...(density === "compact" || density === "standard" ? { density } : {}),
      sorting: Array.isArray(sortingRaw) ? sortingRaw.filter(isSortDescriptor) : [],
      columnVisibility:
        visibilityRaw && typeof visibilityRaw === "object" && !Array.isArray(visibilityRaw)
          ? (visibilityRaw as Record<string, boolean>)
          : {},
    };
  } catch {
    return null;
  }
}

function resolveStorage(storage: StorageLike | undefined): StorageLike | undefined {
  if (storage) return storage;
  return typeof window === "undefined" ? undefined : window.localStorage;
}

/** Lazy useState-initializer friendly: synchronous, returns null on
 *  SSR/missing key/corrupt storage — same contract as v1. */
export function readPersistedState(
  persistKey: string | undefined,
  storage?: StorageLike
): PersistedTableState | null {
  const store = resolveStorage(storage);
  if (!persistKey || !store) return null;
  return adaptPersistedJson(store.getItem(persistedStateKey(persistKey)));
}

export function writePersistedState(
  persistKey: string,
  state: PersistedTableState,
  storage?: StorageLike
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(persistedStateKey(persistKey), JSON.stringify(state));
  } catch {
    // Storage full/blocked (private mode, quota) — persistence is a
    // nice-to-have, never worth crashing the table over. Same as v1.
  }
}
