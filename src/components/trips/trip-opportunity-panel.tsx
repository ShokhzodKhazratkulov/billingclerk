"use client";

import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Sparkle, WarningCircle } from "@/components/kit/icons";
import { BlockSkeleton } from "@/components/kit/query-state";
import { useTripExperienceRecorder } from "@/lib/hooks/use-trip-experience-recorder";
import {
  useAcceptTripOpportunity,
  useTripOpportunities,
} from "@/lib/hooks/use-trip-opportunities";
import { formatUSD } from "@/lib/money";
import { tripOpportunityEmptyState } from "@/lib/trips/opportunity-empty-state";
import { TripOpportunityWatchPanel } from "./trip-opportunity-watch-panel";
import { MapboxServiceDisclosure } from "./mapbox-service-disclosure";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `opportunity-${Date.now()}-${Math.random()}`;
}

function money(value: number | null): string {
  return value == null ? "Not available" : formatUSD(value);
}

function coverageReason(reason: string | null): string {
  if (!reason) return "Authoritative source coverage confirmed";
  const labels: Record<string, string> = {
    confirmed_gross_missing: "Confirmed gross is missing",
    trip_gross_incomplete: "Trip gross coverage is incomplete",
    driver_pay_disabled: "Trip-based driver pay is off",
    compensation_policy_missing: "Driver compensation policy is missing",
    compensation_policy_invalid: "Driver compensation policy needs attention",
    deadhead_unavailable: "Deadhead movement coverage is incomplete",
    capacity_utilization_unavailable: "Trailer capacity coverage is incomplete",
    incremental_distance_not_positive: "Added distance is not positive",
  };
  return labels[reason] ?? reason.replaceAll("_", " ");
}

function reduction(value: number | null, unit: "mi" | "slot-mi"): string {
  if (value == null) return "Not available";
  const amount = value / 1_609.344;
  if (amount === 0) return "No change";
  return `${Math.abs(amount).toLocaleString("en-US", { maximumFractionDigits: 0 })} ${unit} ${amount > 0 ? "less" : "more"}`;
}

function minutes(seconds: number): string {
  const value = Math.round(seconds / 60);
  if (value < 60) return `${value} min`;
  const hours = Math.floor(value / 60);
  const remainder = value % 60;
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
}

