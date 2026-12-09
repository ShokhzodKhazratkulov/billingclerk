"use client";

import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { DownloadSimple, Printer, Route } from "@/components/kit/icons";
import { EmptyState } from "@/components/empty-state";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import {
  resolveFields,
  type ReportField,
  type ReportRow,
} from "@/lib/report-fields";
import { useTripReport } from "@/lib/hooks/use-trip-report";
import { formatUSD } from "@/lib/money";
import { downloadCsv } from "@/lib/table-export";
import {
  summarizeTripReportRows,
  tripReportCsv,
  tripReportMetrics,
  tripReportPreset,
  TRIP_REPORT_PRESETS,
  type TripReportMetric,
  type TripReportPreset,
  type TripReportPresetKey,
  type TripReportSummary,
} from "@/lib/trip-report-presets";

const EMPTY_ROWS: ReportRow[] = [];
const EMPTY_NOTICES: string[] = [];

function reportCell(field: ReportField, row: ReportRow): React.ReactNode {
  const value = field.get(row);
  if (field.money) {
    return typeof value === "number" ? formatUSD(value) : <span className="text-muted-foreground">—</span>;
  }
  return value === null || value === ""
    ? <span className="text-muted-foreground">—</span>
    : String(value);
}

function reportColumns(preset: TripReportPreset): ColumnDef<ReportRow>[] {
  return resolveFields([...preset.fields]).map((field, index) => ({
    id: field.key,
    accessorFn: (row) => field.get(row),
    header: field.label,
    sortDescFirst: Boolean(field.money),
    meta: {
      width: field.key === "vehicleInfo" || field.key === "vin" ? 220 : 160,
      mobilePriority: index,
      className: field.money ? "text-right" : undefined,
      cellClassName: field.money ? "text-right tabular-nums" : undefined,
    },
    cell: ({ row }) => reportCell(field, row.original),
  }));
}

/** Render one shared metric at the edge: money through formatUSD, counts
 *  localized, unknown values as the metric's own honest words — never $0.00. */
function metricDisplay(metric: TripReportMetric): string {
  if (metric.value == null) return metric.emptyLabel;
  if (metric.kind === "money") {
    return typeof metric.value === "number" ? formatUSD(metric.value) : metric.emptyLabel;
  }
  if (metric.kind === "count") {
    return typeof metric.value === "number" ? metric.value.toLocaleString() : metric.emptyLabel;
  }
  return String(metric.value);
}

/** The screen, the print sheet, and the CSV read ONE metric list per preset
 *  (tripReportMetrics), so no exported money figure can go unreviewed here. */
function MetricGrid({ metrics }: { metrics: TripReportMetric[] }) {
  return (
    <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {metrics.map((metric) => (
        <div key={metric.label} className="rounded-lg border bg-muted/25 px-3 py-3">
          <dt className="text-3xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            {metric.label}
          </dt>
          <dd className="mt-1 font-mono text-sm font-bold tabular-nums text-foreground">
            {metricDisplay(metric)}
          </dd>
          {metric.detail ? <p className="mt-1 text-[11px] text-muted-foreground">{metric.detail}</p> : null}
        </div>
      ))}
    </dl>
  );
}

function MoneyNotices({ notices }: { notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <div role="status" className="rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
      <p className="font-bold">Some money on this Trip failed validation and is shown as unknown:</p>
      <ul className="mt-1 list-disc pl-4">
        {notices.map((notice) => <li key={notice}>{notice}</li>)}
      </ul>
    </div>
  );
}

