"use client";

import type { Dispatch, SetStateAction } from "react";
import { ChartBar } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { EmptyState } from "@/components/empty-state";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  DateRange,
  FieldGroup,
  StatusChips,
} from "@/components/reports/report-builder-controls";
import { INVOICE_STATUSES } from "@/lib/invoice-status";
import {
  FIELD_GROUPS,
  SUMMARY_DIM_LABELS,
  SUMMARY_DIMS,
  displayedSummaryDims,
  type ReportField,
  type ReportRow,
  type SummaryDim,
  type SummaryGroup,
} from "@/lib/report-fields";
import {
  EMPTY_FILTERS,
  LOAD_STATUSES,
  NONE_DIM,
  type FilterState,
  type SummaryResponse,
} from "./report-page-config";

interface ReportModeCardProps {
  mode: "rows" | "summary";
  primaryDim: SummaryDim;
  secondaryDim: SummaryDim | "";
  onModeChange: (mode: "rows" | "summary") => void;
  onPrimaryDimChange: (dimension: SummaryDim) => void;
  onSecondaryDimChange: (dimension: SummaryDim | "") => void;
}

export function ReportModeCard({
  mode,
  primaryDim,
  secondaryDim,
  onModeChange,
  onPrimaryDimChange,
  onSecondaryDimChange,
}: ReportModeCardProps) {
  return (
    <Card className="p-4 gap-3">
      <div className="flex items-center gap-4 flex-wrap">
        <div className="inline-flex rounded-lg border p-0.5" role="tablist" aria-label="Report mode">
          {(["rows", "summary"] as const).map((nextMode) => (
            <Button
              key={nextMode}
              role="tab"
              aria-selected={mode === nextMode}
              onClick={() => onModeChange(nextMode)}
              variant={mode === nextMode ? "default" : "ghost"}
              className="h-8 px-4 text-sm capitalize"
            >
              {nextMode === "rows" ? "Rows" : "Summary"}
            </Button>
          ))}
        </div>

        {mode === "summary" && (
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2 text-sm">
              <span className="text-xs font-medium text-muted-foreground">Group by</span>
              <Select
                value={primaryDim}
                onValueChange={(value) => onPrimaryDimChange(value as SummaryDim)}
              >
                <SelectTrigger className="h-8 w-40 text-sm" aria-label="Primary group-by dimension">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SUMMARY_DIMS.map((dimension) => (
                    <SelectItem key={dimension} value={dimension}>
                      {SUMMARY_DIM_LABELS[dimension]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <span className="text-xs font-medium text-muted-foreground">then</span>
              <Select
                value={secondaryDim || NONE_DIM}
                onValueChange={(value) =>
                  onSecondaryDimChange(value === NONE_DIM ? "" : (value as SummaryDim))
                }
              >
                <SelectTrigger className="h-8 w-40 text-sm" aria-label="Secondary group-by dimension">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_DIM}>(none)</SelectItem>
                  {SUMMARY_DIMS.filter((dimension) => dimension !== primaryDim).map((dimension) => (
                    <SelectItem key={dimension} value={dimension}>
                      {SUMMARY_DIM_LABELS[dimension]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
        {mode === "summary" && (
          <p className="text-xs text-muted-foreground">
            Summary money covers direct Loads only. Use Trip performance for Trip pay and contribution.
          </p>
        )}
      </div>
      {mode === "summary" && (
        <p className="text-xs text-muted-foreground">
          Sums gross, carrier pay, and contribution over direct Loads. Month = delivery
          date (creation date when missing). Filters below still apply.
        </p>
      )}
    </Card>
  );
}

interface ReportBuilderProps {
  selected: Set<string>;
  filters: FilterState;
  drivers: readonly { id: string; name: string }[];
  filtersActive: boolean;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onToggleField: (key: string) => void;
  onToggleGroup: (fields: ReportField[], on: boolean) => void;
  onToggleStatus: (kind: "status" | "invoiceStatus", value: string) => void;
  onFiltersChange: Dispatch<SetStateAction<FilterState>>;
}

export function ReportBuilder({
  selected,
  filters,
  drivers,
  filtersActive,
  onSelectAll,
  onDeselectAll,
  onToggleField,
  onToggleGroup,
  onToggleStatus,
  onFiltersChange,
}: ReportBuilderProps) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <Card className="lg:col-span-2 p-5 gap-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Fields</h3>
          <div className="flex items-center gap-3 text-xs">
            <Button
              onClick={onSelectAll}
              variant="ghost"
              className="h-auto p-0 text-xs text-primary hover:bg-transparent hover:underline"
            >
              Select all
            </Button>
            <span className="text-muted-foreground/40">·</span>
            <Button
              onClick={onDeselectAll}
              variant="ghost"
              className="h-auto p-0 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground hover:underline"
            >
              Deselect all
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-5">
          {FIELD_GROUPS.map(({ group, fields }) => {
            const allOn = fields.every((field) => selected.has(field.key));
            return (
              <FieldGroup
                key={group}
                title={group}
                fields={fields}
                selected={selected}
                allOn={allOn}
                onToggleField={onToggleField}
                onToggleGroup={() => onToggleGroup(fields, !allOn)}
              />
            );
          })}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Trip totals repeat on each child Load row. Include Trip number when exporting Trip pay or contribution so the Trip grain stays visible.
        </p>
      </Card>

      <Card className="p-5 gap-4">
        <h3 className="text-sm font-semibold">Filters</h3>
        <DateRange
          label="Created"
          from={filters.createdFrom}
          to={filters.createdTo}
          onFrom={(value) => onFiltersChange((current) => ({ ...current, createdFrom: value }))}
          onTo={(value) => onFiltersChange((current) => ({ ...current, createdTo: value }))}
        />
        <DateRange
          label="Delivered"
          from={filters.deliveredFrom}
          to={filters.deliveredTo}
          onFrom={(value) => onFiltersChange((current) => ({ ...current, deliveredFrom: value }))}
          onTo={(value) => onFiltersChange((current) => ({ ...current, deliveredTo: value }))}
        />
        <StatusChips
          label="Load status"
          options={LOAD_STATUSES}
          selected={filters.status}
          onToggle={(value) => onToggleStatus("status", value)}
        />
        <StatusChips
          label="Invoice status"
          options={INVOICE_STATUSES}
          selected={filters.invoiceStatus}
          onToggle={(value) => onToggleStatus("invoiceStatus", value)}
        />
        <div className="space-y-1.5">
          <span id="report-driver-filter-label" className="block text-xs font-medium text-muted-foreground">
            Driver
          </span>
          <Select
            value={filters.driverId || "__all__"}
            onValueChange={(value) =>
              onFiltersChange((current) => ({
                ...current,
                driverId: value === "__all__" ? "" : value,
              }))
            }
          >
            <SelectTrigger
              className="w-full h-9 text-sm"
              aria-labelledby="report-driver-filter-label"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All drivers</SelectItem>
              {drivers.map((driver) => (
                <SelectItem key={driver.id} value={driver.id}>
                  {driver.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {filtersActive && (
          <Button
            onClick={() => onFiltersChange(EMPTY_FILTERS)}
            variant="ghost"
            className="h-auto self-start p-0 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground hover:underline"
          >
            Clear filters
          </Button>
        )}
      </Card>
    </div>
  );
}

interface ReportActionBarProps {
  mode: "rows" | "summary";
  running: boolean;
  selectedCount: number;
  canExport: boolean;
  canEmail: boolean;
  summaryLabel: string;
  onRun: () => void;
  onExport: () => void;
  onEmail: () => void;
}

export function ReportActionBar({
  mode,
  running,
  selectedCount,
  canExport,
  canEmail,
  summaryLabel,
  onRun,
  onExport,
  onEmail,
}: ReportActionBarProps) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
      <Button
        onClick={onRun}
        disabled={running || (mode === "rows" && selectedCount === 0)}
        size="lg"
        className="w-full sm:w-auto"
      >
        {running ? "Running…" : mode === "summary" ? "Run summary" : "Run report"}
      </Button>
      <Button onClick={onExport} disabled={!canExport} variant="outline" size="lg" className="w-full sm:w-auto">
        Export CSV
      </Button>
      <Button onClick={onEmail} disabled={!canEmail} variant="outline" size="lg" className="w-full sm:w-auto">
        Email report…
      </Button>
      <span className="text-xs text-muted-foreground">
        {mode === "summary"
          ? summaryLabel
          : `${selectedCount} field${selectedCount === 1 ? "" : "s"} selected`}
      </span>
    </div>
  );
}

/** The same money-notice vocabulary the Trip report workspace renders: money
 *  that failed server-side validation is shown as unknown WITH its reason, so a
 *  blank cell can never be read as an amount of zero. */
function MoneyNotices({ notices }: { notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <div role="status" className="rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
      <p className="font-bold">Some money in this report failed validation and is shown as unknown:</p>
      <ul className="mt-1 list-disc pl-4">
        {notices.map((notice) => <li key={notice}>{notice}</li>)}
      </ul>
    </div>
  );
}

interface ReportResultsProps {
  mode: "rows" | "summary";
  groups: SummaryResponse | null;
  rows: ReportRow[] | null;
  meta: { truncated: boolean; cap: number; notices: string[] };
  columns: ColumnDef<ReportRow>[];
  summaryColumns: ColumnDef<SummaryGroup>[];
}

export function ReportResults({
  mode,
  groups,
  rows,
  meta,
  columns,
  summaryColumns,
}: ReportResultsProps) {
  if (mode === "summary") {
    if (groups === null) {
      return (
        <Card className="py-16 flex flex-col items-center justify-center text-center gap-2">
          <ChartBar className="w-8 h-8 text-muted-foreground/50" weight="light" />
          <p className="text-sm text-muted-foreground">Choose dimensions + filters, then Run summary.</p>
        </Card>
      );
    }
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground tabular-nums">
          {groups.groups.length} group{groups.groups.length === 1 ? "" : "s"} · direct Loads only
        </p>
        <Card className="p-0 overflow-hidden">
          <DataTable<SummaryGroup>
            columns={summaryColumns}
            data={groups.groups}
            getRowId={(group) =>
              groups.dims
                .map((dimension) => `${dimension}:${String(group[dimension as SummaryDim] ?? "")}`)
                .join("|")
            }
            pageSize={50}
            emptyState={
              <EmptyState
                icon={ChartBar}
                title="No direct loads"
                description="No direct loads match these filters."
              />
            }
          />
        </Card>
      </div>
    );
  }

  if (rows === null) {
    return (
      <Card className="py-16 flex flex-col items-center justify-center text-center gap-2">
        <ChartBar className="w-8 h-8 text-muted-foreground/50" weight="light" />
        <p className="text-sm text-muted-foreground">Pick fields + filters, then Run report.</p>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <MoneyNotices notices={meta.notices} />
      <div className="flex items-center justify-between flex-wrap gap-2">
        <p className="text-sm text-muted-foreground tabular-nums">
          {rows.length} row{rows.length === 1 ? "" : "s"}
        </p>
        {meta.truncated && (
          <p className="text-xs text-warning">
            Showing first {meta.cap} of more — narrow your filters.
          </p>
        )}
      </div>
      <Card className="p-0 overflow-hidden">
        <DataTable<ReportRow>
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          pageSize={50}
          emptyState={
            <EmptyState
              icon={ChartBar}
              title="No loads found"
              description="No loads match these filters."
            />
          }
        />
      </Card>
    </div>
  );
}

export function summaryGroupLabel(
  resultDims: readonly string[] | undefined,
  configuredDims: SummaryDim[],
): string {
  return `Grouped by ${displayedSummaryDims(resultDims, configuredDims)
    .map((dimension) => SUMMARY_DIM_LABELS[dimension] ?? dimension)
    .join(" › ")}`;
}