function TripOpportunityFinderPanel({
  tripId,
  tripVersion,
  canPlan,
}: {
  tripId: string;
  tripVersion: number;
  canPlan: boolean;
}) {
  const [request, setRequest] = React.useState<{ tripId: string; version: number } | null>(null);
  const [runRequested, setRunRequested] = React.useState(false);
  const [showAllExcluded, setShowAllExcluded] = React.useState(false);
  const hasRequested = request?.tripId === tripId;
  const requestedVersion = hasRequested ? request.version : tripVersion;
  const currentRequest = hasRequested && requestedVersion === tripVersion;
  const query = useTripOpportunities(tripId, requestedVersion, currentRequest && runRequested);
  const currentReview = currentRequest && !query.isStale;
  const accept = useAcceptTripOpportunity(tripId);
  const recordExperience = useTripExperienceRecorder();
  const recordedFingerprintRef = React.useRef<string | null>(null);
  const requestCurrentMatches = () => {
    setRequest({ tripId, version: tripVersion });
    setRunRequested(true);
  };
  React.useEffect(() => {
    if (!runRequested || query.isFetching) return;
    if (query.data || query.error) setRunRequested(false);
  }, [query.data, query.error, query.isFetching, runRequested]);
  React.useEffect(() => {
    const result = query.data;
    if (
      !result ||
      result.status !== "ready" ||
      recordedFingerprintRef.current === result.sourceFingerprint
    ) return;
    recordedFingerprintRef.current = result.sourceFingerprint;
    recordExperience({
      eventName: "opportunity_match_reviewed",
      resultCode: result.opportunities.length > 0 ? "shown" : "no_results",
      tripId,
      candidateCount: Math.min(12, result.opportunities.length),
      loadCount: result.pool.consideredCount,
    });
  }, [query.data, recordExperience, tripId]);

  if (!hasRequested) {
    return (
      <section className="flex flex-wrap items-center justify-between gap-4 border-b bg-primary/[0.045] px-5 py-4" aria-labelledby="trip-opportunity-heading">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"><Sparkle /></span>
          <div>
            <p id="trip-opportunity-heading" className="text-sm font-black text-foreground">Fill empty space with available Haulspan loads</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">Compare appointment fit, exact added road miles, capacity, gross, and contribution. No marketplace or booking is implied.</p>
          </div>
        </div>
        <Button size="lg" disabled={!canPlan} onClick={requestCurrentMatches}>Find fitting loads</Button>
      </section>
    );
  }

  const result = query.data;
  if (query.isLoading && !result) return <div className="border-b p-5"><BlockSkeleton className="h-40" /></div>;
  if (query.error && !result) {
    return (
      <section className="flex flex-wrap items-center justify-between gap-4 border-b bg-error-bg px-5 py-4">
        <div className="flex items-start gap-2 text-error"><WarningCircle className="mt-0.5 shrink-0" /><p className="text-sm font-semibold">{query.error.message}</p></div>
        <Button size="lg" variant="secondary" isLoading={query.isFetching} disabled={query.isFetching} onClick={() => void query.refetch()}>Retry comparison</Button>
      </section>
    );
  }
  if (!result) return null;
  if (result.status === "unavailable") {
    return (
      <section className="border-b bg-warning-bg/30 px-5 py-4" aria-labelledby="opportunity-unavailable-heading">
        {!currentRequest ? (
          <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
            <span className="font-semibold">The Trip changed after this review.</span>
            <Button size="sm" variant="secondary" onClick={requestCurrentMatches}>Recheck current plan</Button>
          </div>
        ) : null}
        {currentRequest && query.error ? (
          <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-bg px-3 py-2 text-xs text-error">
            <span className="font-semibold">Couldn&apos;t recheck this Trip. The last reviewed status remains visible.</span>
            <Button size="sm" variant="secondary" isLoading={query.isFetching} disabled={query.isFetching} onClick={() => void query.refetch()}>Retry</Button>
          </div>
        ) : currentRequest && query.isStale ? (
          <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
            <span className="font-semibold">Trip facts changed after this review.</span>
            <Button size="sm" variant="secondary" onClick={requestCurrentMatches}>Recheck current facts</Button>
          </div>
        ) : null}
        <div className="flex items-start justify-between gap-4">
          <div>
            <p id="opportunity-unavailable-heading" className="text-sm font-black text-foreground">Load matching needs a complete Trip plan</p>
            <ul className="mt-2 space-y-1 text-xs leading-5 text-muted-foreground">
              {result.blockers.map((blocker) => <li key={blocker.code}>• {blocker.message}</li>)}
            </ul>
          </div>
          <Button
            size="lg"
            variant="secondary"
            isLoading={query.isFetching}
            disabled={query.isFetching}
            onClick={() => currentRequest ? void query.refetch() : requestCurrentMatches()}
          >Recheck</Button>
        </div>
      </section>
    );
  }

  const emptyState = tripOpportunityEmptyState(result.pool);

  return (
    <section className="border-b bg-card" aria-labelledby="trip-opportunity-results-heading">
      {!currentRequest ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-b bg-warning-bg/40 px-5 py-3 text-xs text-warning">
          <span className="font-semibold">The Trip plan changed after these matches were calculated.</span>
          <Button size="sm" variant="secondary" onClick={requestCurrentMatches}>Refresh matches</Button>
        </div>
      ) : query.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b bg-error-bg px-5 py-3 text-xs text-error">
          <span className="font-semibold">Couldn&apos;t refresh matches. Last reviewed results remain visible.</span>
          <Button size="sm" variant="secondary" isLoading={query.isFetching} disabled={query.isFetching} onClick={() => void query.refetch()}>Retry</Button>
        </div>
      ) : query.isStale ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-b bg-warning-bg/40 px-5 py-3 text-xs text-warning">
          <span className="font-semibold">Trip facts changed after these matches were calculated.</span>
          <Button size="sm" variant="secondary" onClick={requestCurrentMatches}>Recheck matches</Button>
        </div>
      ) : null}
      <header className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
        <div>
          <p id="trip-opportunity-results-heading" className="text-xs font-bold uppercase tracking-[0.14em] text-primary">Available Haulspan loads</p>
          <p className="mt-1 text-sm font-black text-foreground">
            {result.opportunities.length > 0
              ? `${result.opportunities.length} ${currentReview ? "exact route" : "previously calculated"} fit${result.opportunities.length === 1 ? "" : "s"}`
              : emptyState.heading}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">{result.pool.exactEvaluatedCount} of {result.pool.eligibleCount} route-checked</Badge>
          {result.pool.truncated ? <Badge variant="warning">Source pool limited</Badge> : null}
          <Button
            size="sm"
            variant="ghost"
            isLoading={query.isFetching}
            disabled={!currentRequest || query.isFetching}
            onClick={() => void query.refetch()}
          >Refresh</Button>
        </div>
      </header>
      {result.opportunities.length > 0 ? (
        <ol className="divide-y" aria-label="Ranked available loads">
          {result.opportunities.map((opportunity) => {
            const gross = opportunity.metrics.confirmedGrossCents.value;
            const contribution = opportunity.metrics.incrementalContributionCents.value;
            const unavailableFacts = [
              opportunity.metrics.confirmedGrossCents,
              opportunity.metrics.incrementalContributionCents,
              opportunity.metrics.grossPerIncrementalMileCents,
              opportunity.metrics.contributionPerIncrementalMileCents,
              opportunity.metrics.deadheadReductionMeters,
              opportunity.metrics.emptySlotMeterUnitsReduction,
            ].flatMap((fact) => fact.value == null ? [coverageReason(fact.coverage.reason)] : []);
            const adding = accept.isPending && accept.variables?.loadId === opportunity.loadId;
            return (
              <li key={opportunity.loadId} className="grid min-h-24 gap-3 px-5 py-4 xl:grid-cols-[36px_minmax(220px,0.8fr)_minmax(420px,1.4fr)_auto] xl:items-center">
                <span className="flex size-9 items-center justify-center rounded-full bg-primary/10 font-mono text-xs font-black text-primary">{opportunity.rank}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-mono text-xs font-black text-foreground">{opportunity.loadNumber ?? "Unnumbered"}</p>
                    <Badge variant="success">{opportunity.vehicleCount} spot{opportunity.vehicleCount === 1 ? "" : "s"}</Badge>
                  </div>
                  <p className="mt-1 truncate text-sm font-bold text-foreground">{opportunity.origin} → {opportunity.destination}</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">{opportunity.customerName}</p>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
                  <div><dt className="text-xs text-muted-foreground">Adds</dt><dd className="mt-1 font-mono text-xs font-black text-foreground">{opportunity.metrics.incrementalMiles.toLocaleString()} mi</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Gross</dt><dd className="mt-1 font-mono text-xs font-black text-foreground">{money(gross)}</dd></div>
                  <div title={coverageReason(opportunity.metrics.grossPerIncrementalMileCents.coverage.reason)}><dt className="text-xs text-muted-foreground">Gross / added mi</dt><dd className="mt-1 font-mono text-xs font-black text-foreground">{money(opportunity.metrics.grossPerIncrementalMileCents.value)}</dd></div>
                  <div title={coverageReason(opportunity.metrics.incrementalContributionCents.coverage.reason)}><dt className="text-xs text-muted-foreground">Contribution</dt><dd className="mt-1 font-mono text-xs font-black text-foreground">{money(contribution)}</dd></div>
                  <div title={coverageReason(opportunity.metrics.contributionPerIncrementalMileCents.coverage.reason)}><dt className="text-xs text-muted-foreground">Contribution / mi</dt><dd className="mt-1 font-mono text-xs font-black text-foreground">{money(opportunity.metrics.contributionPerIncrementalMileCents.value)}</dd></div>
                  <div title={coverageReason(opportunity.metrics.deadheadReductionMeters.coverage.reason)}><dt className="text-xs text-muted-foreground">Deadhead change</dt><dd className="mt-1 font-mono text-xs font-black text-foreground">{reduction(opportunity.metrics.deadheadReductionMeters.value, "mi")}</dd></div>
                  <div className="col-span-2" title={coverageReason(opportunity.metrics.emptySlotMeterUnitsReduction.coverage.reason)}><dt className="text-xs text-muted-foreground">Empty-space change</dt><dd className="mt-1 font-mono text-xs font-black text-foreground">{reduction(opportunity.metrics.emptySlotMeterUnitsReduction.value, "slot-mi")}</dd></div>
                </dl>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button size="lg" variant="secondary" href={opportunity.billingHref}>Open Billing</Button>
                  <Button
                    size="lg"
                    disabled={!canPlan || !currentReview || accept.isPending}
                    isLoading={adding}
                    onClick={() => accept.mutate({
                      requestId: requestId(),
                      expectedVersion: tripVersion,
                      loadId: opportunity.loadId,
                      sourceFingerprint: result.sourceFingerprint,
                    }, {
                      onSuccess: () => recordExperience({
                        eventName: "opportunity_match_reviewed",
                        resultCode: "accepted",
                        tripId,
                        candidateCount: Math.min(12, result.opportunities.length),
                      }),
                    })}
                  >
                    Add to Trip
                  </Button>
                </div>
                <p className="text-xs leading-5 text-muted-foreground xl:col-start-3 xl:col-span-2">
                  Best insertion adds {minutes(opportunity.metrics.incrementalDurationSeconds)}. Haulspan adds the complete pickup, delivery, and vehicle plan; review the stop order before release.
                  {unavailableFacts.length > 0 ? ` Unavailable facts: ${[...new Set(unavailableFacts)].join("; ")}.` : ""}
                </p>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="px-5 py-8 text-center">
          <p className="text-sm font-bold text-foreground">Keep the current plan</p>
          <p className="mx-auto mt-2 max-w-xl text-xs leading-5 text-muted-foreground">{emptyState.detail}</p>
        </div>
      )}
      {result.excluded.length > 0 ? (
        <details className="border-t px-5 py-3">
          <summary className="min-h-11 cursor-pointer py-3 text-xs font-bold text-muted-foreground">Why {result.excluded.length} load{result.excluded.length === 1 ? "" : "s"} did not fit</summary>
          <ul className="space-y-2 pb-3">
            {result.excluded.slice(0, showAllExcluded ? undefined : 12).map((load) => (
              <li key={load.loadId} className="flex items-start justify-between gap-3 text-xs leading-5">
                <span><span className="font-bold text-foreground">{load.loadNumber ?? load.customerName}</span> — {load.reasons[0]?.message}</span>
                <Button size="sm" variant="ghost" href={load.billingHref}>Open</Button>
              </li>
            ))}
          </ul>
          {result.excluded.length > 12 ? (
            <Button size="sm" variant="ghost" onClick={() => setShowAllExcluded((value) => !value)}>
              {showAllExcluded ? "Show fewer exclusions" : `Show all ${result.excluded.length} exclusions`}
            </Button>
          ) : null}
        </details>
      ) : null}
      <MapboxServiceDisclosure service="Directions" className="border-t px-5 py-3" />
    </section>
  );
}

export function TripOpportunityPanel(props: {
  tripId: string;
  tripVersion: number;
  canPlan: boolean;
  canManage: boolean;
}) {
  return (
    <>
      <TripOpportunityWatchPanel tripId={props.tripId} canManage={props.canManage} canConfigure={props.canPlan} />
      <TripOpportunityFinderPanel {...props} />
    </>
  );
}
