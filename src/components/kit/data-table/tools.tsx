"use client";

import { Segmented } from "antd";
import { DownloadSimple } from "@/components/kit/icons";
import { KitButton } from "@/components/kit/button";
import { ColumnChooser } from "./chooser";
import type { DataTableV2ColumnDef, TableDensity, VisibilityState } from "./types";

/** Workspace controls stay above records; pagination stays below them. */
export function TableTools<T>({ columns, visibility, onToggle, showColumns, showExport, onExport, density, onDensityChange, embedded = false }: {
  embedded?: boolean;
  columns: DataTableV2ColumnDef<T>[];
  visibility: VisibilityState;
  onToggle: (id: string) => void;
  showColumns: boolean;
  showExport: boolean;
  onExport: () => void;
  density: TableDensity;
  onDensityChange: (value: TableDensity) => void;
}) {
  return (
    <div aria-label="Table controls" className={`flex min-w-0 flex-wrap items-center justify-end gap-2 ${embedded ? "" : "border-b bg-card px-3 py-2"}`}>
      <Segmented<TableDensity> size="small" aria-label="Row density" value={density} onChange={onDensityChange}
        options={[{ value: "standard", label: "Standard" }, { value: "compact", label: "Compact" }]} />
      {showColumns && <ColumnChooser columns={columns} visibility={visibility} onToggle={onToggle} />}
      {showExport && <KitButton size="sm" variant="outline" aria-label="Export table as CSV" onClick={onExport}>
        <DownloadSimple aria-hidden="true" /> Export
      </KitButton>}
    </div>
  );
}
