"use client";

import type { ReactNode } from "react";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";
import { Badge } from "@/components/kit/badge";
import { Warning } from "@/components/kit/icons";
import { formatUSD } from "@/lib/money";
import type { TripListItem } from "@/lib/trips/types";
import { formatTripDay, formatTripWindow } from "./trip-date-labels";
import { TripStatusBadge } from "./trip-status";

function resource(label: string, value: string | null, className = "") {
  return (
    <div className={`min-w-0 ${className}`}>
      <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-1 text-sm font-semibold text-foreground">
        {value ?? "Unassigned"}
      </dd>
    </div>
  );
}

export function TripCard({
  trip,
  onOpen,
  actions,
}: {
  trip: TripListItem;
  onOpen: () => void;
  actions?: ReactNode;
}) {
  return (
    /* Full-bleed rows: every band below owns its own px-4/sm:px-5 inset, so the
       Card root opts out of the primitive's default horizontal padding. */
    <Card className="gap-0 overflow-hidden px-0 py-0 shadow-none transition-colors hover:border-primary/40">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b bg-muted/20 px-4 py-4 sm:px-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-mono text-base font-bold tracking-tight text-foreground">
              {trip.tripNumber}
            </h2>
            <TripStatusBadge status={trip.status} />
            {trip.exceptionCount > 0 && (
              <Badge variant="error">
                <Warning size={14} />
                {trip.exceptionCount} exception{trip.exceptionCount === 1 ? "" : "s"}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {trip.name ?? `${formatTripDay(trip.plannedStartAt)} run`}
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end [&_[data-slot=button]]:min-h-11">
          {actions}
          <Button size="sm" variant="outline" className="min-h-11" onClick={onOpen}>
            Open Trip
          </Button>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-x-5 gap-y-4 border-b px-4 py-4 sm:grid-cols-4 sm:px-5">
        {resource("Driver", trip.driver?.label ?? null)}
        {resource("Truck", trip.truck?.label ?? null)}
        {resource("Trailer", trip.trailer?.label ?? null)}
        {resource("Window", formatTripWindow(trip.plannedStartAt, trip.plannedEndAt), "col-span-2 sm:col-span-1")}
      </dl>

      <div className="border-b px-4 py-4 sm:px-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            Stop sequence
          </span>
          <span className="text-sm tabular-nums text-muted-foreground">
            {trip.stopCount} stops · {trip.loadCount} loads
          </span>
        </div>
        {trip.stops.length === 0 ? (
          <p className="text-sm text-muted-foreground">Stops have not been generated.</p>
        ) : (
          <ol className="flex min-w-0 gap-0 overflow-x-auto pb-1" aria-label="Ordered stops">
            {trip.stops.map((stop, index) => (
              <li key={stop.id} className="relative min-w-32 flex-1 pr-3 last:pr-0">
                {index < trip.stops.length - 1 && (
                  <span className="absolute left-5 right-0 top-3 h-px bg-border-strong" aria-hidden="true" />
                )}
                <div className="relative z-10 mb-2 flex h-6 w-6 items-center justify-center rounded-full border-2 border-primary bg-background font-mono text-xs font-bold text-primary">
                  {stop.sequence}
                </div>
                <p className="truncate text-sm font-semibold text-foreground">{stop.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {[stop.city, stop.state].filter(Boolean).join(", ") || stop.purpose || "Location"}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 px-4 py-4 sm:grid-cols-4 sm:px-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">Gross</p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-foreground">
            {trip.grossCents == null ? "Not allocated" : formatUSD(trip.grossCents)}
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">Confirmed driver pay</p>
          <p className={`mt-1 font-mono font-bold tabular-nums ${
            trip.estimatedDriverPayCents == null
              ? "text-sm text-muted-foreground"
              : "text-lg text-foreground"
          }`}>
            {trip.estimatedDriverPayCents == null
              ? "Not confirmed"
              : formatUSD(trip.estimatedDriverPayCents)}
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">Planned miles</p>
          <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
            {trip.plannedMiles == null ? "Not available" : `${trip.plannedMiles.toLocaleString()} mi`}
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">Manifest</p>
          <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
            {trip.vehicleCount} vehicle{trip.vehicleCount === 1 ? "" : "s"}
          </p>
        </div>
      </div>
    </Card>
  );
}
