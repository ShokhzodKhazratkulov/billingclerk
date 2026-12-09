"use client";

import * as React from "react";
import { useIsMutating } from "@tanstack/react-query";
import { Badge, type BadgeVariant } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Clock, MapPin, Route, Sparkle, WarningCircle } from "@/components/kit/icons";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { useMe } from "@/lib/hooks/use-me";
import { RequestJsonError } from "@/lib/hooks/request-json";
import { tripStopReorderMutationKey } from "@/lib/hooks/trip-keys";
import { useTripExperienceRecorder } from "@/lib/hooks/use-trip-experience-recorder";
import { useReorderTripStops } from "@/lib/hooks/use-trip-mutations";
import {
  tripRouteReadsEnabled,
  useTripRoute,
  useTripRouteOptimization,
} from "@/lib/hooks/use-trip-route";
import { formatUSD } from "@/lib/money";
import { canPlanTrips } from "@/lib/trips/permissions";
import {
  METERS_PER_MILE,
  type TripRouteEconomicsProjection,
  type TripRouteMetrics,
  type TripRouteOptimizationPreview,
  type TripRouteReady,
} from "@/lib/trips/route-plan";
import {
  projectTripScheduleRisk,
  scheduledStopsByRisk,
  type TripScheduleRiskState,
} from "@/lib/trips/schedule-risk";
import type { TripDetail } from "@/lib/trips/types";
import dynamic from "next/dynamic";
import { TripCapacityDecision } from "./trip-capacity-decision";
import { TripOpportunityPanel } from "./trip-opportunity-panel";
import { MapboxServiceDisclosure } from "./mapbox-service-disclosure";

const TripRouteMap = dynamic(
  () => import("./trip-route-map").then((mod) => mod.TripRouteMap),
  {
    ssr: false,
    loading: () => <BlockSkeleton className="h-[430px] lg:h-full min-h-[430px]" />,
  }
);

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `route-${Date.now()}-${Math.random()}`;
}

function miles(meters: number | null): string {
  if (meters == null) return "Not measured";
  const value = meters / METERS_PER_MILE;
  return `${value.toLocaleString("en-US", {
    maximumFractionDigits: value < 100 ? 1 : 0,
  })} mi`;
}

function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours === 0) return `${remainder} min`;
  return remainder === 0 ? `${hours} hr` : `${hours} hr ${remainder} min`;
}

function perMile(value: number | null): string {
  return value == null ? "Not available" : `${formatUSD(value)}/mi`;
}

function Metric({
  label,
  value,
  detail,
  tone = "default",
}: {
  label: string;
  value: string;
  detail: string;
  tone?: "default" | "primary" | "warning";
}) {
  const toneClass = tone === "primary"
    ? "border-l-primary bg-primary/5"
    : tone === "warning"
      ? "border-l-warning bg-warning-bg/30"
      : "border-l-border-strong bg-card";
  return (
    <div className={`min-w-0 border-l-2 px-4 py-3 ${toneClass}`}>
      <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
      <p className="mt-1 truncate font-mono text-xl font-black tabular-nums text-foreground">{value}</p>
      <p className="mt-1 truncate text-xs text-muted-foreground">{detail}</p>
    </div>
  );
}

function Metrics({
  metrics,
  economics,
}: {
  metrics: TripRouteMetrics;
  economics: TripRouteEconomicsProjection;
}) {
  return (
    <section aria-label="Live Trip route economics" className="grid grid-cols-2 gap-px bg-border lg:grid-cols-3 xl:grid-cols-5">
      <Metric label="Road miles" value={miles(metrics.totalDistanceMeters)} detail="Complete ordered route" tone="primary" />
      <Metric
        label="Deadhead"
        value={miles(metrics.deadheadDistanceMeters)}
        detail={metrics.deadheadDistanceMeters == null ? "Movement coverage incomplete" : "Every empty leg"}
        tone={metrics.deadheadDistanceMeters && metrics.deadheadDistanceMeters > 0 ? "warning" : "default"}
      />
      <Metric label="Gross / mile" value={perMile(economics.grossPerMileCents)} detail={economics.grossCents == null ? "Gross allocation incomplete" : formatUSD(economics.grossCents)} />
      <Metric label="Contribution / mile" value={perMile(economics.contributionPerMileCents)} detail={economics.projectedContributionCents == null ? (economics.unavailableReason ?? "Pay unavailable") : `${formatUSD(economics.projectedContributionCents)} projected`} />
      <Metric label="Drive time" value={duration(metrics.totalDurationSeconds)} detail="Typical road time" />
    </section>
  );
}

const RISK_LABEL: Record<TripScheduleRiskState, string> = {
  late: "Late",
  at_risk: "At risk",
  on_track: "On track",
  unknown: "Needs timing",
};

