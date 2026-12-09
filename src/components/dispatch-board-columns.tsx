"use client";

import { CaretDown as ChevronDown } from "@/components/kit/icons";
import { StatusDot } from "@/components/kit/status-dot";
import { Button } from "@/components/kit/button";
import { CopyButton } from "@/components/kit/copy-button";
import { type ColumnDef } from "@/components/kit/data-table";
import { DispatchPaymentBadge } from "@/components/dispatch-payment-badge";
import { DriverAssign, StatusChange } from "@/components/dispatch-inline";
import { cityST, dateCell } from "@/components/dispatch-board-cells";
import { loadUrgency, rpmCents } from "@/lib/cockpit-engine";
import type { Driver, Load } from "@/lib/hooks/use-loads";
import { formatUSD } from "@/lib/money";
import { loadStatusLabel, loadStatusVariant } from "@/lib/status-colors";
import { cn } from "@/lib/utils";
import { operationalMoney } from "@/lib/load-money";
import { loadDisplayReference } from "@/lib/load-display-reference";
import { isTripExecutedLoad } from "@/lib/trips/execution-scope";

type DispatchBoardColumnsOptions = {
  now: number;
  drivers: Driver[];
  driverNameById: Record<string, string>;
  capacityById: Record<string, number>;
  canMutate: boolean;
  onOpenLoad: (id: string) => void;
  onStatusUpdate: (id: string, status: string) => void;
  onDriverUpdate: (id: string, driverId: string) => void;
};

/**
 * The dispatch column set. The caller memoizes this factory around the row-level
 * dependencies so DataTable receives a stable definition while each cell keeps
 * access to the current permissions, fleet capacity, and mutation handlers.
 *
 * Money remains integer cents: the ledger and date columns sort on raw cents /
 * numeric timestamps, never their formatted display strings.
 */
