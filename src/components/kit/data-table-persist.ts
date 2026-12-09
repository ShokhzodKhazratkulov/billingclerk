import type { SortingState, VisibilityState } from "@/components/kit/data-table/types";

// Shape persisted to localStorage under `bc.table.<persistKey>` — just the two
// bits of state a returning user actually wants restored (sort order + which
// columns they hid). Pagination/page-size intentionally excluded: a stale
// pageIndex against fresh data is more confusing than starting at page 0.
export interface PersistedTableState {
  sorting: SortingState;
  columnVisibility: VisibilityState;
}

export function persistedStateKey(persistKey: string): string {
  return `bc.table.${persistKey}`;
}

// Lazy useState initializer — runs once, synchronously, before first paint.
// Guards `typeof window` for SSR (no localStorage on the server) and wraps
// JSON.parse in try/catch so corrupt/foreign storage falls back to defaults
// instead of crashing the table.
export function readPersistedState(
  persistKey: string | undefined
): PersistedTableState | null {
  if (!persistKey || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(persistedStateKey(persistKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return {
      sorting: Array.isArray(parsed?.sorting) ? parsed.sorting : [],
      columnVisibility:
        parsed?.columnVisibility && typeof parsed.columnVisibility === "object"
          ? parsed.columnVisibility
          : {},
    };
  } catch {
    return null;
  }
}
