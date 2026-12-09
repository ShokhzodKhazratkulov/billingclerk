"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Drawer } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Input } from "@/components/kit/input";
import { PageHeader } from "@/components/kit/page-header";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { useFleet } from "@/lib/hooks/use-fleet";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useIsBelow } from "@/lib/hooks/use-media-query";
import { useTrips } from "@/lib/hooks/use-trips";
import { useUnplannedFreight } from "@/lib/hooks/use-unplanned-freight";
import { useMe } from "@/lib/hooks/use-me";
import { useTripPilot, useRecordTripPilotSurface } from "@/lib/hooks/use-trip-pilot";
import { useTripSettings } from "@/lib/hooks/use-trip-settings";
import {
  normalizeTripFilterDay,
  tripFilterDay,
  tripFilterDayNotice,
  tripFilterEndIso,
  tripFilterStartIso,
} from "@/lib/trips/filter-dates";
import { canPlanTrips } from "@/lib/trips/permissions";
import type { TripListQuery } from "@/lib/trips/contract";
import { ACTIVE_TRIP_STATUSES, TRIP_STATUSES, tripStatusSchema } from "@/lib/trips/vocabulary";
import { TripCard } from "./trip-card";
import { TripCardActions } from "./trip-card-actions";
import { TripAnalyticsPanel } from "./trip-analytics-panel";
import { TripDetailDrawer } from "./trip-detail-drawer";
import { tripFreightDrawerBodyStyle } from "./trip-drawer-styles";
import { UnplannedFreightRail } from "./unplanned-freight-rail";
import { TripBuilderDrawer } from "./trip-builder-drawer";

function Metric({ label, value, accent }: { label: string; value: number; accent?: boolean }) {
  return (
    <div className={`border-l-2 px-3 py-3 sm:px-4 ${accent ? "border-primary bg-primary/5" : "border-border-strong bg-muted/25"}`}>
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-xl font-bold tabular-nums text-foreground sm:text-2xl">{value}</p>
    </div>
  );
}

