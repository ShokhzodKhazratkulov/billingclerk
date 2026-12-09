"use client";

import { Select as AntdSelect } from "antd";
import { Button } from "@/components/kit/button";
import { useAssignTripResources, useReleaseTrip } from "@/lib/hooks/use-trip-mutations";
import type { Driver } from "@/lib/hooks/load-types";
import type { TripListItem } from "@/lib/trips/types";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-${Date.now()}-${Math.random()}`;
}

/** Board-level decisions that do not require opening the Trip drawer. */
export function TripCardActions({
  trip,
  drivers,
}: {
  trip: TripListItem;
  drivers: Driver[];
}) {
  const release = useReleaseTrip(trip.id);
  const assign = useAssignTripResources(trip.id);
  const pending = release.isPending || assign.isPending;

  if (trip.status === "Ready") {
    return (
      <Button
        size="sm"
        disabled={pending}
        isLoading={release.isPending}
        onClick={() => release.mutate({
          requestId: requestId(),
          expectedVersion: trip.version,
        })}
      >
        Release to driver
      </Button>
    );
  }

  if (trip.status !== "Planning") return null;

  return (
    <AntdSelect
      aria-label={`Reassign driver for ${trip.tripNumber}`}
      size="large"
      className="min-w-44"
      value={trip.driverId}
      allowClear
      showSearch
      optionFilterProp="label"
      placeholder="Assign driver"
      disabled={pending}
      options={drivers
        .filter(({ status }) => status === "Active")
        .map((driver) => ({ value: driver.id, label: driver.name }))}
      onChange={(driverId?: string) => assign.mutate({
        requestId: requestId(),
        expectedVersion: trip.version,
        driverId: driverId ?? null,
        truckId: trip.truckId,
        trailerId: trip.trailerId,
      })}
    />
  );
}
