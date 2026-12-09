"use client";

/**
 * DataTable v2 — antd `<Table>`-backed rebuild of `@/components/kit/data-table`
 * (ANTD-MIGRATION-PLAN §BD-9, founder ruling §8.1). Props mirror v1's as
 * closely as achievable (types.ts) so a consumer migrates by import swap +
 * mechanical column translation. See the module's parity-contract report for
 * the PASS/GAP table.
 *
 * antd Table laws honored (parity item 13):
 *  - `scroll.x` is always the numeric SUM of visible column widths
 *    (columns.tsx `sumColumnWidths`) — never `'max-content'`.
 *  - `tableLayout="fixed"` always.
 *  - `pagination` is always explicit (`false` — v2 keeps v1's own
 *    Prev/Next + "X–Y of N" chrome instead of antd's page-number bar), so
 *    antd's default pageSize-10 silent-truncation trap (C-15) never applies.
 *
 * Sorting + global filter are NOT antd's built-in `sorter`/native filter —
 * v2 pre-sorts/pre-filters `dataSource` itself (sort.ts / filter.ts) so the
 * `SortingState` shape stays TanStack-compatible for persistence (persist.ts)
 * and the custom caret/priority-badge/aria-sort header (columns.tsx) exactly
 * mirrors v1's UI.
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { Table, Empty, Skeleton } from "antd";
import type { ColumnsType, TableRef } from "antd/es/table";
import { X } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { useIsBelow } from "@/lib/hooks/use-media-query";
import { useDragScroll } from "@/lib/hooks/use-drag-scroll";
import { exportFileName } from "@/lib/table-export";
import { buildValueGetter, columnId } from "./accessor";
import { applySorting, toggleSorting } from "./sort";
import { applyGlobalFilter } from "./filter";
import {
  ALL_PAGE_SIZE,
  DEFAULT_PAGE_SIZE_OPTIONS,
  VIRTUALIZE_THRESHOLD,
  computeMobileClamp,
  computePageReset,
  computeRange,
  effectivePageSize,
} from "./pagination";
import { readPersistedState, writePersistedState } from "./persist";
import { translateColumns, sumColumnWidths, buildSelectionColumn } from "./columns";
import { ControlsBar } from "./controls";
import { TableTools } from "./tools";
import { MobileCards } from "./mobile-cards";
import { buildCsv } from "./csv-export";
import { isDataTableInteractiveTarget } from "./interaction";
import { useAccessibleTableScrollRegion } from "./scroll-region";
import { enforceRequiredColumns } from "./visibility";
import type { DataTableV2ColumnDef, DataTableV2Props, SortingState, VisibilityState, TableDensity } from "./types";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
// ResizeObserver fallback/non-virtualized cap, matching v1's common max-h-[70vh].
const DEFAULT_BODY_HEIGHT_PX = 560;

export function DataTableV2<T>({
  columns,
  data,
  initialSort = [],
  pageSize = 25,
  globalFilter,
  onRowClick,
  emptyState,
  rowClassName,
  renderSubRow,
  showPageSize = true,
  pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
  showColumnToggle = true,
  initialColumnVisibility,
  persistKey,
  showExport = true,
  toolbarTargetId,
  containerClassName,
  sorting: controlledSorting,
  onSortingChange: controlledOnSortingChange,
  enableRowSelection = false,
  getRowId,
  bulkActions,
  showSearch = false,
  searchPlaceholder = "Search…",
  enablePan = false,
  isLoading = false,
  error = null,
  onRetry,
}: DataTableV2Props<T>) {
  const [internalSorting, setInternalSorting] = React.useState<SortingState>(
    () => readPersistedState(persistKey)?.sorting ?? initialSort
  );
  const isControlledSort = controlledSorting !== undefined && controlledOnSortingChange !== undefined;
  const sorting = isControlledSort ? controlledSorting : internalSorting;
  const setSorting = isControlledSort ? controlledOnSortingChange : setInternalSorting;

  const [columnVisibility, setColumnVisibility] = React.useState<VisibilityState>(
    () =>
      enforceRequiredColumns(
        columns,
        readPersistedState(persistKey)?.columnVisibility ?? initialColumnVisibility ?? {},
      )
  );
  const [density, setDensity] = React.useState<TableDensity>(
    () => readPersistedState(persistKey)?.density ?? "standard"
  );
  const [pageIndex, setPageIndex] = React.useState(0);
  const [pageSizeState, setPageSizeState] = React.useState(pageSize);
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());
  const [internalGlobalFilter, setInternalGlobalFilter] = React.useState("");
  const effectiveGlobalFilter = globalFilter ?? (showSearch ? internalGlobalFilter : "");
  // Write-back on change — same debounce-by-effect shape as v1 (one write
  // per settled paint, inert when persistKey is absent or sort is controlled).
  React.useEffect(() => {
    if (!persistKey) return;
    writePersistedState(persistKey, { sorting, columnVisibility, density });
  }, [persistKey, sorting, columnVisibility, density]);

  const getValue = React.useMemo(() => buildValueGetter(columns), [columns]);
  const allColumnIds = React.useMemo(() => columns.map((c) => columnId(c)), [columns]);
  const comparators = React.useMemo(() => {
    const map: Record<string, (a: T, b: T) => number> = {};
    for (const c of columns) {
      if (c.sortingFn) {
        map[columnId(c)] = (a, b) =>
          c.sortingFn?.({ original: a }, { original: b }) ?? 0;
      }
    }
    return map;
  }, [columns]);

  const filtered = React.useMemo(
    () => applyGlobalFilter(data, allColumnIds, getValue, effectiveGlobalFilter),
    [data, allColumnIds, getValue, effectiveGlobalFilter]
  );
  const sorted = React.useMemo(
    () => applySorting(filtered, sorting, getValue, comparators),
    [filtered, sorting, getValue, comparators]
  );
  const totalRows = sorted.length;
  const isMobile = useIsBelow("sm");
  // Apply the mobile clamp during render as well as persisting it below. This
  // prevents one transient render of thousands of unvirtualized cards while
  // the viewport-change effect is still waiting to run.
  const renderedPageSize =
    isMobile && pageSizeState >= ALL_PAGE_SIZE ? 100 : pageSizeState;
  const paginationPageSize = effectivePageSize(renderedPageSize, totalRows);

  // Page-reset-on-shrink (parity item 11).
  React.useEffect(() => {
    const reset = computePageReset(pageIndex, paginationPageSize, totalRows);
    if (reset !== null) setPageIndex(reset);
  }, [pageIndex, paginationPageSize, totalRows]);

  // Mobile page-size clamp (the card fork is un-virtualized).
  React.useEffect(() => {
    const clamp = computeMobileClamp(isMobile, pageSizeState);
    if (clamp !== null) setPageSizeState(clamp);
  }, [isMobile, pageSizeState]);

  const pageRows = sorted.slice(
    pageIndex * paginationPageSize,
    (pageIndex + 1) * paginationPageSize
  );
  const { firstRow, lastRow } = computeRange(
    pageIndex,
    paginationPageSize,
    totalRows
  );

  const rowKeyFn = React.useCallback((row: T): string => getRowId(row), [getRowId]);
  const pageRowIds = React.useMemo(
    () => pageRows.map(rowKeyFn),
    [pageRows, rowKeyFn]
  );

  const sortDescFirstById = React.useMemo(
    () =>
      new Map(
        columns.map((column) => [columnId(column), column.sortDescFirst === true])
      ),
    [columns]
  );
  const onToggleSort = React.useCallback(
    (id: string, multi: boolean) =>
      setSorting((prev) =>
        toggleSorting(prev, id, multi, sortDescFirstById.get(id) ?? false)
      ),
    [setSorting, sortDescFirstById]
  );

  const onToggleColumn = React.useCallback((id: string) => {
    setColumnVisibility((prev) => ({ ...prev, [id]: prev[id] === false }));
  }, []);
  const onToggleRowSelection = React.useCallback((id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const onToggleAllSelection = React.useCallback((ids: string[], checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const translated = React.useMemo(
    () =>
      translateColumns(columns, {
        sorting,
        onToggleSort,
        visibility: columnVisibility,
        getValue,
      }),
    [columns, sorting, onToggleSort, columnVisibility, getValue]
  );

  const antdColumns: ColumnsType<T> = React.useMemo(() => {
    if (!enableRowSelection) return translated;
    return [
      buildSelectionColumn<T>({
        pageRowIds,
        selectedIds,
        onToggleAll: onToggleAllSelection,
        onToggleRow: onToggleRowSelection,
        getRowId,
      }),
      ...translated,
    ];
  }, [translated, enableRowSelection, getRowId, pageRowIds, selectedIds, onToggleAllSelection, onToggleRowSelection]);

  const scrollX = React.useMemo(() => sumColumnWidths(antdColumns), [antdColumns]);
  // Row virtualization (parity item 5): antd `virtual` requires a NUMERIC
  // `scroll.y`, measured off the bounding container via ResizeObserver
  // (mytrux DL-45 pattern) rather than guessed — falls back to
  // DEFAULT_BODY_HEIGHT_PX until the first measurement lands. Skipped
  // whenever sub-rows are present (variable-height rows break fixed-size
  // windowing — same rule v1 documents) or the container opts out of being
  // the scroller (`containerClassName` includes "max-h-none").
  const containerIsScroller = !containerClassName?.includes("max-h-none");
  const virtualize = pageRows.length > VIRTUALIZE_THRESHOLD && !renderSubRow && containerIsScroller;
  const containerRef = React.useRef<HTMLDivElement>(null);
  const tableRef = React.useRef<TableRef>(null);
  useAccessibleTableScrollRegion(tableRef);
  useDragScroll(containerRef, enablePan && !isMobile);
  const [measuredHeight, setMeasuredHeight] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (!virtualize || typeof ResizeObserver === "undefined") return;
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h && h > 0) setMeasuredHeight(Math.round(h));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [virtualize]);

  const handleExport = React.useCallback(() => {
    const visibleCols = columns.filter((c) => columnVisibility[columnId(c)] !== false);
    const csv = buildCsv(sorted, visibleCols.map((c) => ({ id: columnId(c), header: c.header, meta: c.meta })), getValue);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportFileName(persistKey);
    a.click();
    URL.revokeObjectURL(url);
  }, [columns, columnVisibility, sorted, getValue, persistKey]);

  const selectedRows = React.useMemo(() => {
    if (!enableRowSelection || selectedIds.size === 0) return [];
    return data.filter((row) => selectedIds.has(getRowId(row)));
  }, [enableRowSelection, getRowId, selectedIds, data]);

  function computeRowClass(row: T, index: number): string {
    const extraClass = typeof rowClassName === "function" ? rowClassName(row) : rowClassName;
    return cn(
      // Zebra (parity item 12, BD-19): 0-based index 1,3,5… mirrors CSS
      // `nth-child(even)` (1-based) exactly. Companion rule in globals.css.
      index % 2 === 1 && "bc-dtv2-zebra",
      // Pointer activation remains a convenience; keyboard activation lives on
      // the real named action in the primary cell so AT never hears a table row
      // pretending to be a button.
      onRowClick && "cursor-pointer",
      extraClass
    );
  }

  const [toolbarTarget, setToolbarTarget] = React.useState<HTMLElement | null>(null);
  React.useEffect(() => {
    // The parent owns the mount point; keep server render and hydration equal.
    setToolbarTarget(toolbarTargetId ? document.getElementById(toolbarTargetId) : null);
  }, [toolbarTargetId]);
  const tableTools = <TableTools embedded={!!toolbarTarget} columns={columns} visibility={columnVisibility} onToggle={onToggleColumn} showColumns={showColumnToggle} showExport={showExport} onExport={handleExport} density={density} onDensityChange={setDensity} />;
  const tools = toolbarTarget ? createPortal(tableTools, toolbarTarget) : tableTools;

  const sortableColumnDefs: DataTableV2ColumnDef<T>[] = columns;

  if (isMobile) {
    return (
      <div className="relative" data-slot="data-table" data-density={density}>
        {tools}
        {showSearch && globalFilter === undefined && (
          <SearchBox value={internalGlobalFilter} onChange={setInternalGlobalFilter} placeholder={searchPlaceholder} />
        )}
        {isLoading ? (
          <SkeletonRows count={6} />
        ) : error ? (
          <ErrorState message={error} onRetry={onRetry} />
        ) : (
          <MobileCards
            rows={pageRows}
            columns={sortableColumnDefs}
            getValue={getValue}
            getRowId={getRowId}
            onRowClick={onRowClick}
            rowClassName={rowClassName}
            sorting={sorting}
            onSortingChange={setSorting}
            emptyState={emptyState}
            selectedIds={enableRowSelection ? selectedIds : undefined}
            onToggleRow={enableRowSelection ? onToggleRowSelection : undefined}
            renderSubRow={renderSubRow}
            columnVisibility={columnVisibility}
          />
        )}
        <ControlsBar
          firstRow={firstRow}
          lastRow={lastRow}
          totalRows={totalRows}
          showPageSize={showPageSize}
          pageSizeOptions={pageSizeOptions}
          pageSize={renderedPageSize}
          paginationPageSize={paginationPageSize}
          onPageSizeChange={(n) => {
            setPageSizeState(n);
            setPageIndex(0);
          }}
          pageIndex={pageIndex}
          onPageIndexChange={setPageIndex}
          isMobile={isMobile}
        />
        <BulkBar enableRowSelection={enableRowSelection} selectedRows={selectedRows} bulkActions={bulkActions} onClear={() => setSelectedIds(new Set())} />
      </div>
    );
  }

  const subRows = renderSubRow
    ? pageRows
        .map((record, index) => ({
          key: pageRowIds[index],
          content: renderSubRow({ original: record }),
        }))
        .filter(
          (entry): entry is { key: string; content: Exclude<React.ReactNode, null | undefined | false> } =>
            entry.key !== undefined && entry.content != null && entry.content !== false
        )
    : [];
  const subRowContent = new Map(subRows.map((entry) => [entry.key, entry.content]));
  const expandable = renderSubRow
    ? {
        expandedRowRender: (_record: T, index: number) =>
          subRowContent.get(pageRowIds[index] ?? "") ?? null,
        expandedRowKeys: subRows.map((entry) => entry.key),
        showExpandColumn: false,
        expandIcon: () => null,
      }
    : undefined;

  return (
    <div className="relative" data-slot="data-table" data-density={density}>
        {tools}
      {showSearch && globalFilter === undefined && (
        <SearchBox value={internalGlobalFilter} onChange={setInternalGlobalFilter} placeholder={searchPlaceholder} />
      )}
      <div
        ref={containerRef}
        data-slot="table-container"
        aria-busy={isLoading || undefined}
        className={cn(containerIsScroller && !virtualize && "overflow-auto", containerClassName)}
        style={containerIsScroller ? { maxHeight: DEFAULT_BODY_HEIGHT_PX } : undefined}
      >
        {isLoading ? (
          <SkeletonRows count={8} />
        ) : error ? (
          <ErrorState message={error} onRetry={onRetry} />
        ) : (
          <Table<T>
            ref={tableRef}
            columns={antdColumns}
            dataSource={pageRows}
            rowKey={rowKeyFn}
            pagination={false}
            tableLayout="fixed"
            virtual={virtualize}
            sticky={!virtualize && containerIsScroller}
            scroll={{ x: scrollX, y: virtualize ? (measuredHeight ?? DEFAULT_BODY_HEIGHT_PX) : undefined }}
            expandable={expandable}
            locale={{
              emptyText: emptyState ?? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No records." />,
            }}
            onRow={(record, index) => ({
              className: computeRowClass(record, index ?? 0),
              onClick: onRowClick
                ? (e: React.MouseEvent) => {
                    if (!isDataTableInteractiveTarget(e.target)) onRowClick(record);
                  }
                : undefined,
            })}
          />
        )}
      </div>
      <ControlsBar
        firstRow={firstRow}
        lastRow={lastRow}
        totalRows={totalRows}
        showPageSize={showPageSize}
        pageSizeOptions={pageSizeOptions}
        pageSize={renderedPageSize}
        paginationPageSize={paginationPageSize}
        onPageSizeChange={(n) => {
          setPageSizeState(n);
          setPageIndex(0);
        }}
        pageIndex={pageIndex}
        onPageIndexChange={setPageIndex}
        isMobile={false}
      />
      <BulkBar enableRowSelection={enableRowSelection} selectedRows={selectedRows} bulkActions={bulkActions} onClear={() => setSelectedIds(new Set())} />
    </div>
  );
}

function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <div className="border-b px-6 py-3">
      <Input
        type="search"
        uiSize="sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-8 w-full max-w-xs rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none transition-all placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
      />
    </div>
  );
}

function SkeletonRows({ count }: { count: number }) {
  return (
    <div className="space-y-3 p-4" role="status" aria-label="Loading rows">
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} active title={false} paragraph={{ rows: 1, width: "100%" }} />
      ))}
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="py-16 text-center" role="alert">
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={message} />
      {onRetry && (
        <KitButton size="sm" variant="outline" className="mt-3" onClick={onRetry}>
          Retry
        </KitButton>
      )}
    </div>
  );
}


function BulkBar<T>({
  enableRowSelection,
  selectedRows,
  bulkActions,
  onClear,
}: {
  enableRowSelection: boolean;
  selectedRows: T[];
  bulkActions?: (selected: T[], clear: () => void) => React.ReactNode;
  onClear: () => void;
}) {
  if (!enableRowSelection || selectedRows.length === 0) return null;
  return (
    <div
      className="sticky bottom-0 z-20 flex items-center justify-between gap-3 border-t bg-background/95 px-6 py-3 shadow-[0_-2px_8px_-4px_rgba(0,0,0,0.1)] backdrop-blur"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2 text-sm">
        <KitButton
          variant="ghost"
          size="icon-sm"
          aria-label="Clear selection"
          onClick={onClear}
          className="min-w-0"
        >
          <X weight="bold" aria-hidden="true" />
        </KitButton>
        <span className="font-medium tabular-nums">{selectedRows.length} selected</span>
      </div>
      {bulkActions && <div className="flex items-center gap-2">{bulkActions(selectedRows, onClear)}</div>}
    </div>
  );
}
