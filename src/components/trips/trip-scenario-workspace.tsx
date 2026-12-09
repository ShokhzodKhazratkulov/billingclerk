"use client";

import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import {
  CheckCircle,
  Sparkle,
  WarningCircle,
} from "@/components/kit/icons";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { RequestJsonError } from "@/lib/hooks/request-json";
import { useTripPlanningCandidates } from "@/lib/hooks/use-trip-planning-candidates";
import { useTripExperienceRecorder } from "@/lib/hooks/use-trip-experience-recorder";
import { useTripScenarioPreview } from "@/lib/hooks/use-trip-scenario";
import { useTripScenarioRoute } from "@/lib/hooks/use-trip-scenario-route";
import { formatUSD } from "@/lib/money";
import type { TripScenarioCandidateInput } from "@/lib/trips/scenario-contract";
import { tripScenarioCommitRoadState } from "@/lib/trips/scenario-commit-ui";
import type { TripBuilderQuery, TripPlanningCandidateSelection } from "@/lib/trips/contract";
import type { TripBuilderCandidatesResponse } from "@/lib/trips/types";
import { TripPlanningCandidateShelf } from "./trip-planning-candidate-shelf";
import {
  TripScenarioDelta,
  TripScenarioRoutePreview,
} from "./trip-scenario-route-preview";

function money(value: number | null): string {
  return value == null ? "Not available" : formatUSD(value);
}

function elapsedSince(startedAt: number): number {
  if (startedAt <= 0) return 0;
  return Math.min(3_600_000, Math.max(0, Date.now() - startedAt));
}

