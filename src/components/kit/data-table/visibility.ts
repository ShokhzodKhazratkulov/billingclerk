import { columnId } from "./accessor";
import type { DataTableV2ColumnDef, VisibilityState } from "./types";

/**
 * Persisted visibility is user input, not an authority over the current
 * column contract. Columns marked non-hideable must remain visible even when
 * an older localStorage entry says otherwise.
 */
export function enforceRequiredColumns<T>(
  columns: DataTableV2ColumnDef<T>[],
  visibility: VisibilityState,
): VisibilityState {
  const hiddenRequired = columns
    .filter((column) => column.enableHiding === false)
    .map(columnId)
    .filter((id) => visibility[id] === false);

  if (hiddenRequired.length === 0) return visibility;

  const next = { ...visibility };
  for (const id of hiddenRequired) delete next[id];
  return next;
}
