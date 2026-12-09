/**
 * DataTable v2 (antd-migration-plan §1/BD-9) — shared types.
 *
 * The column-def shape below is a deliberate subset of TanStack's
 * `ColumnDef<T>` (the type the CURRENT `@/components/kit/data-table` exposes):
 * `id` / `accessorKey` / `header` / `cell({ row })` / `enableSorting` /
 * `enableHiding` / `meta.{className,cellClassName,label,export,
 * mobilePriority,mobileHidden}` are byte-identical field names and semantics,
 * so a consumer's existing ColumnDef array is a MECHANICAL translation (swap
 * the import, drop the TanStack-only generic parameter) rather than a
 * rewrite. See jobs/page.tsx + expiring-documents-table.tsx for the shapes
 * this was measured against.
 *
 * ZERO SERVER IMPORTS (C-8): pure types only.
 */
import type * as React from "react";

/** Sort direction for one column. Byte-identical shape to TanStack's
 *  `ColumnSort` (`{ id: string; desc: boolean }`) — this is what makes the
 *  persistence-compat fixtures in persist.test.ts pass without a shape
 *  translation. */
export interface SortDescriptor {
  id: string;
  desc: boolean;
}

/** Byte-identical shape to TanStack's `SortingState` (`ColumnSort[]`). */
export type SortingState = SortDescriptor[];

/** Byte-identical shape to TanStack's `VisibilityState`
 *  (`Record<string, boolean>`, `false` = hidden). */
export type VisibilityState = Record<string, boolean>;

/** Selection state — a set of stable row ids (via `getRowId`), NOT an
 *  index-keyed map (which corrupts across sort/filter/page — same rule the
 *  v1 primitive documents on `enableRowSelection`). */
export type RowSelectionState = Record<string, boolean>;

export interface DataTableV2ColumnMeta<T> {
  /** Extra classes on the header cell. */
  className?: string;
  /** Extra classes on each body cell. */
  cellClassName?: string;
  /** CSV export header label (falls back to the string header). */
  label?: string;
  /** CSV export value extractor (e.g. cents → dollars) for this column. */
  export?: (original: T) => unknown;
  /** Mobile card ordering — lower sorts first; unset sorts last. */
  mobilePriority?: number;
  /** Hide this column entirely in the mobile card. */
  mobileHidden?: boolean;
  /** Explicit pixel width. REQUIRED by antd Table law (parity item 13,
   *  ANTD-MIGRATION-PLAN §BD-9): `scroll.x` must be the numeric SUM of
   *  visible column widths, never `'max-content'`. A column that omits this
   *  falls back to `DEFAULT_COLUMN_WIDTH` (columns.tsx) so the sum is always
   *  computable. */
  width?: number;
  /** Keep a core identifier visible during horizontal scrolling. */
  fixed?: "left" | "right";
}

export interface DataTableV2CellContext<T> {
  row: { original: T };
  /** The column's raw accessed value (accessorKey lookup / accessorFn
   *  result) — mirrors TanStack's `cell.getValue()`. */
  getValue: () => unknown;
}

export interface DataTableV2HeaderContext {
  column: { id: string };
}

