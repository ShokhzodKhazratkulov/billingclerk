"use client";

import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/kit/badge";
import {
  DataTable,
  type ColumnDef,
} from "@/components/kit/data-table";
import { Warning } from "@/components/kit/icons";
import type { AccidentRow } from "@/lib/accidents/register-view";
import {
  dotRecordableDisplay,
  locationDisplay,
  occurredDisplay,
  preventabilityDisplay,
} from "@/lib/accidents/register-view";

const columns: ColumnDef<AccidentRow>[] = [
  {
    accessorKey: "accidentNumber",
    header: "Register #",
    meta: {
      mobilePriority: 1,
      width: 155,
      export: (row) => row.accidentNumber,
    },
    cell: ({ row }) => (
      <span className="font-medium text-foreground">
        {row.original.accidentNumber}
      </span>
    ),
  },
  {
    accessorKey: "occurredOn",
    header: "Date / time",
    meta: {
      mobilePriority: 2,
      width: 170,
      export: (row) => occurredDisplay(row),
    },
    cell: ({ row }) => (
      <span className="tabular-nums">{occurredDisplay(row.original)}</span>
    ),
  },
  {
    id: "location",
    header: "Location",
    accessorFn: locationDisplay,
    meta: {
      mobilePriority: 3,
      width: 150,
      export: locationDisplay,
    },
  },
  {
    accessorKey: "driverNameSnapshot",
    header: "Driver",
    meta: {
      mobilePriority: 4,
      width: 170,
      export: (row) => row.driverNameSnapshot ?? "",
    },
    cell: ({ row }) => row.original.driverNameSnapshot ?? "—",
  },
  {
    id: "unit",
    header: "Unit",
    accessorFn: (row) =>
      [row.truckUnitNumber, row.trailerUnitNumber]
        .filter(Boolean)
        .join(" / ") || "—",
    meta: {
      width: 140,
      export: (row) =>
        [row.truckUnitNumber, row.trailerUnitNumber]
          .filter(Boolean)
          .join(" / "),
    },
  },
  {
    id: "casualties",
    header: "Inj / Fat",
    accessorFn: (row) => `${row.injuries} / ${row.fatalities}`,
    meta: {
      width: 95,
      className: "text-center",
      cellClassName: "text-center",
      export: (row) => `${row.injuries} / ${row.fatalities}`,
    },
    cell: ({ row }) => (
      <span className="tabular-nums">
        {row.original.injuries} / {row.original.fatalities}
      </span>
    ),
  },
  {
    accessorKey: "towAway",
    header: "Disabling-damage tow",
    meta: {
      width: 70,
      export: (row) => (row.towAway ? "Yes" : "No"),
    },
    cell: ({ row }) => (row.original.towAway ? "Yes" : "—"),
  },
  {
    accessorKey: "hazmatRelease",
    header: "Hazmat",
    meta: {
      width: 85,
      export: (row) => (row.hazmatRelease ? "Yes" : "No"),
    },
    cell: ({ row }) =>
      row.original.hazmatRelease ? <Badge variant="warning">Yes</Badge> : "—",
  },
  {
    id: "recordable",
    header: "DOT",
    accessorFn: dotRecordableDisplay,
    meta: {
      width: 125,
      export: dotRecordableDisplay,
    },
    cell: ({ row }) => {
      const label = dotRecordableDisplay(row.original);
      return (
        <Badge variant={label === "DOT recordable" ? "error" : "neutral"}>
          {label}
        </Badge>
      );
    },
  },
  {
    accessorKey: "preventability",
    header: "Preventability",
    meta: {
      width: 145,
      export: (row) => preventabilityDisplay(row.preventability),
    },
    cell: ({ row }) => (
      <Badge variant={row.original.preventability ? "info" : "neutral"}>
        {preventabilityDisplay(row.original.preventability)}
      </Badge>
    ),
  },
  {
    id: "report",
    header: "Police report",
    accessorFn: (row) =>
      row.policeReports.length
        ? `${row.policeReports.length} on file`
        : "None",
    meta: {
      width: 120,
      export: (row) =>
        row.policeReports.length
          ? `${row.policeReports.length} on file`
          : "None",
    },
    cell: ({ row }) =>
      row.original.policeReports.length
        ? `${row.original.policeReports.length} on file`
        : "—",
  },
  {
    accessorKey: "claimCount",
    header: "Claims",
    meta: {
      width: 80,
      className: "text-right",
      cellClassName: "text-right",
      export: (row) => row.claimCount,
    },
    cell: ({ row }) => (
      <span className="tabular-nums">{row.original.claimCount}</span>
    ),
  },
];

export function AccidentRegisterTable({
  rows,
  onOpen,
}: {
  rows: AccidentRow[];
  onOpen: (id: string) => void;
}) {
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      persistKey="safety-accidents"
      initialSort={[{ id: "occurredOn", desc: true }]}
      onRowClick={(row) => onOpen(row.id)}
      rowClassName={(row) =>
        `cursor-pointer${row.archivedAt ? " line-through opacity-60" : ""}`
      }
      emptyState={
        <EmptyState
          icon={Warning}
          title="No accidents in this register view"
          description="Record an accident or widen the filters to find an existing register entry."
        />
      }
    />
  );
}
