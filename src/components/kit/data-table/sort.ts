/**
 * DataTable v2 sorting — pure functions, no antd/React import so the whole
 * module is unit-testable in node-env vitest. antd's own `<Table sorter>`
 * chrome is NOT used (see columns.tsx); v2 pre-sorts `dataSource` itself and
 * draws its own caret/priority-badge/aria-sort header, mirroring v1's
 * click-to-toggle + shift-click-to-multi-sort UI (parity item 1) and keeping
 * `SortingState` in the exact TanStack-compatible shape persist.ts needs.
 */
import type { SortDescriptor, SortingState } from "./types";

/**
 * 3-way per-column cycle: unsorted → ascending → descending → unsorted
 * (matches TanStack's default `enableSortingRemoval` behavior, which v1
 * relies on). `multi` (shift-click) keeps every OTHER column's entry in
 * place and only touches this column's slot — a fresh column is appended at
 * the end (lowest priority); a non-multi click replaces the whole array with
 * just this column.
 */
export function toggleSorting(
  current: SortingState,
  columnId: string,
  multi: boolean,
  sortDescFirst = false
): SortingState {
  const existingIndex = current.findIndex((s) => s.id === columnId);
  const existing = existingIndex >= 0 ? current[existingIndex] : undefined;
  const next: SortDescriptor | null = !existing
    ? { id: columnId, desc: sortDescFirst }
    : existing.desc === sortDescFirst
      ? { id: columnId, desc: !sortDescFirst }
      : null;

  if (!multi) {
    return next ? [next] : [];
  }

  if (existingIndex >= 0) {
    if (!next) return current.filter((s) => s.id !== columnId);
    const copy = current.slice();
    copy[existingIndex] = next;
    return copy;
  }
  return next ? [...current, next] : current;
}

export function ariaSortFor(
  sorting: SortingState,
  columnId: string,
  sortable: boolean
): "ascending" | "descending" | "none" | undefined {
  if (!sortable) return undefined;
  const found = sorting.find((s) => s.id === columnId);
  if (!found) return "none";
  return found.desc ? "descending" : "ascending";
}

/** 1-based priority for the multi-sort badge; null when the column isn't
 *  sorted (caller additionally gates the badge on `sorting.length > 1`,
 *  same as v1). */
export function sortPriority(sorting: SortingState, columnId: string): number | null {
  const idx = sorting.findIndex((s) => s.id === columnId);
  return idx >= 0 ? idx + 1 : null;
}

function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  return String(a).localeCompare(String(b));
}

/**
 * Stable multi-key sort over the ORIGINAL rows. `getValue` reads a column's
 * raw value (accessorKey/accessorFn lookup, see columns.tsx); a column can
 * instead supply a full custom comparator in `comparators[columnId]`, which
 * wins over the generic value comparator when present.
 */
export function applySorting<T>(
  data: T[],
  sorting: SortingState,
  getValue: (row: T, columnId: string) => unknown,
  comparators?: Record<string, (a: T, b: T) => number>
): T[] {
  if (sorting.length === 0) return data;
  return data.slice().sort((a, b) => {
    for (const s of sorting) {
      const custom = comparators?.[s.id];
      const cmp = custom ? custom(a, b) : compareValues(getValue(a, s.id), getValue(b, s.id));
      if (cmp !== 0) return s.desc ? -cmp : cmp;
    }
    return 0;
  });
}