export function createDispatchBoardColumns({
  now,
  drivers,
  driverNameById,
  capacityById,
  canMutate,
  onOpenLoad,
  onStatusUpdate,
  onDriverUpdate,
}: DispatchBoardColumnsOptions): ColumnDef<Load>[] {
  const columns: ColumnDef<Load>[] = [
    // Broker identity + urgency accent. The widened accessor deliberately also
    // carries loadNumber so global search finds load numbers.
    {
      id: "customerName",
      accessorFn: (load) => `${load.customerName ?? ""} ${load.loadNumber ?? load.order?.externalOrderId ?? ""} ${load.order?.externalOrderId ?? ""}`,
      header: "Customer",
      enableSorting: true,
      enableHiding: false,
      sortingFn: (a, b) =>
        (a.original.customerName ?? "").localeCompare(
          b.original.customerName ?? ""
        ),
      meta: {
        cellClassName: "py-1 relative whitespace-nowrap",
        className: "whitespace-nowrap",
        label: "Customer",
        export: (load: Load) => load.customerName ?? "",
        mobilePriority: 1,
      },
      cell: ({ row }) => {
        const load = row.original;
        const urgency = loadUrgency(load, now);
        return (
          <>
            {urgency !== "none" && (
              <span
                className={cn(
                  "absolute left-0 top-2 bottom-2 w-1 rounded-full",
                  urgency === "late" ? "bg-destructive" : "bg-warning"
                )}
                aria-hidden
              />
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Open load ${loadDisplayReference(load)} for ${load.customerName}`}
              className="h-auto min-h-8 min-w-0 justify-start whitespace-normal px-0 text-left hover:text-primary"
              onClick={() => onOpenLoad(load.id)}
            >
              <p className="text-sm font-medium text-foreground whitespace-normal break-words">
                {load.customerName}
              </p>
            </Button>
          </>
        );
      },
    },
    {
      id: "loadNumber",
      enableHiding: false,
      accessorFn: (load) => load.loadNumber ?? load.order?.externalOrderId ?? "",
      header: "Load #",
      enableSorting: true,
      sortingFn: (a, b) =>
        (a.original.loadNumber ?? a.original.order?.externalOrderId ?? "").localeCompare(
          b.original.loadNumber ?? b.original.order?.externalOrderId ?? "",
          undefined,
          { numeric: true }
        ),
      meta: {
        cellClassName: "py-1 whitespace-nowrap font-mono text-xs",
        label: "Load #",
        export: (load: Load) => load.loadNumber ?? load.order?.externalOrderId ?? "",
      },
      cell: ({ row }) => {
        const load = row.original;
        return (
          <span className="flex items-center gap-1 text-muted-foreground">
            <Button size="sm" variant="ghost" className="h-auto min-h-8 whitespace-normal break-all px-0 text-left font-semibold" aria-label={`Open load ${loadDisplayReference(load)}`} onClick={() => onOpenLoad(load.id)}>
              {loadDisplayReference(load)}
            </Button>
            <DispatchPaymentBadge
              paymentMethod={load.paymentMethod}
            />
            {load.loadNumber && (
              <span className="text-muted-foreground transition-colors hover:text-foreground">
                <CopyButton
                  value={load.loadNumber}
                  label={`Copy load number ${load.loadNumber}`}
                />
              </span>
            )}
          </span>
        );
      },
    },
    {
      id: "origin",
      accessorFn: (load) => load.origin ?? "",
      header: "Origin",
      enableSorting: false,
      meta: {
        cellClassName:
          "py-1 text-sm font-medium text-foreground whitespace-nowrap",
        label: "Origin",
        export: (load: Load) => load.origin ?? "",
        mobilePriority: 4,
      },
      cell: ({ row }) => cityST(row.original.origin),
    },
    {
      id: "destination",
      accessorFn: (load) => load.destination ?? "",
      header: "Destination",
      enableSorting: false,
      meta: {
        cellClassName:
          "py-1 text-sm font-medium text-foreground whitespace-nowrap",
        label: "Destination",
        export: (load: Load) => load.destination ?? "",
        mobilePriority: 5,
      },
      cell: ({ row }) => cityST(row.original.destination),
    },
    {
      id: "route",
      accessorFn: (load) => `${load.origin ?? ""} → ${load.destination ?? ""}`,
      header: "Route",
      enableSorting: false,
      meta: { label: "Route", mobilePriority: 4 },
      cell: ({ row }) => <div className="text-sm leading-5">
        <div className="whitespace-normal break-words">{cityST(row.original.origin)}</div>
        <div className="whitespace-normal break-words text-muted-foreground">→ {cityST(row.original.destination)}</div>
      </div>,
    },
    {
      id: "vehicle",
      header: "Vehicle",
      enableSorting: false,
      meta: {
        cellClassName: "py-1",
        label: "Vehicle",
        export: (load: Load) => load.vehicleInfo || load.vehicleType || "",
      },
      cell: ({ row }) => {
        const load = row.original;
        return (
          <>
            <p className="text-sm text-foreground whitespace-normal break-words">
              {load.vehicleInfo || load.vehicleType || "—"}
            </p>
            {(load.vehicleCount ?? 1) > 1 && (
              <p className="text-2xs text-muted-foreground mt-0.5">
                {load.vehicleCount} cars
              </p>
            )}
          </>
        );
      },
    },
    {
      id: "driver",
      header: "Driver",
      enableSorting: false,
      meta: {
        cellClassName: "py-1",
        label: "Driver",
        export: (load: Load) =>
          load.driverId
            ? load.driver?.name ?? driverNameById[load.driverId] ?? ""
            : "",
      },
      cell: ({ row }) => {
        const load = row.original;
        return canMutate ? (
          <DriverAssign
            driverId={load.driverId}
            driverName={
              load.driverId
                ? load.driver?.name ?? driverNameById[load.driverId] ?? null
                : null
            }
            drivers={drivers}
            capacityById={capacityById}
            onAssign={(driverId) => onDriverUpdate(load.id, driverId)}
          />
        ) : (
          <span className="text-sm text-foreground">
            {load.driver?.name ??
              (load.driverId ? driverNameById[load.driverId] : null) ??
              "Unassigned"}
          </span>
        );
      },
    },
    {
      id: "status",
      accessorFn: (load) => load.status ?? "",
      header: "Status",
      enableSorting: true,
      meta: {
        cellClassName: "py-1",
        label: "Status",
        export: (load: Load) => loadStatusLabel(load.status),
        mobilePriority: 2,
      },
      cell: ({ row }) => {
        const load = row.original;
        const statusBadge = (
          <StatusDot variant={loadStatusVariant(load.status)}>
            {loadStatusLabel(load.status)}
          </StatusDot>
        );
        return canMutate ? (
          <StatusChange
            status={load.status}
            loadNumber={load.loadNumber ?? load.id}
            onChange={(status) => onStatusUpdate(load.id, status)}
          >
            {statusBadge}
          </StatusChange>
        ) : (
          statusBadge
        );
      },
    },
    {
      id: "nodeDate",
      accessorFn: (load) =>
        load.pickupDate ? Date.parse(load.pickupDate) : 0,
      header: "Pickup",
      enableSorting: true,
      sortDescFirst: false,
      meta: {
        cellClassName: "py-1 whitespace-nowrap",
        label: "Pickup",
        export: (load: Load) => load.pickupDate ?? "",
      },
      cell: ({ row }) => {
        const load = row.original;
        const urgency = loadUrgency(load, now);
        return dateCell(
          load.pickupDate,
          load.status !== "InTransit" ? urgency : "none",
          now
        );
      },
    },
    {
      id: "delivery",
      header: "Delivery",
      enableSorting: false,
      meta: {
        cellClassName: "py-1 whitespace-nowrap",
        label: "Delivery",
        export: (load: Load) => load.deliveryDate ?? "",
      },
      cell: ({ row }) => {
        const load = row.original;
        const urgency = loadUrgency(load, now);
        return dateCell(
          load.deliveryDate,
          load.status === "InTransit" ? urgency : "none",
          now
        );
      },
    },
    {
      id: "miles",
      header: "Miles",
      enableSorting: false,
      meta: {
        className: "text-right whitespace-nowrap",
        cellClassName:
          "py-1 text-right text-sm tabular-nums whitespace-nowrap",
        label: "Miles",
        export: (load: Load) => load.distanceMiles ?? "",
      },
      cell: ({ row }) => {
        const load = row.original;
        return load.distanceMiles != null && load.distanceMiles > 0 ? (
          <span className="text-foreground">
            {load.distanceMiles.toLocaleString()}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        );
      },
    },
    {
      id: "rpm",
      header: "RPM",
      enableSorting: false,
      meta: {
        className: "text-right whitespace-nowrap",
        cellClassName:
          "py-1 text-right text-sm tabular-nums whitespace-nowrap",
        label: "RPM",
        export: (load: Load) => {
          const value = rpmCents(
            load.financials?.grossRate,
            load.distanceMiles
          );
          return value != null ? formatUSD(value) : "";
        },
      },
      cell: ({ row }) => {
        const value = rpmCents(
          row.original.financials?.grossRate,
          row.original.distanceMiles
        );
        return value != null ? (
          <span className="text-foreground font-medium">
            {formatUSD(value)}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        );
      },
    },
    {
      id: "ledger",
      accessorFn: (load) => operationalMoney(load)?.gross ?? 0,
      header: "Rate",
      enableSorting: true,
      sortDescFirst: false,
      meta: {
        className: "text-right",
        cellClassName: "py-1 text-right whitespace-nowrap",
        label: "Rate",
        export: (load: Load) => formatUSD(operationalMoney(load)?.gross ?? 0),
        mobilePriority: 3,
      },
      cell: ({ row }) => {
        const load = row.original;
        const money = operationalMoney(load);
        const tripExecuted = isTripExecutedLoad(load);
        return (
          <div className="flex flex-col items-end">
            <span className="text-sm font-semibold text-foreground tabular-nums">
              {formatUSD(money?.gross ?? 0)}
            </span>
            <span
              className={cn(
                "text-xs font-medium tabular-nums",
                tripExecuted
                  ? "text-muted-foreground"
                  : (money?.net ?? 0) >= 0
                    ? "text-money-pos"
                    : "text-money-neg"
              )}
            >
              {tripExecuted ? "Trip contribution" : `Net ${formatUSD(money?.net ?? 0)}`}
            </span>
          </div>
        );
      },
    },
    {
      id: "chevron",
      header: "",
      enableSorting: false,
      meta: {
        label: "Open record",
        className: "w-[56px]",
        cellClassName: "py-1 text-center w-[56px]",
        mobileHidden: true,
      },
      cell: () => (
        <div className="size-7 rounded-md flex items-center justify-center border bg-background text-muted-foreground group-hover/row:text-foreground group-hover/row:border-border-strong transition-all mx-auto">
          <ChevronDown className="w-4 h-4 -rotate-90" weight="light" />
        </div>
      ),
    },
  ];
  const order = ["loadNumber", "customerName", "route", "vehicle", "driver", "status", "nodeDate", "ledger", "origin", "destination", "delivery", "miles", "rpm", "chevron"];
  const widths: Record<string, number> = { loadNumber: 176, customerName: 184, route: 224, vehicle: 192, driver: 152, status: 144, nodeDate: 104, ledger: 128, chevron: 56 };
  return columns.sort((a, b) => order.indexOf(a.id ?? "") - order.indexOf(b.id ?? "")).map((column) => ({
    ...column, meta: { ...column.meta, width: widths[column.id ?? ""] ?? 160, ...(column.id === "loadNumber" ? { fixed: "left" as const } : {}) },
  }));
}