function Filters({
  status,
  driverId,
  fromDay,
  toDay,
  drivers,
  notices,
  onChange,
  onClear,
}: {
  status: string;
  driverId: string;
  fromDay: string;
  toDay: string;
  drivers: Array<{ id: string; name: string }>;
  notices: string[];
  onChange: (key: "status" | "driver" | "from" | "to", value: string) => void;
  onClear: () => void;
}) {
  const hasFilters = Boolean(status || driverId || fromDay || toDay);
  return (
    <Card className="mb-5 gap-3 px-4 py-4 shadow-none">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-44 flex-1 text-sm font-semibold text-muted-foreground">
          <span>Status</span>
          <Select value={status || "all"} onValueChange={(value) => onChange("status", value === "all" ? "" : value)}>
            <SelectTrigger className="mt-1 min-h-11 w-full" aria-label="Trip status filter"><SelectValue placeholder="All statuses" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {TRIP_STATUSES.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-44 flex-1 text-sm font-semibold text-muted-foreground">
          <span>Driver</span>
          <Select value={driverId || "all"} onValueChange={(value) => onChange("driver", value === "all" ? "" : value)}>
            <SelectTrigger className="mt-1 min-h-11 w-full" aria-label="Trip driver filter"><SelectValue placeholder="All drivers" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All drivers</SelectItem>
              {drivers.map((driver) => <SelectItem key={driver.id} value={driver.id}>{driver.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <label htmlFor="trip-filter-from" className="min-w-40 flex-1 text-sm font-semibold text-muted-foreground">
          Starts on or after
          <Input id="trip-filter-from" className="mt-1 min-h-11" type="date" value={fromDay} onChange={(event) => onChange("from", event.target.value)} />
        </label>
        <label htmlFor="trip-filter-to" className="min-w-40 flex-1 text-sm font-semibold text-muted-foreground">
          Starts on or before
          <Input id="trip-filter-to" className="mt-1 min-h-11" type="date" value={toDay} onChange={(event) => onChange("to", event.target.value)} />
        </label>
        {hasFilters && <Button size="sm" variant="ghost" className="min-h-11" onClick={onClear}>Clear filters</Button>}
      </div>
      {notices.length > 0 && (
        <ul role="status" className="space-y-1 border-l-2 border-warning bg-warning-bg px-3 py-2 text-xs font-semibold text-warning">
          {notices.map((notice) => <li key={notice}>{notice}</li>)}
        </ul>
      )}
    </Card>
  );
}

function safeStatus(value: string | null): TripListQuery["status"] {
  const parsed = tripStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function TripCommandBoard({ initialTripId = null }: { initialTripId?: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const status = searchParams.get("status") ?? "";
  const driverId = searchParams.get("driver") ?? "";
  const fromDay = searchParams.get("from") ?? "";
  const toDay = searchParams.get("to") ?? "";
  const selectedTripId = searchParams.get("trip") ?? initialTripId;
  const isPhone = useIsBelow("md");
  const [builderOpen, setBuilderOpen] = React.useState(false);
  const [freightOpen, setFreightOpen] = React.useState(false);
  const [insightsOpen, setInsightsOpen] = React.useState(false);

  // Same normalization for a typed date and a deep-linked ?from=/?to= param.
  const fromState = React.useMemo(() => normalizeTripFilterDay(fromDay), [fromDay]);
  const toState = React.useMemo(() => normalizeTripFilterDay(toDay), [toDay]);
  const filterNotices = React.useMemo(() => [
    tripFilterDayNotice(fromState, "Starts on or after"),
    tripFilterDayNotice(toState, "Starts on or before"),
  ].filter((notice): notice is string => notice != null), [fromState, toState]);

  const filters = React.useMemo<TripListQuery>(() => ({
    status: safeStatus(status),
    driverId: driverId || undefined,
    plannedFrom: tripFilterStartIso(tripFilterDay(fromState)),
    plannedTo: tripFilterEndIso(tripFilterDay(toState)),
  }), [driverId, fromState, status, toState]);

  const tripsQuery = useTrips(filters);
  const freightQuery = useUnplannedFreight();
  const fleetQuery = useFleet();
  const driversQuery = useDrivers();
  const meQuery = useMe();
  const settingsQuery = useTripSettings();
  const tripsEnabled = settingsQuery.data?.tripsEnabled === true;
  const pilotQuery = useTripPilot({ enabled: tripsEnabled && insightsOpen });
  useRecordTripPilotSurface("TripBoard", tripsEnabled);
  const trips = tripsQuery.data ?? [];
  const metricTrips = trips;
  const freight = freightQuery.data ?? { items: [], eligibleCount: 0 };
  const fleet = fleetQuery.data ?? { trucks: [], trailers: [] };

  const replaceParam = React.useCallback((key: "status" | "driver" | "from" | "to", value: string) => {
    const next = new URLSearchParams(searchParams.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }, [pathname, router, searchParams]);

  const clearFilters = React.useCallback(() => {
    const next = new URLSearchParams(searchParams.toString());
    for (const key of ["status", "driver", "from", "to"]) next.delete(key);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }, [pathname, router, searchParams]);

  const openTrip = React.useCallback((id: string) => {
    const next = new URLSearchParams(searchParams.toString());
    next.set("trip", id);
    router.push(`/trips?${next.toString()}`, { scroll: false });
  }, [router, searchParams]);

  const closeTrip = React.useCallback(() => {
    const next = new URLSearchParams(searchParams.toString());
    next.delete("trip");
    router.push(`/trips${next.size ? `?${next.toString()}` : ""}`, { scroll: false });
  }, [router, searchParams]);

  const activeTripCount = metricTrips.filter((trip) =>
    ACTIVE_TRIP_STATUSES.some((activeStatus) => activeStatus === trip.status)
  ).length;
  const awaitingReleaseCount = metricTrips.filter((trip) => trip.status === "Ready").length;
  const exceptionTripCount = metricTrips.filter((trip) => trip.exceptionCount > 0).length;
  const availableEquipmentCount =
    fleet.trucks.filter((truck) => truck.status === "Active").length +
    fleet.trailers.filter((trailer) => trailer.status === "Active").length;
  const canPlan = tripsEnabled && canPlanTrips(meQuery.data?.role);
  const pilot = pilotQuery.data;

  return (
    // The page-frame contract (globals.css) is the ONE authority for a TMS
    // workspace's gutter, max width, and vertical rhythm — the same wrapper
    // dispatch-board and billing-view land their bodies on. This board formerly
    // carried a bare `mx-auto max-w-[1720px]`: no padding at all, so /trips was
    // the only AppShell surface whose content ran edge-to-edge against the shell
    // (AppShell's Content applies no padding by design). It also overshot
    // --spacing-content-max (1600px); the frame's token width is the intended
    // correction. Trips has no sticky page toolbar between heading and body, so
    // a single frame wraps the whole board rather than the heading/frame split
    // dispatch and billing need.
    <div data-trip-command-board className="haulspan-page-frame">
      <PageHeader
        title="Trips"
        description="Plan, release, and monitor each driver's day as one ordered run."
        className="mb-6"
        actions={
          <div className="flex items-center gap-2">
            {!canPlan && (
              <Badge variant="info">{tripsEnabled ? "Read-only" : "Trip planning off"}</Badge>
            )}
            {canPlan && (
              <Button className="min-h-11" onClick={() => setBuilderOpen(true)}>
                Plan Trip
              </Button>
            )}
          </div>
        }
      />

      {(settingsQuery.data?.invalidKeys.length ?? 0) > 0 && (
        <Card className="mb-5 gap-1 border-l-2 border-l-warning bg-warning-bg px-4 py-3 shadow-none">
          <p className="text-sm font-bold text-warning">Trip settings need attention</p>
          <p className="text-sm text-muted-foreground">Invalid stored values were rejected and restrictive defaults are active.</p>
        </Card>
      )}

      <section aria-label="Trip operations metrics" className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        <Metric label="Active trips" value={activeTripCount} accent />
        <Metric label="Awaiting release" value={awaitingReleaseCount} />
        <Metric label="Unplanned loads" value={freight.eligibleCount} />
        <Metric label="Equipment available" value={availableEquipmentCount} />
        <Metric label="Trips with exceptions" value={exceptionTripCount} />
      </section>

      <Filters
        status={status}
        driverId={driverId}
        fromDay={fromDay}
        toDay={toDay}
        drivers={driversQuery.data ?? []}
        notices={filterNotices}
        onChange={replaceParam}
        onClear={clearFilters}
      />

      <div data-trip-workspace className="grid items-start gap-6 xl:grid-cols-[320px_minmax(0,1fr)]">
        <section
          className="min-w-0 xl:col-start-2 xl:row-start-1"
          aria-labelledby="trip-list-heading"
        >
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-primary">Active runs</p>
              <h2 id="trip-list-heading" className="mt-1 text-base font-bold text-foreground">Current Trips</h2>
            </div>
            {!tripsQuery.isLoading && <span className="text-sm tabular-nums text-muted-foreground">{trips.length} shown</span>}
          </div>
          {tripsQuery.isLoading ? (
            <div className="space-y-4"><BlockSkeleton className="h-72" /><BlockSkeleton className="h-72" /></div>
          ) : tripsQuery.error ? (
            <QueryError message={tripsQuery.error.message} onRetry={() => void tripsQuery.refetch()} />
          ) : trips.length === 0 ? (
            <Card className="gap-2 border-dashed px-6 py-16 text-center shadow-none">
              <p className="text-base font-semibold text-foreground">No Trips match this view</p>
              <p className="text-sm text-muted-foreground">
                {status || driverId || fromDay || toDay ? "Clear the filters to see the full board." : "The first planned driver-day run will appear here."}
              </p>
            </Card>
          ) : (
            <div className="space-y-4">
              {trips.map((trip) => (
                <TripCard
                  key={trip.id}
                  trip={trip}
                  onOpen={() => openTrip(trip.id)}
                  actions={canPlan ? (
                    <TripCardActions trip={trip} drivers={driversQuery.data ?? []} />
                  ) : undefined}
                />
              ))}
            </div>
          )}
        </section>
        {isPhone ? (
          <Button
            variant="outline"
            className="min-h-11 w-full justify-between"
            aria-haspopup="dialog"
            onClick={() => setFreightOpen(true)}
          >
            <span>Review unplanned freight</span>
            <Badge variant="info">{freight.eligibleCount} ready</Badge>
          </Button>
        ) : (
          <div className="hidden min-w-0 md:block xl:col-start-1 xl:row-start-1">
            <UnplannedFreightRail
              items={freight.items}
              eligibleCount={freight.eligibleCount}
              isLoading={freightQuery.isLoading}
              error={freightQuery.error}
              onRetry={() => void freightQuery.refetch()}
            />
          </div>
        )}
      </div>

      {isPhone && (
        <Drawer
          open={freightOpen}
          onClose={() => setFreightOpen(false)}
          placement="bottom"
          size="min(82vh, 720px)"
          title={null}
          aria-labelledby="mobile-unplanned-freight-heading"
          destroyOnHidden
          styles={{
            body: tripFreightDrawerBodyStyle,
            close: { minWidth: 44, minHeight: 44 },
          }}
        >
          <UnplannedFreightRail
            headingId="mobile-unplanned-freight-heading"
            items={freight.items}
            eligibleCount={freight.eligibleCount}
            isLoading={freightQuery.isLoading}
            error={freightQuery.error}
            onRetry={() => void freightQuery.refetch()}
          />
        </Drawer>
      )}

      <details
        className="mt-6 overflow-hidden rounded-lg border border-border bg-card"
        open={insightsOpen}
        onToggle={(event) => setInsightsOpen(event.currentTarget.open)}
      >
        <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 px-5 py-3 marker:hidden">
          <div>
            <p className="font-semibold text-foreground">Performance and pilot</p>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Revenue, service levels, equipment contribution, and pilot progress.
            </p>
          </div>
          <Badge variant="outline">{insightsOpen ? "Hide" : "View"}</Badge>
        </summary>
        <div className="border-t border-border px-4 pt-4 sm:px-5">
          {tripsEnabled && pilot && (
            <Card className="mb-4 flex-row items-center justify-between gap-4 border-l-2 border-l-primary px-4 py-3 shadow-none">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.12em] text-primary">Trip pilot</p>
                <p className="mt-1 text-sm font-bold text-foreground">
                  {pilot.status === "not_started" ? "Starts with the first Trip-board use"
                    : pilot.status === "collecting" ? `Day ${pilot.daysObserved} of 28`
                      : pilot.status === "pass" ? "Pilot thresholds passed"
                        : "Pilot abort threshold reached"}
                </p>
              </div>
              <Badge variant={pilot.status === "pass" ? "success" : pilot.status === "abort" ? "error" : "outline"}>
                {pilot.medianLoadsPerTrip == null ? "No completed sample" : `${pilot.medianLoadsPerTrip.toFixed(1)} median loads`}
              </Badge>
            </Card>
          )}
          <TripAnalyticsPanel filters={filters} enabled={insightsOpen} />
        </div>
      </details>
      <TripDetailDrawer tripId={selectedTripId} onClose={closeTrip} />
      <TripBuilderDrawer open={builderOpen} onClose={() => setBuilderOpen(false)} onOpenTrip={openTrip} />
    </div>
  );
}