export function TripReportPrintDocument({
  tripNumber,
  tripName,
  preset,
  rows,
  summary,
  notices = EMPTY_NOTICES,
}: {
  tripNumber: string;
  tripName?: string | null;
  preset: TripReportPreset;
  rows: readonly ReportRow[];
  summary: TripReportSummary;
  notices?: readonly string[];
}) {
  const fields = resolveFields([...preset.fields]);
  return (
    <article className="trip-report-print-document print-document hidden" aria-label={`${preset.name} for ${tripNumber}`}>
      <header className="border-b-2 border-black pb-4">
        <p className="text-xs font-bold uppercase tracking-[0.14em]">Haulspan Command</p>
        <h1 className="mt-1 text-2xl font-black">{preset.name}</h1>
        <p className="mt-1 text-sm">{tripNumber}{tripName ? ` · ${tripName}` : ""}</p>
        <p className="mt-1 text-xs text-muted-foreground">{preset.description}</p>
      </header>
      {notices.length > 0 ? (
        <section className="mt-4">
          <MoneyNotices notices={notices} />
        </section>
      ) : null}
      <section className="mt-5">
        <MetricGrid metrics={tripReportMetrics(preset.key, summary)} />
      </section>
      <table className="mt-6 w-full border-collapse text-left text-[10px]">
        <thead>
          <tr>
            {fields.map((field) => (
              <th key={field.key} className="border border-black px-2 py-1.5 font-bold">{field.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {fields.map((field) => (
                <td key={field.key} className="border border-black px-2 py-1.5 align-top">
                  {reportCell(field, row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}

export interface TripReportWorkspaceProps {
  tripId: string;
  tripNumber: string;
  tripName?: string | null;
}

export function TripReportWorkspace({ tripId, tripNumber, tripName }: TripReportWorkspaceProps) {
  const [presetKey, setPresetKey] = React.useState<TripReportPresetKey>("run-sheet");
  const query = useTripReport(tripId);
  const rows = query.data?.rows ?? EMPTY_ROWS;
  const notices = query.data?.notices ?? EMPTY_NOTICES;
  const preset = tripReportPreset(presetKey);
  const columns = React.useMemo(() => reportColumns(preset), [preset]);
  const summary = React.useMemo(() => summarizeTripReportRows(rows), [rows]);
  const hasRows = rows.length > 0;
  const incomplete = query.data?.truncated === true;

  React.useEffect(
    () => () => document.body.classList.remove("trip-report-printing"),
    []
  );

  const exportActivePreset = React.useCallback(() => {
    if (!hasRows || incomplete) return;
    const csv = tripReportCsv({ tripNumber, tripName }, preset, rows, summary, notices);
    const key = `${tripNumber}-${preset.key}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    downloadCsv(csv, key);
  }, [hasRows, incomplete, notices, preset, rows, summary, tripName, tripNumber]);

  const printActivePreset = React.useCallback(() => {
    if (!hasRows || incomplete) return;
    const cleanup = () => document.body.classList.remove("trip-report-printing");
    document.body.classList.add("trip-report-printing");
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
  }, [hasRows, incomplete]);

  if (query.isPending && !query.data) return <BlockSkeleton className="h-80" />;
  if (query.error && !query.data) {
    return <QueryError message={query.error.message} onRetry={() => void query.refetch()} />;
  }

  return (
    <section aria-labelledby="trip-report-heading" className="space-y-4">
      <Card className="gap-4 px-4 py-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="trip-report-heading" className="text-base font-black text-foreground">Trip reports</h3>
              <Badge variant="outline">{tripNumber}</Badge>
            </div>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
              Switch views instantly, export the exact rows to CSV, or print the same preview to PDF.
            </p>
          </div>
          <div className="print-hide flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={!hasRows || incomplete} onClick={exportActivePreset}>
              <DownloadSimple aria-hidden="true" /> Export CSV
            </Button>
            <Button variant="outline" size="sm" disabled={!hasRows || incomplete} onClick={printActivePreset}>
              <Printer aria-hidden="true" /> Print / PDF
            </Button>
          </div>
        </div>
        <div className="print-hide flex flex-wrap gap-2" aria-label="Trip report presets">
          {TRIP_REPORT_PRESETS.map((candidate) => (
            <Button
              key={candidate.key}
              size="sm"
              variant={candidate.key === presetKey ? "default" : "outline"}
              aria-pressed={candidate.key === presetKey}
              onClick={() => setPresetKey(candidate.key)}
            >
              {candidate.name}
            </Button>
          ))}
        </div>
        <div>
          <p className="text-sm font-bold text-foreground">{preset.name}</p>
          <p className="mt-1 text-xs text-muted-foreground">{preset.description}</p>
        </div>
        <MetricGrid metrics={tripReportMetrics(preset.key, summary)} />
      </Card>

      <MoneyNotices notices={notices} />

      {query.error && query.data ? (
        <div role="status" className="rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
          Couldn&apos;t refresh this report. Showing the last successful preview.
        </div>
      ) : null}
      {incomplete ? (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-foreground">
          This Trip exceeds the report row limit. Export and print are disabled so a partial manifest cannot be mistaken for complete.
        </div>
      ) : null}

      <DataTable
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        pageSize={25}
        showPageSize={hasRows}
        showColumnToggle={false}
        showExport={false}
        containerClassName="max-h-none"
        emptyState={
          <EmptyState
            icon={Route}
            title="No active loads"
            description="No active loads belong to this trip."
          />
        }
      />

      <TripReportPrintDocument
        tripNumber={tripNumber}
        tripName={tripName}
        preset={preset}
        rows={rows}
        summary={summary}
        notices={notices}
      />
    </section>
  );
}
