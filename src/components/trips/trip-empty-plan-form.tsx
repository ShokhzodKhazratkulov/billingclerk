"use client";

import * as React from "react";
import { Segmented, Select as AntdSelect } from "antd";
import { FleetSelector } from "@/components/fleet-selector";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Calendar, Clock, Route, Sparkle } from "@/components/kit/icons";
import { Input } from "@/components/kit/input";
import type { Driver } from "@/lib/hooks/load-types";
import { useTripPlanningCandidates } from "@/lib/hooks/use-trip-planning-candidates";
import { useCreateTrip } from "@/lib/hooks/use-trip-mutations";
import { toDayStringInTimeZone } from "@/lib/date-utils";
import type { TripLocationSelection } from "@/lib/trips/location-search-contract";
import { planTripTiming, type TripTimingMode } from "@/lib/trips/create-plan";
import type { TripMutationResponse } from "@/lib/trips/types";
import { TripPlaceSearchField } from "./trip-place-search-field";
import { TripPlanningCandidateShelf } from "./trip-planning-candidate-shelf";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-${Date.now()}-${Math.random()}`;
}

function todayDay(): string {
  return toDayStringInTimeZone(
    new Date(),
    Intl.DateTimeFormat().resolvedOptions().timeZone
  );
}

function exactDefault(day: string, time: "08:00" | "17:00"): string {
  return day ? `${day}T${time}` : "";
}

export function TripEmptyPlanForm({
  drivers,
  driversLoading,
  driversError,
  onRetryDrivers,
  onCreated,
}: {
  drivers: Driver[];
  driversLoading: boolean;
  driversError: Error | null;
  onRetryDrivers: () => void;
  onCreated: (receipt: TripMutationResponse) => void;
}) {
  const [name, setName] = React.useState("");
  const [driverId, setDriverId] = React.useState<string | null>(null);
  const [truckId, setTruckId] = React.useState<string | null>(null);
  const [trailerId, setTrailerId] = React.useState<string | null>(null);
  const [timingMode, setTimingMode] = React.useState<TripTimingMode>("day");
  const [day, setDay] = React.useState("");
  const [startLocal, setStartLocal] = React.useState("");
  const [endLocal, setEndLocal] = React.useState("");
  const [startAnchor, setStartAnchor] = React.useState<TripLocationSelection | null>(null);
  const [endAnchor, setEndAnchor] = React.useState<TripLocationSelection | null>(null);
  const [submitted, setSubmitted] = React.useState(false);
  const [selectedCandidateIds, setSelectedCandidateIds] = React.useState<string[]>([]);
  const create = useCreateTrip();
  const candidateInventory = useTripPlanningCandidates({
    scope: "unassigned",
    status: "Active",
    limit: 50,
  });
  const candidateItems = React.useMemo(
    () => candidateInventory.data?.pages.flatMap(({ items }) => items) ?? [],
    [candidateInventory.data]
  );
  const selectedCandidateSet = React.useMemo(
    () => new Set(selectedCandidateIds),
    [selectedCandidateIds]
  );
  const candidateSelections = candidateItems
    .filter(({ id }) => selectedCandidateSet.has(id))
    .map(({ id, version }) => ({ id, expectedVersion: version }));

  React.useEffect(() => setDay(todayDay()), []);
  const timing = planTripTiming({ mode: timingMode, day, startLocal, endLocal });
  const selectedDriver = drivers.find((driver) => driver.id === driverId);
  const durableAnchors =
    (startAnchor == null || startAnchor.storage === "permanent") &&
    (endAnchor == null || endAnchor.storage === "permanent");

  const chooseDriver = (nextDriverId?: string) => {
    const next = nextDriverId ?? null;
    const driver = drivers.find(({ id }) => id === next);
    setDriverId(next);
    if (driver) {
      setTruckId(driver.truckId);
      setTrailerId(driver.trailerId);
    }
  };
  const chooseTiming = (next: TripTimingMode) => {
    setTimingMode(next);
    if (next === "exact") {
      setStartLocal((current) => current || exactDefault(day || todayDay(), "08:00"));
      setEndLocal((current) => current || exactDefault(day || todayDay(), "17:00"));
    }
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!timing.ok || !durableAnchors || name.trim().length > 120) return;
    create.mutate({
      requestId: requestId(),
      name: name.trim() || null,
      driverId,
      truckId,
      trailerId,
      plannedStartAt: timing.plannedStartAt,
      plannedEndAt: timing.plannedEndAt,
      startAnchorReceipt: startAnchor?.receipt ?? null,
      endAnchorReceipt: endAnchor?.receipt ?? null,
      candidateSelections,
    }, { onSuccess: onCreated });
  };
  const timingError = submitted && !timing.ok ? timing : null;
  const anchorError = submitted && !durableAnchors;

  return (
    <form className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]" onSubmit={submit}>
      <div className="space-y-5">
        <Card className="gap-5 shadow-none">
          <div className="flex items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
              <Sparkle className="size-5" />
            </span>
            <div>
              <h3 className="text-base font-black text-foreground">Start with the plan you actually have</h3>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">
                Only the Trip shell is created. Driver, equipment, timing, and anchors are all optional and can be finalized before release.
              </p>
            </div>
          </div>

          <label htmlFor="trip-shell-name" className="text-xs font-bold text-foreground">
            Trip name <span className="font-normal text-muted-foreground">· optional</span>
            <Input
              id="trip-shell-name"
              className="mt-1"
              uiSize="lg"
              value={name}
              maxLength={120}
              placeholder="e.g., Northeast auction loop"
              onChange={(event) => setName(event.target.value)}
            />
          </label>

          <div>
            <p className="text-xs font-bold text-foreground">Timing</p>
            <Segmented<TripTimingMode>
              className="mt-1"
              block
              aria-label="Trip timing"
              value={timingMode}
              onChange={chooseTiming}
              options={[
                { value: "day", label: "Day plan" },
                { value: "exact", label: "Exact times" },
                { value: "later", label: "Schedule later" },
              ]}
            />
            {timingMode === "day" ? (
              <label htmlFor="trip-shell-day" className="mt-4 block text-xs font-bold text-foreground">
                Trip day
                <Input
                  id="trip-shell-day"
                  className="mt-1"
                  uiSize="lg"
                  type="date"
                  value={day}
                  aria-invalid={timingError?.field === "day"}
                  aria-describedby={timingError?.field === "day" ? "trip-shell-day-error" : undefined}
                  onChange={(event) => setDay(event.target.value)}
                />
                {timingError?.field === "day" ? <span id="trip-shell-day-error" role="alert" className="mt-1.5 block text-xs text-error">{timingError.message}</span> : null}
              </label>
            ) : timingMode === "exact" ? (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label htmlFor="trip-shell-start" className="text-xs font-bold text-foreground">
                  Starts
                  <Input
                    id="trip-shell-start"
                    className="mt-1"
                    uiSize="lg"
                    type="datetime-local"
                    value={startLocal}
                    aria-invalid={timingError?.field === "startLocal"}
                    aria-describedby={timingError?.field === "startLocal" ? "trip-shell-start-error" : undefined}
                    onChange={(event) => setStartLocal(event.target.value)}
                  />
                  {timingError?.field === "startLocal" ? <span id="trip-shell-start-error" role="alert" className="mt-1.5 block text-xs text-error">{timingError.message}</span> : null}
                </label>
                <label htmlFor="trip-shell-end" className="text-xs font-bold text-foreground">
                  Ends <span className="font-normal text-muted-foreground">· optional</span>
                  <Input
                    id="trip-shell-end"
                    className="mt-1"
                    uiSize="lg"
                    type="datetime-local"
                    value={endLocal}
                    aria-invalid={timingError?.field === "endLocal"}
                    aria-describedby={timingError?.field === "endLocal" ? "trip-shell-end-error" : undefined}
                    onChange={(event) => setEndLocal(event.target.value)}
                  />
                  {timingError?.field === "endLocal" ? <span id="trip-shell-end-error" role="alert" className="mt-1.5 block text-xs text-error">{timingError.message}</span> : null}
                </label>
              </div>
            ) : (
              <div className="mt-4 flex items-start gap-2 rounded-lg bg-info-bg px-3 py-3 text-xs leading-5 text-info">
                <Clock className="mt-0.5 size-4 shrink-0" />
                The Trip stays unscheduled until dispatch is ready to set its operating window.
              </div>
            )}
          </div>
        </Card>

        <Card className="gap-4 shadow-none">
          <div className="flex items-start gap-3">
            <Route className="mt-0.5 size-5 shrink-0 text-primary" />
            <div>
              <h3 className="text-sm font-black text-foreground">Route anchors</h3>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">Optional home yard, first city, or destination. Stops can still come entirely from freight.</p>
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <TripPlaceSearchField id="trip-shell-start-anchor" label="Start anchor · optional" value={startAnchor} onChange={setStartAnchor} />
            <TripPlaceSearchField id="trip-shell-end-anchor" label="End anchor · optional" value={endAnchor} onChange={setEndAnchor} />
          </div>
          {anchorError ? (
            <p role="alert" className="rounded-lg bg-warning-bg px-3 py-3 text-xs font-semibold leading-5 text-warning">
              Choose a full street-address result for each saved anchor, or clear the temporary planning result.
            </p>
          ) : null}
        </Card>

        <TripPlanningCandidateShelf
          scope="unassigned"
          items={candidateItems}
          selectedIds={selectedCandidateIds}
          onSelectedIdsChange={setSelectedCandidateIds}
          loading={candidateInventory.isLoading}
          error={candidateInventory.error}
          onRetry={() => void candidateInventory.refetch()}
          hasNextPage={candidateInventory.hasNextPage === true}
          loadingMore={candidateInventory.isFetchingNextPage}
          onLoadMore={() => void candidateInventory.fetchNextPage()}
        />
      </div>

      <aside className="space-y-4" aria-label="Optional Trip assignment">
        <Card className="gap-4 shadow-none">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">Optional assignment</p>
            <p className="mt-1 text-sm font-black text-foreground">Driver and rig</p>
          </div>
          <div className="text-xs font-semibold text-muted-foreground">
            <span id="trip-shell-driver-label">Driver</span>
            <AntdSelect
              className="mt-1 h-10 w-full"
              value={driverId}
              allowClear
              loading={driversLoading}
              placeholder="Assign later"
              aria-labelledby="trip-shell-driver-label"
              options={drivers.filter(({ status }) => status === "Active").map((driver) => ({ value: driver.id, label: driver.name }))}
              onChange={chooseDriver}
            />
          </div>
          <FleetSelector kind="truck" label="Truck" selectedId={truckId} selectedUnitNumber={selectedDriver?.truck?.unitNumber ?? null} onAssign={(value) => setTruckId(value || null)} />
          <FleetSelector kind="trailer" label="Trailer" selectedId={trailerId} selectedUnitNumber={selectedDriver?.trailer?.unitNumber ?? null} onAssign={(value) => setTrailerId(value || null)} />
          {driversError ? (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-lg bg-error-bg px-3 py-3 text-xs text-error">
              <span>Couldn&apos;t refresh active drivers.</span>
              <Button size="sm" variant="secondary" onClick={onRetryDrivers}>Retry</Button>
            </div>
          ) : null}
        </Card>

        <Card className="gap-3 border-primary/25 bg-primary/[0.035] shadow-none">
          <div className="flex items-start gap-2">
            <Calendar className="mt-0.5 size-4 shrink-0 text-primary" />
            <p className="text-xs leading-5 text-muted-foreground">
              Unlike a freight-first build, this creates an editable Planning Trip with zero loads. Nothing is released to a driver automatically.
            </p>
          </div>
          {candidateSelections.length > 0 ? (
            <p className="rounded-lg bg-info-bg px-3 py-3 text-xs font-semibold leading-5 text-info">
              {candidateSelections.length} saved candidate{candidateSelections.length === 1 ? " will" : "s will"} attach to this Planning Trip without creating Billing records.
            </p>
          ) : null}
          <Button className="w-full" size="lg" type="submit" isLoading={create.isPending}>
            Create flexible Trip plan
          </Button>
        </Card>
      </aside>
    </form>
  );
}
