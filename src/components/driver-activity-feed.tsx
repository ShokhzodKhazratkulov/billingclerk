"use client";

/**
 * Per-day activity feed for a driver profile: confirmed custody events and
 * explicitly labelled scheduled stops derived server-side from the driver's loads
 * (/api/drivers/activity) — no event tables. Split out of driver-profile.tsx
 * to keep both under the 600-LOC cap.
 */
import * as React from "react";
import { useDriverActivity, type DriverActivityEvent } from "@/lib/hooks/use-driver-profile";
import { Skeleton } from "@/components/kit/skeleton";

function groupByDay(
  events: DriverActivityEvent[]
): { day: string; items: DriverActivityEvent[] }[] {
  const groups: { day: string; items: DriverActivityEvent[] }[] = [];
  const index = new Map<string, number>();
  for (const e of events) {
    let i = index.get(e.dayKey);
    if (i === undefined) {
      i = groups.length;
      index.set(e.dayKey, i);
      groups.push({ day: e.dayKey, items: [] });
    }
    groups[i].items.push(e);
  }
  return groups;
}

export function ActivityFeed({ driverId }: { driverId: string }) {
  const { data: events = [], isLoading, error } = useDriverActivity(driverId);

  if (isLoading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }
  if (error) {
    return (
      <p className="text-sm text-danger" role="alert">
        Couldn&apos;t load activity: {error.message}
      </p>
    );
  }
  if (events.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No pickup or delivery activity recorded yet.
      </p>
    );
  }

  const groups = groupByDay(events);
  return (
    <ol className="space-y-4">
      {groups.map((g) => (
        <li key={g.day}>
          <div className="text-xs font-semibold uppercase tracking-tight text-muted-foreground mb-2">
            {g.day}
          </div>
          <ul className="space-y-2 border-l border-border pl-4">
            {g.items.map((e, i) => {
              const isPickup = e.kind === "picked_up";
              return (
                // A load can yield both a pickup and a delivery event, so loadId
                // alone isn't unique within a day — pair it with kind + index.
                <li key={`${e.loadId}-${e.kind}-${i}`} className="text-sm">
                  <span
                    className={`font-medium ${
                      !e.confirmed ? "text-muted-foreground" : isPickup ? "text-primary" : "text-success"
                    }`}
                  >
                    {e.confirmed ? (isPickup ? "Picked up" : "Delivered") : (isPickup ? "Pickup scheduled" : "Delivery scheduled")}
                  </span>{" "}
                  <span className="text-foreground">
                    {e.loadNumber ? `load ${e.loadNumber}` : "a load"}
                  </span>
                  {e.location && (
                    <span className="text-muted-foreground">
                      {" "}
                      {isPickup ? "from" : "to"} {e.location}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ol>
  );
}

// --- profile card -----------------------------------------------------------

/**
 * Inner card. Keyed by driverId at the export site so switching drivers
 * REMOUNTS this — the clean React-Compiler-safe way to drop a half-finished
 * edit on selection change without a setState-in-effect (its edit state is
 * simply reborn empty for the new driver).
 */
