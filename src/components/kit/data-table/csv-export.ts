/**
 * DataTable v2 CSV export — pure function, identical output to v1 for
 * identical input (parity item 7): filtered + SORTED rows (never
 * page-truncated), VISIBLE columns only, `meta.export` cents→dollars hooks
 * honored, same `csvEscape`/`exportFileName` helpers v1 used
 * (`@/lib/table-export`, already a zero-server-import pure module — reused,
 * not re-implemented, per AGENTS.md "one source of truth").
 */
import type * as React from "react";
import { csvEscape } from "@/lib/table-export";
import type { DataTableV2ColumnDef } from "./types";

export interface ExportColumn<T> {
  id: string;
  header: React.ReactNode | ((ctx: { column: { id: string } }) => React.ReactNode);
  meta?: DataTableV2ColumnDef<T>["meta"];
}

function headerLabel<T>(col: ExportColumn<T>): string {
  if (typeof col.header === "string") return col.header;
  return col.meta?.label ?? col.id;
}

/**
 * Builds the CSV string for the given (already filtered + sorted) rows and
 * VISIBLE columns, in column order. `getRawValue` supplies the fallback for
 * columns with no `meta.export` hook (mirrors v1's `row.getValue(col.id)` —
 * the accessor's raw value, not the rendered cell).
 */
export function buildCsv<T>(
  rows: T[],
  visibleColumns: ExportColumn<T>[],
  getRawValue: (row: T, columnId: string) => unknown
): string {
  const headerRow = visibleColumns.map((col) => csvEscape(headerLabel(col)));
  const bodyRows = rows.map((row) =>
    visibleColumns.map((col) => {
      const value = col.meta?.export ? col.meta.export(row) : getRawValue(row, col.id);
      return csvEscape(value == null ? "" : String(value));
    })
  );
  return [headerRow, ...bodyRows].map((line) => line.join(",")).join("\n");
}