function ScheduleRiskPanel({ trip, plan }: { trip: TripDetail; plan: TripRouteReady }) {
  const recordExperience = useTripExperienceRecorder();
  const [expanded, setExpanded] = React.useState(false);
  const recordedVersionRef = React.useRef<number | null>(null);
  const rows = scheduledStopsByRisk(projectTripScheduleRisk({
    plannedStartAt: trip.plannedStartAt,
    actualStartAt: trip.actualStartAt,
    stops: trip.stops,
    route: plan,
  }));
  const appointmentCount = rows.filter(({ reason }) => reason !== "appointment_missing").length;
  React.useEffect(() => {
    if (recordedVersionRef.current === trip.version) return;
    recordedVersionRef.current = trip.version;
    recordExperience({
      eventName: "late_stop_risk_reviewed",
      resultCode: appointmentCount > 0 ? "shown" : "unavailable",
      tripId: trip.id,
      stopCount: rows.length,
    });
  }, [appointmentCount, recordExperience, rows.length, trip.id, trip.version]);
  if (rows.length === 0) return null;
  const stopById = new Map(trip.stops.map((stop) => [stop.id, stop]));
  const visibleRows = expanded ? rows : rows.slice(0, 4);
  return (
    <section className="border-b bg-card" aria-labelledby="trip-schedule-risk-heading">
      <div className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
        <div>
          <p id="trip-schedule-risk-heading" className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">Appointment outlook</p>
          <p className="mt-1 text-sm font-black text-foreground">Best-case drive time, no invented dwell</p>
        </div>
        <div className="text-right">
          <Badge variant={appointmentCount === rows.length ? "success" : "warning"}>{appointmentCount} of {rows.length} stops have windows</Badge>
          <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">Typical driving only—not live traffic. Unknown service time stays unknown.</p>
        </div>
      </div>
      <ul className="grid divide-y lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {visibleRows.map((row) => {
          const stop = stopById.get(row.stopId);
          const badge: BadgeVariant = row.state === "late"
            ? "error"
            : row.state === "at_risk"
              ? "warning"
              : row.state === "on_track"
                ? "success"
                : "outline";
          return (
            <li key={row.stopId} className="flex min-h-[72px] items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-xs font-black text-foreground">{stop?.name ?? "Trip stop"}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {stop?.actualArrivalAt
                    ? `Arrived ${new Date(stop.actualArrivalAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                    : row.reason === "appointment_missing"
                      ? "Add an appointment window"
                      : row.earliestArrivalAt
                    ? `Drive-only earliest ${new Date(row.earliestArrivalAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                    : row.reason === "trip_start_missing"
                      ? "Add a planned start time"
                      : "Arrival cannot be projected yet"}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <Badge variant={badge}>{RISK_LABEL[row.state]}</Badge>
                {row.slackMinutes != null ? <p className="mt-1 font-mono text-xs font-bold tabular-nums text-muted-foreground">{row.slackMinutes >= 0 ? "+" : ""}{row.slackMinutes} min</p> : null}
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length > 4 || appointmentCount < rows.length ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
          <p className="text-xs text-muted-foreground">
            {appointmentCount < rows.length ? "Add missing stop windows on the source loads to improve timing estimates." : `${rows.length} appointment rows available.`}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {appointmentCount < rows.length
              ? trip.loads.map((load) => <Button key={load.id} size="lg" variant="ghost" href={load.billingHref}>Open {load.loadNumber ?? "load"}</Button>)
              : null}
            {rows.length > 4 ? <Button size="lg" variant="ghost" onClick={() => setExpanded((value) => !value)}>{expanded ? "Show fewer stops" : `Show all ${rows.length} stops`}</Button> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function LegRail({
  plan,
  selectedPointId,
  onSelectPoint,
}: {
  plan: TripRouteReady;
  selectedPointId: string | null;
  onSelectPoint: (pointId: string) => void;
}) {
  return (
    <ol className="max-h-[430px] divide-y overflow-y-auto" aria-label="Trip route legs">
      {plan.legs.map((leg) => (
        <li key={`${leg.from.id}-${leg.to.id}`} className="group px-4 py-3">
          <Button
            type="button"
            variant="ghost"
            className="h-auto min-h-11 w-full justify-start rounded-none p-0 text-left hover:bg-transparent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring"
            onClick={() => onSelectPoint(leg.to.id)}
            aria-pressed={selectedPointId === leg.to.id}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-xs font-bold text-foreground">{leg.from.label} → {leg.to.label}</p>
                <p className="mt-1 text-xs text-muted-foreground">{miles(leg.distanceMeters)} · {duration(leg.durationSeconds)}</p>
              </div>
              <Badge variant={leg.loadState === "loaded" ? "info" : leg.loadState === "empty" ? "warning" : "outline"}>
                {leg.loadState === "unknown" ? "Coverage missing" : `${leg.onboardUnits} onboard`}
              </Badge>
            </div>
          </Button>
        </li>
      ))}
    </ol>
  );
}

function SuggestionBanner({
  current,
  preview,
  applying,
  onApply,
  onDismiss,
}: {
  current: TripRouteReady;
  preview: TripRouteOptimizationPreview | undefined;
  applying: boolean;
  onApply: () => void;
  onDismiss: () => void;
}) {
  if (!preview) return null;
  const secondsSaved = Math.max(
    0,
    current.metrics.totalDurationSeconds - preview.suggested.metrics.totalDurationSeconds
  );
  const metersSaved = Math.max(
    0,
    current.metrics.totalDistanceMeters - preview.suggested.metrics.totalDistanceMeters
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-primary/25 bg-primary/8 px-5 py-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Sparkle className="size-4" />
        </span>
        <div>
          <p className="text-sm font-black text-foreground">
            {preview.changed ? "Faster stop order ready to review" : "Your current stop order wins"}
          </p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {preview.changed
              ? `${duration(secondsSaved)} and ${miles(metersSaved)} saved while every pickup stays before its delivery.`
              : "No safer duration improvement was found with the first and final route points fixed."}
          </p>
        </div>
      </div>
      <div className="flex gap-2">
        <Button size="lg" variant="outline" onClick={onDismiss}>Keep current</Button>
        {preview.changed && (
          <Button size="lg" isLoading={applying} disabled={applying} onClick={onApply}>
            Apply suggested order
          </Button>
        )}
      </div>
    </div>
  );
}

export function TripRoutePanel({
  trip,
  selectedStopId,
  onSelectStop,
}: {
  trip: TripDetail;
  selectedStopId?: string | null;
  onSelectStop?: (stopId: string) => void;
}) {
  const reorder = useReorderTripStops(trip.id);
  const reordersInFlight = useIsMutating({
    mutationKey: tripStopReorderMutationKey(trip.id),
  });
  const routeQuery = useTripRoute(trip.id, trip.version, trip.routeSourceFingerprint, {
    enabled: tripRouteReadsEnabled(reordersInFlight),
  });
  const optimization = useTripRouteOptimization(trip.id, trip.version);
  const meQuery = useMe();
  const recordExperience = useTripExperienceRecorder();
  const [localSelection, setLocalSelection] = React.useState<string | null>(
    selectedStopId ?? null
  );
  React.useEffect(() => {
    setLocalSelection(selectedStopId ?? null);
  }, [selectedStopId]);
  const selectedPointId = localSelection;
  const selectPoint = React.useCallback((pointId: string) => {
    setLocalSelection(pointId);
    if (trip.stops.some(({ id }) => id === pointId)) onSelectStop?.(pointId);
  }, [onSelectStop, trip.stops]);

  const plan = routeQuery.data;
  if (routeQuery.isLoading && !plan) return <BlockSkeleton className="h-[560px]" />;
  if (routeQuery.error && !plan) {
    return (
      <div className="space-y-4">
        <QueryError message={routeQuery.error.message} onRetry={() => void routeQuery.refetch()} />
        <Card className="gap-0 overflow-hidden p-0 shadow-none">
          <TripCapacityDecision capacity={trip.capacity} stops={trip.stops} />
        </Card>
      </div>
    );
  }
  if (!plan) return <BlockSkeleton className="h-[560px]" />;
  if (plan.status === "incomplete") {
    return (
      <Card className="gap-0 overflow-hidden p-0 shadow-none">
        {routeQuery.error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b bg-error-bg px-5 py-3 text-xs font-semibold text-error">
            <span>Couldn&apos;t refresh the route. The last reviewed route status remains visible.</span>
            <Button size="lg" variant="secondary" isLoading={routeQuery.isFetching} disabled={routeQuery.isFetching} onClick={() => void routeQuery.refetch()}>Retry</Button>
          </div>
        ) : null}
        <div className="flex items-start gap-3 border-b bg-warning-bg/35 px-5 py-5">
          <WarningCircle className="mt-0.5 shrink-0 text-warning" />
          <div>
            <p className="font-bold text-foreground">
              {plan.reason === "not_enough_points" ? "Add at least two route points" : "Route needs exact coordinates"}
            </p>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              Haulspan will not skip an unresolved stop and publish a shorter, misleading route.
            </p>
          </div>
        </div>
        {plan.missingPoints.length > 0 && (
          <ul className="divide-y">
            {plan.missingPoints.map((point) => (
              <li key={point.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div>
                  <p className="text-sm font-semibold text-foreground"><MapPin className="mr-1 inline size-4" />{point.label}</p>
                  <p className="mt-1 text-xs text-muted-foreground">Add or correct the source load address, then refresh the route.</p>
                </div>
                {point.loadIds.length === 1 && (
                  <Button size="lg" variant="outline" href={`/billing?load=${encodeURIComponent(point.loadIds[0])}`}>Open load</Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="border-t px-5 py-4">
          <Button size="lg" variant="outline" isLoading={routeQuery.isFetching} disabled={routeQuery.isFetching} onClick={() => void routeQuery.refetch()}>Recheck route</Button>
        </div>
        <TripCapacityDecision capacity={trip.capacity} stops={trip.stops} />
      </Card>
    );
  }
  const preview = optimization.data?.tripVersion === trip.version
    ? optimization.data
    : undefined;
  const displayedPlan = preview?.suggested ?? plan;
  const canManage = canPlanTrips(meQuery.data?.role);
  const canPlan = trip.status === "Planning" && canManage;

  return (
    <Card className="gap-0 overflow-hidden p-0 shadow-none">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b bg-[#07111f] px-5 py-4 text-white">
        <div>
          <p className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-[#7fb2ff]">Live route intelligence</p>
          <h3 className="mt-1 text-base font-black">Every mile tied to the manifest</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {canPlan && (
            <Button
              size="lg"
              variant="outline"
              className="border-white/25 bg-white/10 text-white hover:bg-white/20 hover:text-white"
              isLoading={optimization.isPending}
              disabled={optimization.isPending}
              onClick={() => optimization.mutate(undefined, {
                onSuccess: (result) => recordExperience({
                  eventName: "route_optimization_completed",
                  resultCode: result.changed ? "succeeded" : "unchanged",
                  tripId: trip.id,
                  stopCount: trip.stops.length,
                }),
                onError: (error) => recordExperience({
                  eventName: "route_optimization_completed",
                  resultCode: error instanceof RequestJsonError && error.status === 409 ? "stale" : "failed",
                  tripId: trip.id,
                  stopCount: trip.stops.length,
                }),
              })}
            >
              <Sparkle /> Suggest a faster order
            </Button>
          )}
        </div>
      </header>
      {routeQuery.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b bg-error-bg px-5 py-3 text-xs font-semibold text-error">
          <span>Couldn&apos;t refresh the route. The last complete route and economics remain visible.</span>
          <Button size="lg" variant="secondary" isLoading={routeQuery.isFetching} disabled={routeQuery.isFetching} onClick={() => void routeQuery.refetch()}>Retry</Button>
        </div>
      ) : null}
      {optimization.error && (
        <div className="border-b bg-error-bg px-5 py-3 text-xs font-semibold text-error">
          {optimization.error.message}
        </div>
      )}
      <SuggestionBanner
        current={plan}
        preview={preview}
        applying={reorder.isPending}
        onDismiss={() => optimization.reset()}
        onApply={() => reorder.mutate({
          requestId: requestId(),
          expectedVersion: trip.version,
          stopIds: preview?.suggestedStopIds ?? [],
        }, { onSuccess: () => optimization.reset() })}
      />
      <ScheduleRiskPanel trip={trip} plan={displayedPlan} />
      <Metrics metrics={displayedPlan.metrics} economics={displayedPlan.economics} />
      <TripCapacityDecision plan={displayedPlan} />
      <TripOpportunityPanel tripId={trip.id} tripVersion={trip.version} canPlan={canPlan} canManage={canManage} />
      <div className="grid min-h-[430px] lg:grid-cols-[minmax(0,1fr)_340px]">
        <TripRouteMap
          publicToken={displayedPlan.map.publicToken}
          styleUrl={displayedPlan.map.styleUrl}
          points={displayedPlan.points}
          legs={displayedPlan.legs}
          selectedPointId={selectedPointId}
          onSelectPoint={selectPoint}
          className="h-[430px] lg:h-full"
        />
        <aside className="border-t bg-card lg:border-l lg:border-t-0" aria-label="Route leg manifest">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">Leg manifest</p>
              <p className="mt-1 text-sm font-bold text-foreground">{plan.legs.length} road legs</p>
            </div>
            <Route className="text-primary" />
          </div>
          <LegRail plan={displayedPlan} selectedPointId={selectedPointId} onSelectPoint={selectPoint} />
        </aside>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t bg-muted/25 px-5 py-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><Clock className="size-3.5" />Calculated {new Date(displayedPlan.generatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
        <MapboxServiceDisclosure service="Directions" />
      </footer>
    </Card>
  );
}
