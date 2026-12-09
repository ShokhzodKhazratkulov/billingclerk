/**
 * DataTable v2 — public barrel. Import `{ DataTableV2 }` (or a consumer's
 * migration alias) plus the `DataTableV2ColumnDef<T>` type; the rest is
 * internal to the module.
 */
export { DataTableV2, DataTableV2 as DataTable } from "./core";
export { MoneyText } from "./money-text";
export type { ColumnDef } from "./types";
export type {
  DataTableV2ColumnDef,
  DataTableV2ColumnMeta,
  DataTableV2Props,
  SortDescriptor,
  SortingState,
  VisibilityState,
  PersistedTableState,
} from "./types";