export function TripScenarioWorkspace({
  query,
  proposal,
  pending,
  onBuild,
  onPromoteCandidate,
  promotedCandidateId,
  onDirtyChange,
}: {
  query: TripBuilderQuery;
  proposal: TripBuilderCandidatesResponse;
  pending: boolean;
  onBuild: (input: {
    loadIds: string[];
    bookedCommitFingerprint: string;
    candidateSelections: TripPlanningCandidateSelection[];
  }) => void;
  onPromoteCandidate: (candidate: TripScenarioCandidateInput) => void;
  promotedCandidateId?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const recordExperience = useTripExperienceRecorder();
  const startedAtRef = React.useRef(0);
  // User intent is exclusions only. New/refreshed eligible server rows remain
  // visible and staged without mirroring the server list into local state.
  const [excludedLoadIds, setExcludedLoadIds] = React.useState<Set<string>>(
    () => new Set()
  );
  const [selectedCandidateIds, setSelectedCandidateIds] = React.useState<string[]>([]);
  const [buildWithoutRoadConfirmed, setBuildWithoutRoadConfirmed] = React.useState(false);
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
  const selectedCandidateViews = candidateItems.filter(({ id }) => selectedCandidateSet.has(id));
  const candidates = selectedCandidateViews.flatMap(({ scenarioCandidate }) =>
    scenarioCandidate ? [scenarioCandidate] : []
  );
  const candidateSelections = selectedCandidateViews.map(({ id, version }) => ({
    id,
    expectedVersion: version,
  }));
  const dirty = excludedLoadIds.size > 0 || selectedCandidateIds.length > 0;
  React.useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const eligible = proposal.loads.filter(({ eligibility }) => eligibility.eligible);
  const selectedLoadIds = eligible
    .filter(({ id }) => !excludedLoadIds.has(id))
    .map(({ id }) => id);
  const scenarioInput = selectedLoadIds.length + candidates.length > 0
    ? {
        driverId: query.driverId,
        pickupDate: query.pickupDate,
        truckId: query.truckId ?? null,
        trailerId: query.trailerId ?? null,
        loadIds: selectedLoadIds,
        candidates,
      }
    : null;
  const scenario = useTripScenarioPreview(scenarioInput);
  const preview = scenario.data;
  const routedScenario = useTripScenarioRoute(
    preview && scenarioInput
      ? { scenarioFingerprint: preview.scenarioFingerprint, scenario: scenarioInput }
      : null
  );
  const staleRefreshRef = React.useRef<string | null>(null);
  const scenarioStartedRef = React.useRef(false);
  const recordedPreviewRef = React.useRef<Set<string>>(new Set());
  const recordedRouteRef = React.useRef<Set<string>>(new Set());
  const recordedErrorRef = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    if (scenarioStartedRef.current) return;
    scenarioStartedRef.current = true;
    startedAtRef.current = Date.now();
    recordExperience({
      eventName: "scenario_started",
      resultCode: "started",
      loadCount: eligible.length,
      candidateCount: 0,
    });
  }, [eligible.length, recordExperience]);
  React.useEffect(() => {
    if (!preview || recordedPreviewRef.current.has(preview.scenarioFingerprint)) return;
    recordedPreviewRef.current.add(preview.scenarioFingerprint);
    recordExperience({
      eventName: "scenario_preview_completed",
      resultCode: "succeeded",
      durationMs: elapsedSince(startedAtRef.current),
      loadCount: preview.plan.bookedLoadCount,
      candidateCount: preview.plan.candidateCount,
      stopCount: preview.plan.stops.length,
    });
  }, [preview, recordExperience]);
  React.useEffect(() => {
    const result = routedScenario.data;
    if (!result || recordedRouteRef.current.has(result.scenarioFingerprint)) return;
    recordedRouteRef.current.add(result.scenarioFingerprint);
    recordExperience({
      eventName: "scenario_route_completed",
      resultCode: result.scenario.status === "ready" ? "succeeded" : "incomplete",
      durationMs: elapsedSince(startedAtRef.current),
      loadCount: preview?.plan.bookedLoadCount ?? null,
      candidateCount: preview?.plan.candidateCount ?? null,
      stopCount: result.scenario.points.length,
    });
  }, [preview, recordExperience, routedScenario.data]);
  React.useEffect(() => {
    const error = routedScenario.error ?? scenario.error;
    if (!error) return;
    const key = `${error.name}:${error.message}:${preview?.scenarioFingerprint ?? "preview"}`;
    if (recordedErrorRef.current.has(key)) return;
    recordedErrorRef.current.add(key);
    const routeError = routedScenario.error != null;
    const requestError = error instanceof RequestJsonError ? error : null;
    recordExperience({
      eventName: routeError ? "scenario_route_completed" : "scenario_preview_completed",
      resultCode: requestError?.status === 409
        ? "stale"
        : routeError && requestError?.status === 429
          ? "rate_limited"
          : !routeError && (requestError?.status === 400 || requestError?.status === 422)
            ? "validation_failed"
            : "failed",
      durationMs: elapsedSince(startedAtRef.current),
      loadCount: selectedLoadIds.length,
      candidateCount: candidates.length,
    });
  }, [candidates.length, preview?.scenarioFingerprint, recordExperience, routedScenario.error, scenario.error, selectedLoadIds.length]);
  React.useEffect(() => {
    if (
      preview &&
      routedScenario.error instanceof RequestJsonError &&
      routedScenario.error.code === "TRIP_SCENARIO_STALE" &&
      staleRefreshRef.current !== preview.scenarioFingerprint
    ) {
      staleRefreshRef.current = preview.scenarioFingerprint;
      void scenario.refetch();
    }
  }, [preview, routedScenario.error, scenario]);
  const toggleLoad = (loadId: string, selected: boolean) => {
    setExcludedLoadIds((current) => {
      const next = new Set(current);
      if (selected) next.delete(loadId);
      else next.add(loadId);
      return next;
    });
    recordExperience({
      eventName: "booked_load_selection_changed",
      resultCode: selected ? "selected" : "deselected",
      loadCount: Math.max(0, selectedLoadIds.length + (selected ? 1 : -1)),
      candidateCount: candidates.length,
    });
  };
  const hasCandidates = candidates.length > 0;
  const conflictBlocked = (preview?.bookedCommit.resourceConflicts.length ?? 0) > 0;
  const bookedCapacity = hasCandidates
    ? routedScenario.data?.baseline?.capacity.analysis ?? preview?.bookedCommit.capacity
    : routedScenario.data?.scenario.capacity.analysis ?? preview?.bookedCommit.capacity;
  const capacityBlocked = bookedCapacity?.capacityStatus === "exceeded" ||
    bookedCapacity?.capacityStatus === "invalid";
  const sandboxCapacityBlocked = hasCandidates && (
    preview?.plan.capacity.capacityStatus === "exceeded" ||
    preview?.plan.capacity.capacityStatus === "invalid"
  );
  const bookedRoute = hasCandidates
    ? routedScenario.data?.baseline
    : routedScenario.data?.scenario;
  const commitRoadState = tripScenarioCommitRoadState({
    bookedLoadCount: selectedLoadIds.length,
    hasReviewedScenario: Boolean(preview),
    routeFetching: routedScenario.isFetching,
    bookedRouteStatus: bookedRoute?.status ?? null,
  });
  const bookedRoadUnavailable = commitRoadState.requiresRoadOverride;
  React.useEffect(() => {
    setBuildWithoutRoadConfirmed(false);
  }, [preview?.scenarioFingerprint]);
  const buildBlocked = !preview || selectedLoadIds.length + candidates.length === 0 ||
    conflictBlocked || capacityBlocked || scenario.isFetching ||
    routedScenario.isFetching ||
    (bookedRoadUnavailable && !buildWithoutRoadConfirmed) || pending;

  return (
    <>
      <div className="grid min-h-[680px] items-start gap-4 xl:grid-cols-[minmax(316px,0.8fr)_minmax(480px,1.25fr)_minmax(340px,0.85fr)]">
        <section aria-labelledby="scenario-freight-heading" className="min-w-0">
          <div className="mb-3 flex min-h-11 items-end justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-primary">Planning sandbox</p>
              <h3 id="scenario-freight-heading" className="mt-1 text-base font-black text-foreground">Freight pool</h3>
            </div>
            <Badge variant="info">{selectedLoadIds.length} staged</Badge>
          </div>
          <Card className="gap-0 overflow-hidden p-0 shadow-none">
            <div className="flex min-h-14 items-center justify-between gap-2 border-b bg-muted/30 px-3">
              <p className="text-xs leading-5 text-muted-foreground">Stage the driver&apos;s booked loads or unassigned freight for this pickup day.</p>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="ghost" onClick={() => setExcludedLoadIds(new Set())}>All</Button>
                <Button size="sm" variant="ghost" onClick={() => setExcludedLoadIds(new Set(eligible.map(({ id }) => id)))}>None</Button>
              </div>
            </div>
            <ul className="max-h-[478px] divide-y overflow-y-auto" aria-label="Driver-day freight">
              {proposal.loads.length === 0 ? (
                <li className="px-4 py-8 text-center">
                  <p className="text-sm font-semibold text-foreground">No booked freight for this pickup day</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    Change the date or test-fit outside freight below.
                  </p>
                </li>
              ) : null}
              {proposal.loads.map((load) => {
                const selected = load.eligibility.eligible && !excludedLoadIds.has(load.id);
                return (
                  <li
                    key={load.id}
                    className={`[content-visibility:auto] [contain-intrinsic-size:auto_104px] ${selected ? "bg-primary/[0.035]" : "bg-card"}`}
                  >
                    <Checkbox
                      className={`grid min-h-20 w-full cursor-pointer grid-cols-[24px_minmax(0,1fr)_auto] items-start gap-3 px-3 py-3 [&_.ant-checkbox]:mt-0.5 ${!load.eligibility.eligible ? "cursor-not-allowed opacity-65" : ""}`}
                      checked={selected}
                      disabled={!load.eligibility.eligible}
                      aria-label={`${selected ? "Remove" : "Stage"} load ${load.loadNumber ?? load.id}`}
                      onCheckedChange={(checked) => toggleLoad(load.id, checked === true)}
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-mono text-xs font-black text-foreground">{load.loadNumber ?? "Unnumbered"}</span>
                          <Badge variant={load.eligibility.eligible ? "outline" : "warning"}>{load.activeVehicleCount} spot{load.activeVehicleCount === 1 ? "" : "s"}</Badge>
                          {load.assignmentState === "unassigned" ? <Badge variant="info">Unassigned</Badge> : null}
                        </span>
                        <span className="mt-1 block truncate text-xs font-semibold text-foreground">{load.origin} → {load.destination}</span>
                        <span className="mt-1 flex gap-1.5 text-xs leading-5 text-muted-foreground">
                          {load.eligibility.eligible
                            ? <CheckCircle className="mt-0.5 size-3.5 shrink-0 text-success" />
                            : <WarningCircle className="mt-0.5 size-3.5 shrink-0 text-warning" />}
                          <span>{load.eligibility.message}</span>
                        </span>
                      </span>
                      <span className="font-mono text-xs font-bold tabular-nums text-foreground">{money(load.grossCents)}</span>
                    </Checkbox>
                    <div className="flex justify-end px-3 pb-2">
                      <Button size="sm" variant="ghost" href={load.billingHref}>Open in Billing</Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
          <div className="mt-3">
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
              onPromote={onPromoteCandidate}
              promotedCandidateId={promotedCandidateId}
            />
          </div>
        </section>

        <section aria-labelledby="scenario-route-heading" className="min-w-0">
          <div className="mb-3 min-h-11">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-primary">What-if route</p>
            <h3 id="scenario-route-heading" className="mt-1 text-base font-black text-foreground">Stop and capacity plan</h3>
          </div>
          {!scenarioInput ? (
            <Card className="border-dashed px-8 py-24 text-center shadow-none">
              <Sparkle className="mx-auto size-7 text-primary" />
              <p className="mt-4 text-base font-black text-foreground">Stage freight to compare a run</p>
              <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">Nothing is booked or reassigned while you experiment.</p>
            </Card>
          ) : scenario.isLoading ? (
            <BlockSkeleton className="h-[620px]" />
          ) : scenario.error && !preview ? (
            <QueryError message={scenario.error.message} onRetry={() => void scenario.refetch()} />
          ) : preview ? (
            <>
              {scenario.error ? (
                <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-error-bg px-4 py-3 text-xs font-semibold text-error">
                  <span>Couldn&apos;t refresh the freight preview. The last reviewed scenario remains visible.</span>
                  <Button size="sm" variant="secondary" onClick={() => void scenario.refetch()}>Retry</Button>
                </div>
              ) : null}
              <TripScenarioRoutePreview
                preview={preview}
                route={routedScenario.data}
                loading={routedScenario.isLoading || routedScenario.isFetching}
                error={routedScenario.error}
                onRetry={() => void routedScenario.refetch()}
              />
            </>
          ) : null}
        </section>

        <aside className="min-w-0" aria-label="Scenario economics and commit">
          <div className="mb-3 min-h-11">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-primary">Decision desk</p>
            <h3 className="mt-1 text-base font-black text-foreground">Compare, then commit</h3>
          </div>
          <Card className="gap-0 overflow-hidden p-0 shadow-none">
            <div className="grid grid-cols-2 gap-px bg-border">
              <div className="bg-card px-4 py-4">
                <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Booked gross</p>
                <p className="mt-2 font-mono text-xl font-black tabular-nums text-foreground">{money(preview?.economics.bookedGrossCents ?? null)}</p>
              </div>
              <div className="bg-warning-bg/30 px-4 py-4">
                <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Speculative</p>
                <p className="mt-2 font-mono text-xl font-black tabular-nums text-foreground">{money(preview?.economics.speculativeGrossCents ?? null)}</p>
              </div>
              <div className="bg-card px-4 py-4">
                <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Peak onboard</p>
                <p className="mt-2 font-mono text-xl font-black tabular-nums text-foreground">{preview?.plan.capacity.peakOnboard ?? "—"}</p>
              </div>
              <div className="bg-card px-4 py-4">
                <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Open spots</p>
                <p className="mt-2 font-mono text-xl font-black tabular-nums text-foreground">{preview?.plan.capacity.nominalCapacity == null ? "—" : Math.max(0, preview.plan.capacity.nominalCapacity - preview.plan.capacity.peakOnboard)}</p>
              </div>
            </div>
            <div className="space-y-3 border-t px-4 py-4">
              <div className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
                <CheckCircle className="mt-0.5 size-4 shrink-0 text-success" />
                <span>No Trip, assignment, or Billing record changes until you commit.</span>
              </div>
              {hasCandidates ? (
                <div className="flex items-start gap-2 rounded-lg bg-info-bg px-3 py-3 text-xs leading-5 text-info">
                  <CheckCircle className="mt-0.5 size-4 shrink-0" />
                  {commitRoadState.hasBookedLoads ? (
                    <span>Build commits {selectedLoadIds.length} reviewed booked load{selectedLoadIds.length === 1 ? "" : "s"} and attaches {candidates.length} saved candidate{candidates.length === 1 ? "" : "s"} to the Planning Trip. Candidates stay outside Billing and execution until promoted or dismissed.</span>
                  ) : (
                    <span>Create a real Planning Trip from this candidate-only scenario. The {candidates.length} candidate{candidates.length === 1 ? " remains" : "s remain"} speculative, outside Billing, and unable to release until promoted or dismissed.</span>
                  )}
                </div>
              ) : null}
              {sandboxCapacityBlocked ? (
                <div className="flex items-start gap-2 rounded-lg bg-warning-bg px-3 py-3 text-xs leading-5 text-warning">
                  <WarningCircle className="mt-0.5 size-4 shrink-0" />
                  <span>The what-if combination is over capacity. The booked-only subset remains independently checked below.</span>
                </div>
              ) : null}
              {capacityBlocked ? (
                <div className="flex items-start gap-2 rounded-lg bg-error-bg px-3 py-3 text-xs leading-5 text-error">
                  <WarningCircle className="mt-0.5 size-4 shrink-0" />
                  <span>{bookedCapacity?.issues[0]?.message ?? "The booked freight exceeds the confirmed trailer capacity."}</span>
                </div>
              ) : null}
              {preview?.bookedCommit.resourceConflicts.map((conflict, index) => (
                <div key={`${conflict.resource}-${conflict.code}-${index}`} className="flex items-start gap-2 rounded-lg bg-error-bg px-3 py-3 text-xs leading-5 text-error">
                  <WarningCircle className="mt-0.5 size-4 shrink-0" />
                  <span>{conflict.message}</span>
                </div>
              ))}
              {bookedRoadUnavailable ? (
                <div className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-3 text-xs leading-5 text-warning">
                  <p className="font-bold">Road analysis is not available for this reviewed scenario.</p>
                  <p className="mt-1">Building now preserves the booked-load plan, but road miles, route economics, and capacity-by-leg were not verified.</p>
                  <Checkbox
                    className="mt-2 items-start text-warning"
                    checked={buildWithoutRoadConfirmed}
                    onCheckedChange={(checked) => setBuildWithoutRoadConfirmed(checked === true)}
                  >
                    I understand and want to build without road analysis
                  </Checkbox>
                </div>
              ) : null}
            </div>
            <TripScenarioDelta delta={routedScenario.data?.delta ?? null} />
            <div className="border-t p-4">
              <Button
                size="lg"
                className="w-full"
                isLoading={pending}
                disabled={buildBlocked}
                onClick={() => preview && onBuild({
                  loadIds: selectedLoadIds,
                  bookedCommitFingerprint: preview.bookedCommitFingerprint,
                  candidateSelections,
                })}
              >
                {commitRoadState.hasBookedLoads
                  ? `Build ${selectedLoadIds.length} booked-load Trip${bookedRoadUnavailable ? " without road analysis" : ""}`
                  : candidates.length > 0
                    ? `Create Trip plan with ${candidates.length} candidate${candidates.length === 1 ? "" : "s"}`
                    : "Stage freight to build a Trip"}
              </Button>
              <p className="mt-2 text-center text-xs leading-5 text-muted-foreground">
                The server rechecks booked freight, resources, and exact candidate versions before writing.
              </p>
            </div>
          </Card>
        </aside>
      </div>
    </>
  );
}
