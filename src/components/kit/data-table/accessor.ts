/**
 * DataTable v2 — single accessor-resolution function, shared by sort.ts,
 * filter.ts, csv-export.ts and columns.tsx so "how do we read a column's raw
 * value off a row" has exactly one implementation (AGENTS.md "no logic
 * duplicated across files").
 */
import type { DataTableV2ColumnDef } from "./types";

export function columnId<T>(col: DataTableV2ColumnDef<T>): string {
  return col.id ?? (col.accessorKey as string | undefined) ?? "";
}

export function buildValueGetter<T>(
  columns: DataTableV2ColumnDef<T>[]
): (row: T, id: string) => unknown {
  const byId = new Map<string, DataTableV2ColumnDef<T>>();
  for (const col of columns) byId.set(columnId(col), col);
  return (row: T, id: string) => {
    const col = byId.get(id);
    if (!col) return undefined;
    if (col.accessorFn) return col.accessorFn(row);
    if (col.accessorKey) {
      return col.accessorKey.split(".").reduce<unknown>((value, segment) => {
        if (value == null || typeof value !== "object") return undefined;
        return (value as Record<string, unknown>)[segment];
      }, row);
    }
    return undefined;
  };
}
