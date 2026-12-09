"use client";

import * as React from "react";
import { useIsMutating } from "@tanstack/react-query";
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core";
import { Select as AntdSelect } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { ArrowDown, ArrowUp, CheckCircle, DotsSixVertical, Sparkle, WarningCircle } from "@/components/kit/icons";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { FleetSelector } from "@/components/fleet-selector";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useTripPlanningCandidates } from "@/lib/hooks/use-trip-planning-candidates";
import {
  tripAssignmentReadsEnabled,
  useTripAssignmentRecommendations,
} from "@/lib/hooks/use-trip-assignment-recommendations";
import { useTripExperienceRecorder } from "@/lib/hooks/use-trip-experience-recorder";
import { useTrip } from "@/lib/hooks/use-trip";
import { useAddTripLoad, useAssignTripResources, useMarkTripReady, useReorderTripStops } from "@/lib/hooks/use-trip-mutations";
import { tripStopReorderMutationKey } from "@/lib/hooks/trip-keys";
import {
  canMoveTripStop,
  moveStopToIndex,
  tripStopDependencyViolation,
} from "@/lib/trips/stop-order";
import type { TripDetail, TripStopSummary } from "@/lib/trips/types";
import {
  NEW_LOAD_CANCELLED_EVENT,
  NEW_LOAD_CREATED_EVENT,
  requestNewLoad,
} from "@/lib/new-load-event";
import { tripCandidateLoadPrefill } from "@/lib/trips/candidate-promotion";
import type { TripScenarioCandidateInput } from "@/lib/trips/scenario-contract";
import { TripPlanEditor } from "./trip-plan-editor";
import { TripPlanningCandidateShelf } from "./trip-planning-candidate-shelf";
import { TripRoutePanel } from "./trip-route-panel";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-${Date.now()}-${Math.random()}`;
}

function DraggableStop({
  stop,
  index,
  total,
  onboardAfter,
  disabled,
  canMoveUp,
  canMoveDown,
  selected,
  onSelect,
  onMove,
}: {
  stop: TripStopSummary;
  index: number;
  total: number;
  onboardAfter: number;
  disabled: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  selected: boolean;
  onSelect: () => void;
  onMove: (index: number) => void;
}) {
  const { setNodeRef: setDragRef, attributes, listeners, isDragging } = useDraggable({
    id: stop.id,
    disabled,
  });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: stop.id, disabled });
  const setNodeRef = React.useCallback((node: HTMLElement | null) => {
    setDragRef(node);
    setDropRef(node);
  }, [setDragRef, setDropRef]);
  return (
    <li
      ref={setNodeRef}
      className={`grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-3 border-b px-3 py-3 last:border-0 ${
        isDragging
          ? "opacity-40"
          : isOver
            ? "bg-primary/5"
            : selected
              ? "bg-primary/8 ring-1 ring-inset ring-primary/25"
              : "bg-background"
      }`}
    >
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="flex size-9 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
        aria-label={`Drag stop ${stop.sequence}: ${stop.name}`}
        disabled={disabled}
        {...attributes}
        {...listeners}
      >
        <DotsSixVertical className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        className="h-auto min-h-11 min-w-0 justify-start rounded-lg p-0 text-left hover:bg-transparent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring"
        onClick={onSelect}
        aria-pressed={selected}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-bold text-primary">{String(index + 1).padStart(2, "0")}</span>
          <p className="truncate text-sm font-semibold text-foreground">{stop.name}</p>
          <Badge variant="outline">{stop.purpose ?? "Stop"}</Badge>
        </div>
        <p className="mt-1 truncate text-xs text-muted-foreground">
          {[stop.city, stop.state].filter(Boolean).join(", ") || "Address retained on Trip"}
        </p>
      </Button>
      <div className="flex items-center gap-2">
        <span className="min-w-16 text-right font-mono text-xs font-semibold tabular-nums text-foreground">
          {onboardAfter} onboard
        </span>
        <div className="flex">
          <Button size="icon-xs" variant="ghost" aria-label={`Move ${stop.name} up`} disabled={disabled || index === 0 || !canMoveUp} onClick={() => onMove(index - 1)}>
            <ArrowUp />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={`Move ${stop.name} down`} disabled={disabled || index === total - 1 || !canMoveDown} onClick={() => onMove(index + 1)}>
            <ArrowDown />
          </Button>
        </div>
      </div>
    </li>
  );
}

function ReadinessPanel({
  trip,
  pending,
  onMarkReady,
}: {
  trip: TripDetail;
  pending: boolean;
  onMarkReady: () => void;
}) {
  return (
    <Card className="gap-0 overflow-hidden p-0 shadow-none">
      <div className="border-b bg-muted/35 px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Release readiness</p>
            <p className="mt-1 text-sm font-bold text-foreground">
              {trip.readiness.ready ? "Plan checks pass" : `${trip.readiness.blockers.length} blocker${trip.readiness.blockers.length === 1 ? "" : "s"}`}
            </p>
          </div>
          <Badge variant={trip.readiness.ready ? "success" : "warning"}>
            {trip.readiness.ready ? "Ready" : "Needs work"}
          </Badge>
        </div>
      </div>
      <ul className="divide-y">
        {trip.readiness.checks.map((check) => (
          <li key={check.code} className="flex gap-3 px-4 py-3">
            {check.outcome === "blocked" ? (
              <WarningCircle className="mt-0.5 size-4 shrink-0 text-warning" />
            ) : (
              <CheckCircle className={`mt-0.5 size-4 shrink-0 ${check.outcome === "skipped" ? "text-muted-foreground" : "text-success"}`} />
            )}
            <div className="min-w-0">
              <p className="text-xs font-bold capitalize text-foreground">{check.code.replaceAll("_", " ")}</p>
              <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{check.message}</p>
            </div>
          </li>
        ))}
      </ul>
      {trip.status === "Planning" && (
        <div className="border-t px-4 py-3">
          <Button className="w-full" disabled={!trip.readiness.ready || pending} isLoading={pending} onClick={onMarkReady}>
            {trip.readiness.ready ? "Mark Trip ready" : "Resolve blockers to continue"}
          </Button>
        </div>
      )}
    </Card>
  );
}

export function TripBuilderCanvas({ tripId, onOpenTrip }: { tripId: string; onOpenTrip?: (id: string) => void }) {
  const tripQuery = useTrip(tripId);
  const driversQuery = useDrivers();
  const trip = tripQuery.data;
  const reorder = useReorderTripStops(tripId);
  const reordersInFlight = useIsMutating({
    mutationKey: tripStopReorderMutationKey(tripId),
  });
  const assign = useAssignTripResources(tripId);
  const addLoad = useAddTripLoad(tripId);
  const ready = useMarkTripReady(tripId);
  const attachedCandidates = useTripPlanningCandidates({
    scope: "trip",
    tripId,
    status: "Active",
    limit: 50,
  }, trip?.status === "Planning");
  const attachedCandidateItems = React.useMemo(
    () => attachedCandidates.data?.pages.flatMap(({ items }) => items) ?? [],
    [attachedCandidates.data]
  );
  const [pendingPromotion, setPendingPromotion] = React.useState<{
    candidateId: string;
    loadId: string | null;
  } | null>(null);
  const [promotedCandidateId, setPromotedCandidateId] = React.useState<string | null>(null);
  const recommendations = useTripAssignmentRecommendations(
    tripId,
    trip?.version ?? 0,
    trip?.status === "Planning" && tripAssignmentReadsEnabled(reordersInFlight)
  );
  const recordExperience = useTripExperienceRecorder();
  const recordedRecommendationVersionRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (
      !trip ||
      !recommendations.data ||
      recordedRecommendationVersionRef.current === trip.version
    ) return;
    recordedRecommendationVersionRef.current = trip.version;
    recordExperience({
      eventName: "assignment_recommendation_reviewed",
      resultCode: recommendations.data.recommendations.length > 0 ? "shown" : "unavailable",
      tripId: trip.id,
      candidateCount: Math.min(12, recommendations.data.recommendations.length),
      stopCount: trip.stops.length,
    });
  }, [recordExperience, recommendations.data, trip]);
  const [selectedStopId, setSelectedStopId] = React.useState<string | null>(null);
  const [reorderFeedback, setReorderFeedback] = React.useState<string | null>(null);
  const addPromotedLoad = React.useCallback((candidateId: string, loadId: string, expectedVersion: number) => {
    addLoad.mutate({ requestId: requestId(), expectedVersion, loadId }, {
      onSuccess: () => {
        setPromotedCandidateId(candidateId);
        setPendingPromotion(null);
      },
      onError: () => setPendingPromotion({ candidateId, loadId }),
    });
  }, [addLoad]);
  React.useEffect(() => {
    const created = (event: Event) => {
      if (!pendingPromotion || !trip) return;
      const loadId = (event as CustomEvent<{ loadId?: string }>).detail?.loadId;
      if (!loadId) return;
      setPendingPromotion({ candidateId: pendingPromotion.candidateId, loadId });
      addPromotedLoad(pendingPromotion.candidateId, loadId, trip.version);
    };
    const cancelled = () => setPendingPromotion(null);
    window.addEventListener(NEW_LOAD_CREATED_EVENT, created);
    window.addEventListener(NEW_LOAD_CANCELLED_EVENT, cancelled);
    return () => {
      window.removeEventListener(NEW_LOAD_CREATED_EVENT, created);
      window.removeEventListener(NEW_LOAD_CANCELLED_EVENT, cancelled);
    };
  }, [addPromotedLoad, pendingPromotion, trip]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      keyboardCodes: { start: ["Space"], cancel: ["Escape", "Tab"], end: ["Space", "Enter"] },
    })
  );
  const announcements = React.useMemo<Announcements>(() => ({
    onDragStart: ({ active }) => `Picked up stop ${String(active.id)}.`,
    onDragOver: ({ over }) => over ? `Moving over stop ${String(over.id)}.` : "Not over a stop.",
    onDragEnd: ({ over }) => over ? `Dropped at stop ${String(over.id)}.` : "Drop cancelled.",
    onDragCancel: () => "Stop reorder cancelled.",
  }), []);

  if (tripQuery.error && !trip) return <QueryError message={tripQuery.error.message} onRetry={() => void tripQuery.refetch()} />;
  if (tripQuery.isLoading || !trip) return <BlockSkeleton className="h-[620px]" />;
  const orderedIds = trip.stops.map(({ id }) => id);
  const commitOrder = (next: string[]) => {
    if (next.every((id, index) => id === orderedIds[index])) return;
    const violation = tripStopDependencyViolation(next, trip.movements);
    if (violation) {
      const movement = trip.movements.find(({ id }) => id === violation.movementId);
      setReorderFeedback(
        `That move would put ${movement?.vehicleLabel ?? "a vehicle"} at delivery before pickup. Keep every pickup ahead of its delivery.`
      );
      return;
    }
    setReorderFeedback(null);
    reorder.mutate(
      { requestId: requestId(), expectedVersion: trip.version, stopIds: next },
      {
        onError: (error) => setReorderFeedback(error.message),
        onSuccess: () => setReorderFeedback(null),
      }
    );
  };
  const onDragEnd = (event: DragEndEvent) => {
    if (!event.over) return;
    const target = orderedIds.indexOf(String(event.over.id));
    commitOrder(moveStopToIndex(orderedIds, String(event.active.id), target));
  };
  const assignSelection = (
    patch: Partial<Pick<TripDetail, "driverId" | "truckId" | "trailerId">>,
    onSuccess?: () => void
  ) => {
    assign.mutate({
      requestId: requestId(),
      expectedVersion: trip.version,
      driverId: patch.driverId === undefined ? trip.driverId : patch.driverId,
      truckId: patch.truckId === undefined ? trip.truckId : patch.truckId,
      trailerId: patch.trailerId === undefined ? trip.trailerId : patch.trailerId,
    }, { onSuccess });
  };
  const timeline = new Map(trip.capacity.timeline.map((point) => [point.stopId, point.onboardAfter]));
  const planning = trip.status === "Planning";
  const writing = !planning || reorder.isPending || assign.isPending || ready.isPending;
  const promoteCandidate = (candidate: TripScenarioCandidateInput) => {
    if (pendingPromotion) {
      if (pendingPromotion.candidateId === candidate.candidateId && pendingPromotion.loadId) {
        addPromotedLoad(candidate.candidateId, pendingPromotion.loadId, trip.version);
      }
      return;
    }
    const prefill = tripCandidateLoadPrefill({
      candidate,
      driverId: trip.driverId ?? undefined,
      pickupDate: trip.plannedStartAt?.slice(0, 10) ?? new Date().toISOString().slice(0, 10),
    });
    if (!prefill) return;
    setPendingPromotion({ candidateId: candidate.candidateId, loadId: null });
    requestNewLoad(prefill);
  };
  return (
    <div className="space-y-5">
      {tripQuery.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-error-bg px-4 py-3 text-xs font-semibold text-error">
          <span>Couldn&apos;t refresh the Trip. The last reviewed plan remains visible.</span>
          <Button size="sm" variant="secondary" onClick={() => void tripQuery.refetch()}>Retry</Button>
        </div>
      ) : null}
      {planning ? <TripPlanEditor trip={trip} /> : null}
      {planning ? (
        <TripPlanningCandidateShelf
          scope="trip"
          tripId={trip.id}
          items={attachedCandidateItems}
          loading={attachedCandidates.isLoading}
          error={attachedCandidates.error}
          onRetry={() => void attachedCandidates.refetch()}
          hasNextPage={attachedCandidates.hasNextPage === true}
          loadingMore={attachedCandidates.isFetchingNextPage}
          onLoadMore={() => void attachedCandidates.fetchNextPage()}
          onPromote={promoteCandidate}
          promotedCandidateId={promotedCandidateId}
        />
      ) : null}
      {pendingPromotion?.loadId ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-bg px-4 py-3 text-xs font-semibold text-warning">
          <span>The booked Load was created, but the Trip changed before it could be added. Review the refreshed plan, then retry the exact add.</span>
          <Button size="sm" variant="secondary" isLoading={addLoad.isPending} onClick={() => addPromotedLoad(pendingPromotion.candidateId, pendingPromotion.loadId!, trip.version)}>Retry add to Trip</Button>
        </div>
      ) : null}
      <TripRoutePanel
        trip={trip}
        selectedStopId={selectedStopId}
        onSelectStop={setSelectedStopId}
      />
      <div className="grid min-h-[620px] gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
      <section aria-labelledby="trip-stop-canvas-heading">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">Built · {trip.tripNumber}</p>
            <h3 id="trip-stop-canvas-heading" className="mt-1 text-lg font-bold text-foreground">Ordered stop canvas</h3>
            <p className="mt-1 text-xs text-muted-foreground">Drag a stop or use its arrow controls. Invalid pickup/delivery order is refused server-side.</p>
          </div>
          {onOpenTrip ? <Button size="sm" variant="outline" onClick={() => onOpenTrip(trip.id)}>Open full Trip</Button> : null}
        </div>
        <DndContext sensors={sensors} onDragEnd={onDragEnd} accessibility={{ announcements }}>
          <Card className="gap-0 overflow-hidden p-0 shadow-none">
            {reorderFeedback ? (
              <div role="alert" className="border-b bg-warning-bg px-4 py-3 text-xs font-semibold leading-5 text-warning">
                {reorderFeedback}
              </div>
            ) : null}
            <ol aria-label="Ordered Trip stops">
              {trip.stops.map((stop, index) => (
                <DraggableStop
                  key={stop.id}
                  stop={stop}
                  index={index}
                  total={trip.stops.length}
                  onboardAfter={timeline.get(stop.id) ?? 0}
                  disabled={writing}
                  canMoveUp={canMoveTripStop(orderedIds, trip.movements, stop.id, index - 1)}
                  canMoveDown={canMoveTripStop(orderedIds, trip.movements, stop.id, index + 1)}
                  selected={selectedStopId === stop.id}
                  onSelect={() => setSelectedStopId(stop.id)}
                  onMove={(target) => commitOrder(moveStopToIndex(orderedIds, stop.id, target))}
                />
              ))}
            </ol>
          </Card>
        </DndContext>
      </section>
      <aside className="space-y-4" aria-label="Trip assignment and readiness">
        <Card className="gap-4 shadow-none">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Primary assignment</p>
            <p className="mt-1 text-sm font-bold text-foreground">Driver and rig</p>
          </div>
          {planning && recommendations.isLoading && !recommendations.data ? (
            <BlockSkeleton className="h-24" />
          ) : null}
          {planning && recommendations.error ? (
            <div role="alert" className="flex items-start justify-between gap-3 rounded-lg bg-error-bg px-3 py-3 text-xs text-error">
              <span>{recommendations.data ? "Couldn’t refresh equipment fits. Last reviewed suggestions remain visible." : recommendations.error.message}</span>
              <Button size="sm" variant="secondary" onClick={() => void recommendations.refetch()}>Retry</Button>
            </div>
          ) : null}
          {planning && recommendations.data?.recommendations.length ? (
            <div className="overflow-hidden rounded-lg border bg-primary/[0.035]">
              <div className="flex items-start gap-2 border-b px-3 py-3">
                <Sparkle className="mt-0.5 size-4 shrink-0 text-primary" />
                <div>
                  <p className="text-xs font-black text-foreground">Best available equipment fit</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">Human approval required. Driver proximity is not guessed.</p>
                </div>
              </div>
              <ul className="divide-y">
                {recommendations.data.recommendations.slice(0, 3).map((candidate) => {
                  const decisionReasons = candidate.reasons.filter(({ severity }) => severity === "blocker" || severity === "unknown");
                  const current = candidate.driverId === trip.driverId &&
                    candidate.truck?.id === trip.truckId &&
                    candidate.trailer?.id === trip.trailerId;
                  return (
                    <li key={candidate.driverId} className="flex min-h-[68px] items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-xs font-black text-foreground">{candidate.driverName}</p>
                          {candidate.recommended ? <Badge variant={candidate.eligibility === "eligible_with_unknowns" ? "warning" : "info"}>{candidate.eligibility === "eligible_with_unknowns" ? "Suggested with unknowns" : "Suggested"}</Badge> : null}
                          <Badge variant={candidate.eligibility === "ineligible" ? "error" : candidate.eligibility === "eligible_with_unknowns" ? "warning" : "success"}>
                            {candidate.capacitySlack == null ? "Capacity unknown" : `${candidate.capacitySlack} spare`}
                          </Badge>
                        </div>
                        {decisionReasons.length > 0 ? (
                          <ul className="mt-1 space-y-0.5 text-xs leading-4 text-muted-foreground">
                            {decisionReasons.slice(0, 2).map((reason) => <li key={reason.code}>• {reason.message}</li>)}
                            {decisionReasons.length > 2 ? <li>• {decisionReasons.length - 2} more fact{decisionReasons.length - 2 === 1 ? "" : "s"} need review</li> : null}
                          </ul>
                        ) : (
                          <p className="mt-1 truncate text-xs text-muted-foreground">
                            {[candidate.truck?.label, candidate.trailer?.label].filter(Boolean).join(" · ") || "Eligible assignment"}
                          </p>
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={writing || current || candidate.eligibility === "ineligible"}
                        onClick={() => assignSelection({
                          driverId: candidate.driverId,
                          truckId: candidate.truck?.id ?? null,
                          trailerId: candidate.trailer?.id ?? null,
                        }, () => recordExperience({
                          eventName: "assignment_recommendation_reviewed",
                          resultCode: "accepted",
                          tripId: trip.id,
                          candidateCount: Math.min(12, recommendations.data?.recommendations.length ?? 0),
                        }))}
                      >
                        {current ? "Current" : "Apply"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
              {recommendations.data.recommendations.length > 3 ? <p className="border-t px-3 py-2 text-xs text-muted-foreground">Showing the top 3 of {recommendations.data.recommendations.length} available fits.</p> : null}
            </div>
          ) : planning && recommendations.data ? (
            <div className="rounded-lg border border-dashed px-3 py-4 text-xs text-muted-foreground">
              No safe assignment suggestion is available. Review the driver and rig fields below.
            </div>
          ) : null}
          <div className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            <span id="trip-canvas-driver-label">Driver</span>
            <AntdSelect
              className="mt-1 h-10 w-full"
              value={trip.driverId}
              loading={driversQuery.isLoading}
              disabled={writing}
              placeholder="Select driver"
              aria-labelledby="trip-canvas-driver-label"
              options={(driversQuery.data ?? []).filter(({ status }) => status === "Active").map((driver) => ({ value: driver.id, label: driver.name }))}
              onChange={(driverId) => assignSelection({ driverId })}
            />
            {driversQuery.error ? <p role="alert" className="mt-1 text-xs normal-case tracking-normal text-error">Couldn&apos;t refresh active drivers. Existing selection remains visible.</p> : null}
          </div>
          <FleetSelector kind="truck" label="Truck" selectedId={trip.truckId} selectedUnitNumber={trip.truck?.label ?? null} disabled={writing} onAssign={(truckId) => assignSelection({ truckId: truckId || null })} />
          <FleetSelector kind="trailer" label="Trailer" selectedId={trip.trailerId} selectedUnitNumber={trip.trailer?.label ?? null} disabled={writing} onAssign={(trailerId) => assignSelection({ trailerId: trailerId || null })} />
        </Card>
        <Card className="grid grid-cols-3 gap-0 overflow-hidden p-0 shadow-none">
          {[
            ["Peak onboard", trip.capacity.peakOnboard],
            ["Final onboard", trip.capacity.finalOnboard],
            ["Capacity", trip.capacity.nominalCapacity ?? "Not set"],
          ].map(([label, value]) => (
            <div key={label} className="border-r px-3 py-4 text-center last:border-0">
              <p className="font-mono text-xl font-bold tabular-nums text-foreground">{value}</p>
              <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
            </div>
          ))}
        </Card>
        <ReadinessPanel
          trip={trip}
          pending={ready.isPending}
          onMarkReady={() => ready.mutate({ requestId: requestId(), expectedVersion: trip.version })}
        />
      </aside>
      </div>
    </div>
  );
}