export interface DataTableV2ColumnDef<T> {
  /** Explicit column id. Required when there's no accessorKey (action
   *  columns, injected selection column). Falls back to accessorKey. */
  id?: string;
  /** Direct or dotted object path (TanStack supported both at the old seam). */
  accessorKey?: Extract<keyof T, string> | `${string}.${string}`;
  /** Computed-value accessor for columns with no direct field (e.g. a
   *  derived sort key). Sorting/filtering/export read through this when
   *  present, same as accessorKey. */
  accessorFn?: (row: T) => unknown;
  header?: React.ReactNode | ((ctx: DataTableV2HeaderContext) => React.ReactNode);
  cell?: (ctx: DataTableV2CellContext<T>) => React.ReactNode;
  /** Defaults true when an accessor exists (matching TanStack). Columns with
   *  only `id` + `cell` are action/display columns and are non-sortable unless
   *  they provide an accessor; explicitly false always disables sorting. */
  enableSorting?: boolean;
  /** First click direction. Mirrors TanStack's `sortDescFirst` so migrated
   * money/date columns keep their established most-relevant-first behavior. */
  sortDescFirst?: boolean;
  /** Default true; explicitly false removes the column from the chooser
   *  (`showColumnToggle`) — same as TanStack's `enableHiding: false`. */
  enableHiding?: boolean;
  /** Custom comparator, e.g. for a column whose sort key differs from its
   *  display value. Receives the two ORIGINAL rows. */
  sortingFn?: (a: { original: T }, b: { original: T }) => number;
  meta?: DataTableV2ColumnMeta<T>;
}

/** Migration-compatible name. The second generic existed on TanStack's
 * ColumnDef but was never part of BillingClerk's public behavior; retaining
 * it here keeps family conversions mechanical while removing the dependency. */
export type ColumnDef<T, TValue = unknown> = DataTableV2ColumnDef<T> & {
  /** Type-only compatibility channel for legacy two-parameter declarations. */
  readonly __valueType?: TValue;
};

export type TableDensity = "standard" | "compact";

export interface PersistedTableState {
  density?: TableDensity;
  sorting: SortingState;
  columnVisibility: VisibilityState;
}

/** Minimal storage interface — `window.localStorage` satisfies it, and a
 *  plain in-memory object satisfies it in tests (no jsdom in this repo). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface DataTableV2Props<T> {
  columns: DataTableV2ColumnDef<T>[];
  data: T[];
  initialSort?: SortingState;
  pageSize?: number;
  globalFilter?: string;
  onRowClick?: (row: T) => void;
  emptyState?: React.ReactNode;
  rowClassName?: string | ((row: T) => string);
  /** Sub-row content, rendered via antd `expandable` (always-open, no
   *  toggle chevron — matches v1's "always render" behavior). Virtualization
   *  is skipped whenever this is set (variable-height rows break fixed-size
   *  windowing — same rule as v1). */
  renderSubRow?: (row: { original: T }) => React.ReactNode;
  showPageSize?: boolean;
  pageSizeOptions?: number[];
  showColumnToggle?: boolean;
  initialColumnVisibility?: VisibilityState;
  /** Persists sorting + column-visibility to `localStorage["bc.table.<key>"]`
   *  — SAME key + SAME JSON shape as v1 (persist.ts). */
  persistKey?: string;
  showExport?: boolean;
  /** Optional workspace-owned mount point for tools beside existing filters. */
  toolbarTargetId?: string;
  containerClassName?: string;
  /** Controlled-sort escape hatch (dispatch's per-tab default-sort reset).
   *  Mutually exclusive with `persistKey`, same as v1. */
  sorting?: SortingState;
  onSortingChange?: React.Dispatch<React.SetStateAction<SortingState>>;
  enableRowSelection?: boolean;
  /** Stable identity is mandatory: Ant Table no longer supports its legacy
   * index fallback, and position-based keys break across sort/pagination. */
  getRowId: (row: T) => string;
  bulkActions?: (selected: T[], clear: () => void) => React.ReactNode;
  showSearch?: boolean;
  searchPlaceholder?: string;
  /** Opt-in click-hold horizontal pan on the table scroll container. */
  enablePan?: boolean;
  /** Parity item 11: internal loading skeleton (in place of v1's convention
   *  of the CONSUMER swapping in `<TableSkeleton>` before mounting the
   *  table at all). Optional — omitting it keeps v1's external-gate pattern
   *  working unchanged. */
  isLoading?: boolean;
  /** Parity item 11: internal error state (antd Empty, in-table). Optional,
   *  same reasoning as `isLoading`. */
  error?: string | null;
  onRetry?: () => void;
}
