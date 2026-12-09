"use client";

import * as React from "react";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { MapPin, WarningCircle } from "@/components/kit/icons";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { formatUSD } from "@/lib/money";
import type { TripScenarioPreview } from "@/lib/trips/scenario-contract";
import type {
  TripScenarioRouteDelta,
  TripScenarioRouteReady,
  TripScenarioRouteResponse,
} from "@/lib/trips/scenario-route-contract";
import dynamic from "next/dynamic";
import { METERS_PER_MILE } from "@/lib/trips/route-plan";
import { MapboxServiceDisclosure } from "./mapbox-service-disclosure";

const TripRouteMap = dynamic(
  () => import("./trip-route-map").then((mod) => mod.TripRouteMap),
  {
    ssr: false,
    loading: () => <BlockSkeleton className="h-full min-h-[360px]" />,
  }
);

function miles(meters: number): string {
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

function perMile(cents: number | null): string {
  return cents == null ? "Not available" : `${formatUSD(cents)}/mi`;
}

function signedMiles(meters: number): string {
  if (meters === 0) return "No change";
  return `${meters > 0 ? "+" : "−"}${miles(Math.abs(meters))}`;
}

function signedMoney(cents: number | null): string {
  if (cents == null) return "Not available";
  if (cents === 0) return "No change";
  return `${cents > 0 ? "+" : "−"}${formatUSD(Math.abs(cents))}`;
}

function RouteMetric({ label, value, detail }: {
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <div className="min-w-0 bg-card px-3 py-3">
      <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
      <p className="mt-1 truncate font-mono text-lg font-black tabular-nums text-foreground">{value}</p>
      <p className="mt-1 truncate text-xs text-muted-foreground">{detail}</p>
    </div>
  );
}

function ReadyRoute({
  route,
  map,
}: {
  route: TripScenarioRouteReady;
  map: TripScenarioRouteResponse["map"];
}) {
  const [selectedPointId, setSelectedPointId] = React.useState<string | null>(null);
  const capacity = route.metrics.capacityUtilizationBps;
  const emptySlotMiles = route.metrics.emptySlotMeterUnits == null
    ? null
    : Math.round(route.metrics.emptySlotMeterUnits / METERS_PER_MILE);
  return (
    <Card className="gap-0 overflow-hidden p-0 shadow-none">
      <div className="relative h-[360px]">
        <TripRouteMap
          className="h-full min-h-0"
          publicToken={map.publicToken}
          styleUrl={map.styleUrl}
          points={route.points}
          legs={route.legs}
          selectedPointId={selectedPointId}
          onSelectPoint={setSelectedPointId}
        />
        <div className="pointer-events-none absolute left-3 top-3 rounded-lg border border-white/15 bg-[#07111f]/95 px-3 py-2 text-white shadow-lg backdrop-blur">
          <p className="text-xs font-bold uppercase tracking-[0.12em] text-[#7fb2ff]">Road-verified scenario</p>
          <p className="mt-1 font-mono text-sm font-black">{miles(route.metrics.totalDistanceMeters)} · {duration(route.metrics.totalDurationSeconds)}</p>
        </div>
      </div>
      <section className="grid grid-cols-2 gap-px bg-border lg:grid-cols-3" aria-label="Scenario route economics">
        <RouteMetric label="Road miles" value={miles(route.metrics.totalDistanceMeters)} detail="Ordered Mapbox route" />
        <RouteMetric label="Gross / mile" value={perMile(route.economics.grossPerMileCents)} detail={route.economics.grossCents == null ? "Gross coverage incomplete" : formatUSD(route.economics.grossCents)} />
        <RouteMetric label="Contribution / mile" value={perMile(route.economics.contributionPerMileCents)} detail={route.economics.projectedContributionCents == null ? route.economics.payStatus.replaceAll("_", " ") : `${formatUSD(route.economics.projectedContributionCents)} projected`} />
        <RouteMetric label="Capacity use" value={capacity == null ? "Not measured" : `${(capacity / 100).toFixed(0)}%`} detail={route.capacity.utilizationUnavailableReason?.replaceAll("_", " ") ?? "Across every road leg"} />
        <RouteMetric label="Empty space" value={emptySlotMiles == null ? "Not measured" : `${emptySlotMiles.toLocaleString()} slot-mi`} detail="Unused capacity exposure" />
        <RouteMetric label="Drive time" value={duration(route.metrics.totalDurationSeconds)} detail="Typical road time, not traffic" />
      </section>
      <ol className="max-h-52 divide-y overflow-y-auto" aria-label="Scenario route stops">
        {route.points.map((point) => (
          <li key={point.id}>
            <Button
              variant="ghost"
              className="h-auto min-h-14 w-full justify-start rounded-none px-4 py-2 text-left"
              onClick={() => setSelectedPointId(point.id)}
              aria-pressed={selectedPointId === point.id}
            >
              <span className="mr-3 flex size-8 shrink-0 items-center justify-center rounded-full border-2 border-primary bg-background font-mono text-xs font-black text-primary">{point.sequence}</span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-black text-foreground">{point.label}</span>
                <span className="mt-1 block truncate text-xs text-muted-foreground">{point.address ?? "Address retained on Trip"}</span>
              </span>
            </Button>
          </li>
        ))}
      </ol>
      <MapboxServiceDisclosure service="Directions" className="border-t px-4 py-3" />
    </Card>
  );
}

export function TripScenarioRoutePreview({
  preview,
  route,
  loading,
  error,
  onRetry,
}: {
  preview: TripScenarioPreview;
  route: TripScenarioRouteResponse | undefined;
  loading: boolean;
  error: Error | null;
  onRetry: () => void;
}) {
  if (loading && !route) return <BlockSkeleton className="h-[680px]" />;
  if (error && !route) return <QueryError message={error.message} onRetry={onRetry} />;
  if (!route) return <BlockSkeleton className="h-[680px]" />;
  if (route.scenario.status === "ready") {
    return (
      <>
        {error ? (
          <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-error-bg px-4 py-3 text-xs font-semibold text-error">
            <span>Couldn&apos;t refresh road analysis. The last reviewed route remains visible.</span>
            <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
          </div>
        ) : null}
        <ReadyRoute route={route.scenario} map={route.map} />
      </>
    );
  }
  const hrefByLoad = new Map(preview.bookedLoads.map((load) => [load.id, load.billingHref]));
  return (
    <Card className="gap-0 overflow-hidden border-warning/40 p-0 shadow-none">
      {error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b bg-error-bg px-4 py-3 text-xs font-semibold text-error">
          <span>Couldn&apos;t refresh road analysis. The last reviewed blockers remain visible.</span>
          <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
        </div>
      ) : null}
      <div className="bg-warning-bg/40 px-4 py-5">
        <WarningCircle className="size-6 text-warning" />
        <p className="mt-3 text-base font-black text-foreground">Road economics need exact places</p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">Haulspan did not turn missing coordinates into zero miles. Correct the source locations below, then retry.</p>
      </div>
      <ul className="divide-y" aria-label="Locations missing coordinates">
        {route.scenario.missingPoints.length === 0 ? (
          <li className="px-4 py-4 text-sm text-muted-foreground">At least two distinct stops are required for a road route.</li>
        ) : route.scenario.missingPoints.map((point) => (
          <li key={point.id} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-black text-foreground"><MapPin className="mr-1 inline size-4" />{point.label}</p>
              <p className="mt-1 text-xs text-muted-foreground">Exact coordinates missing</p>
            </div>
            <div className="flex shrink-0 gap-1">
              {point.loadIds.flatMap((loadId) => {
                const href = hrefByLoad.get(loadId);
                return href ? [<Button key={loadId} size="sm" variant="secondary" href={href}>Open Billing</Button>] : [];
              })}
            </div>
          </li>
        ))}
      </ul>
      <div className="border-t p-4">
        <Button size="lg" variant="secondary" className="w-full" onClick={onRetry}>Retry road analysis</Button>
      </div>
    </Card>
  );
}

