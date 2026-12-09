/**
 * DataTable v2 global filter — antd `<Table>` has no built-in filter-fn
 * concept (parity item 9), so v2 pre-filters `dataSource` before it ever
 * reaches antd, exactly like it pre-sorts (sort.ts). Case-insensitive
 * substring match over EVERY column's raw value (not just visible columns —
 * v1's `row.getAllCells()` scanned every leaf cell regardless of
 * `columnVisibility`, so a hidden column still matched; this preserves that).
 */
export function applyGlobalFilter<T>(
  data: T[],
  columnIds: string[],
  getValue: (row: T, columnId: string) => unknown,
  query: string
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return data;
  return data.filter((row) =>
    columnIds.some((id) => String(getValue(row, id) ?? "").toLowerCase().includes(q))
  );
}
