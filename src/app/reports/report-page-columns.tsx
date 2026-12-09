import type { ColumnDef } from "@/components/kit/data-table";
import { formatUSD } from "@/lib/money";
import {
  SUMMARY_DIM_LABELS,
  displayedSummaryDims,
  formatMonthLabel,
  resolveFields,
  type ReportRow,
  type SummaryDim,
  type SummaryGroup,
} from "@/lib/report-fields";

/** Build row-preview columns from the registry-ordered selected field set. */
export function buildReportColumns(selectedInOrder: string[]): ColumnDef<ReportRow>[] {
  return resolveFields(selectedInOrder).map((field) => ({
    id: field.key,
    accessorFn: (row: ReportRow) => field.get(row),
    header: field.label,
    sortDescFirst: !!field.money,
    meta: field.money
      ? { className: "text-right", cellClassName: "text-right tabular-nums" }
      : undefined,
    cell: ({ getValue }) => {
      const value = getValue();
      if (field.money) {
        return typeof value === "number" ? (
          formatUSD(value)
        ) : (
          <span className="text-muted-foreground">—</span>
        );
      }
      return value === null || value === "" ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        String(value)
      );
    },
  }));
}

/** Build summary columns using the dimensions that produced the shown result. */
export function buildSummaryColumns(
  resultDims: readonly string[] | undefined,
  configuredDims: readonly SummaryDim[],
): ColumnDef<SummaryGroup>[] {
  const dimensions = displayedSummaryDims(resultDims, configuredDims);
  const dimensionColumns: ColumnDef<SummaryGroup>[] = dimensions.map((dimension) => ({
    id: dimension,
    accessorFn: (group: SummaryGroup) =>
      dimension === "month"
        ? formatMonthLabel(group.month)
        : (group as unknown as Record<string, unknown>)[dimension],
    header: SUMMARY_DIM_LABELS[dimension] ?? dimension,
    cell: ({ getValue }) => {
      const value = getValue();
      return value === null || value === undefined || value === "" ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        String(value)
      );
    },
  }));
  const moneyColumn = (
    id: keyof SummaryGroup,
    header: string,
  ): ColumnDef<SummaryGroup> => ({
    id,
    accessorFn: (group: SummaryGroup) => group[id] as number,
    header,
    sortDescFirst: true,
    meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
    cell: ({ getValue }) => formatUSD(getValue() as number),
  });

  return [
    ...dimensionColumns,
    moneyColumn("grossCents", "Direct-load gross"),
    moneyColumn("driverPayCents", "Direct-load carrier pay"),
    moneyColumn("netCents", "Direct-load contribution"),
    {
      id: "loadCount",
      accessorFn: (group: SummaryGroup) => group.loadCount,
      header: "Direct loads",
      sortDescFirst: true,
      meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
      cell: ({ getValue }) => String(getValue() as number),
    },
  ];
}