export function TripScenarioDelta({ delta }: { delta: TripScenarioRouteDelta | null }) {
  if (!delta) return null;
  return (
    <section className="border-t" aria-labelledby="scenario-delta-heading">
      <div className="px-4 py-3">
        <p id="scenario-delta-heading" className="text-xs font-bold uppercase tracking-[0.12em] text-muted-foreground">Speculative freight impact</p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">Compared with the same booked freight alone.</p>
      </div>
      <dl className="grid grid-cols-2 gap-px bg-border">
        <div className="bg-card px-4 py-3"><dt className="text-xs text-muted-foreground">Road miles</dt><dd className="mt-1 font-mono text-sm font-black text-foreground">{signedMiles(delta.totalDistanceMeters)}</dd></div>
        <div className="bg-card px-4 py-3"><dt className="text-xs text-muted-foreground">Gross</dt><dd className="mt-1 font-mono text-sm font-black text-foreground">{signedMoney(delta.grossCents)}</dd></div>
        <div className="bg-card px-4 py-3"><dt className="text-xs text-muted-foreground">Contribution</dt><dd className="mt-1 font-mono text-sm font-black text-foreground">{signedMoney(delta.projectedContributionCents)}</dd></div>
        <div className="bg-card px-4 py-3"><dt className="text-xs text-muted-foreground">Capacity use</dt><dd className="mt-1 font-mono text-sm font-black text-foreground">{delta.capacityUtilizationBps == null ? "Not available" : `${delta.capacityUtilizationBps > 0 ? "+" : ""}${(delta.capacityUtilizationBps / 100).toFixed(0)} pts`}</dd></div>
      </dl>
    </section>
  );
}
