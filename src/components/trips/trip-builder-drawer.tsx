"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { useQueryClient } from "@tanstack/react-query";
import { Drawer, Segmented, Select as AntdSelect } from "antd";
import { FleetSelector } from "@/components/fleet-selector";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/kit/alert-dialog";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Input } from "@/components/kit/input";
import { X } from "@/components/kit/icons";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useTripBuilderCandidates } from "@/lib/hooks/use-trip-builder";
import { useBuildDriverDayTrip, useCreateTrip } from "@/lib/hooks/use-trip-mutations";
import { tripBuilderCandidatesKey } from "@/lib/hooks/trip-keys";
import { useTripExperienceRecorder } from "@/lib/hooks/use-trip-experience-recorder";
import { RequestJsonError } from "@/lib/hooks/request-json";
import { toDayStringInTimeZone } from "@/lib/date-utils";
import {
  NEW_LOAD_CANCELLED_EVENT,
  NEW_LOAD_CREATED_EVENT,
  requestNewLoad,
} from "@/lib/new-load-event";
import type { TripScenarioCandidateInput } from "@/lib/trips/scenario-contract";
import type { TripBuilderQuery } from "@/lib/trips/contract";
import type { TripPlanningCandidateSelection } from "@/lib/trips/contract";
import { tripCandidateLoadPrefill } from "@/lib/trips/candidate-promotion";
import { planTripTiming } from "@/lib/trips/create-plan";
import { TripEmptyPlanForm } from "./trip-empty-plan-form";
import { TripScenarioWorkspace } from "./trip-scenario-workspace";
import { tripWorkspaceDrawerBodyStyle } from "./trip-drawer-styles";

const TripBuilderCanvas = dynamic(
  () => import("./trip-builder-canvas").then((module) => module.TripBuilderCanvas),
  { ssr: false, loading: () => <BlockSkeleton className="h-[620px]" /> }
);

type TripCreationMode = "freight" | "flexible";

/**
 * Ant's `.ant-segmented-item-label` ships `overflow:hidden` + the shared
 * text-ellipsis mixin and pins `line-height` to the control height, so a `block`
 * Segmented at `size="large"` silently ellipsized BOTH mode labels at a 375px
 * viewport. Let the label wrap and centre instead of truncating — a mode toggle
 * that reads "Build from fre…" / "Start flexible …" is an unreadable control,
 * not a styling nit.
 */
const MODE_TOGGLE_LABEL_CLASS = [
  "[&_.ant-segmented-item-label]:!flex",
  "[&_.ant-segmented-item-label]:!min-h-11",
  "[&_.ant-segmented-item-label]:!items-center",
  "[&_.ant-segmented-item-label]:!justify-center",
  "[&_.ant-segmented-item-label]:!overflow-visible",
  "[&_.ant-segmented-item-label]:!whitespace-normal",
  "[&_.ant-segmented-item-label]:!px-2",
  "[&_.ant-segmented-item-label]:!py-1.5",
  "[&_.ant-segmented-item-label]:!text-center",
  "[&_.ant-segmented-item-label]:!text-sm",
  "[&_.ant-segmented-item-label]:!leading-5",
  "sm:[&_.ant-segmented-item-label]:!text-base",
].join(" ");

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-${Date.now()}-${Math.random()}`;
}

function todayDay(): string {
  return toDayStringInTimeZone(
    new Date(),
    Intl.DateTimeFormat().resolvedOptions().timeZone
  );
}

export function TripBuilderDrawer({
  open,
  onClose,
  onOpenTrip,
}: {
  open: boolean;
  onClose: () => void;
  onOpenTrip: (id: string) => void;
}) {
  const driversQuery = useDrivers({ enabled: open });
  const [driverId, setDriverId] = React.useState<string | null>(null);
  const [pickupDate, setPickupDate] = React.useState("");
  const [truckId, setTruckId] = React.useState<string | null>(null);
  const [trailerId, setTrailerId] = React.useState<string | null>(null);
  const [builtTripId, setBuiltTripId] = React.useState<string | null>(null);
  const [pendingPromotionId, setPendingPromotionId] = React.useState<string | null>(null);
  const [promotedCandidateId, setPromotedCandidateId] = React.useState<string | null>(null);
  const [scenarioDirty, setScenarioDirty] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const [creationMode, setCreationMode] = React.useState<TripCreationMode>("freight");
  const [pendingMode, setPendingMode] = React.useState<TripCreationMode | null>(null);
  const queryClient = useQueryClient();
  React.useEffect(() => setPickupDate(todayDay()), []);
  const query = React.useMemo<TripBuilderQuery | null>(() =>
    driverId && pickupDate ? {
      driverId,
      pickupDate,
      ...(truckId ? { truckId } : {}),
      ...(trailerId ? { trailerId } : {}),
    } : null,
  [driverId, pickupDate, trailerId, truckId]);
  const candidates = useTripBuilderCandidates(open && !builtTripId ? query : null);
  const build = useBuildDriverDayTrip();
  const createShell = useCreateTrip();
  const recordExperience = useTripExperienceRecorder();
  const wasOpen = React.useRef(false);
  React.useEffect(() => {
    if (open && !wasOpen.current) {
      recordExperience({ eventName: "workspace_opened", resultCode: "shown" });
    }
    wasOpen.current = open;
  }, [open, recordExperience]);
  const selectedDriver = (driversQuery.data ?? []).find((driver) => driver.id === driverId);
  const proposal = candidates.data;

  const chooseDriver = (nextDriverId: string) => {
    const driver = (driversQuery.data ?? []).find(({ id }) => id === nextDriverId);
    setDriverId(nextDriverId);
    setTruckId(driver?.truckId ?? null);
    setTrailerId(driver?.trailerId ?? null);
    setBuiltTripId(null);
  };
  const close = () => {
    setBuiltTripId(null);
    setPendingPromotionId(null);
    setPromotedCandidateId(null);
    setScenarioDirty(false);
    setDiscardOpen(false);
    setCreationMode("freight");
    setPendingMode(null);
    onClose();
  };
  const requestClose = () => {
    if (scenarioDirty && !builtTripId) {
      setPendingMode(null);
      setDiscardOpen(true);
      return;
    }
    close();
  };
  const requestMode = (next: TripCreationMode) => {
    if (next === creationMode) return;
    if (scenarioDirty && !builtTripId) {
      setPendingMode(next);
      setDiscardOpen(true);
      return;
    }
    setCreationMode(next);
  };
  const confirmDiscard = () => {
    if (pendingMode) {
      setScenarioDirty(false);
      setCreationMode(pendingMode);
      setPendingMode(null);
      setDiscardOpen(false);
      return;
    }
    close();
  };
  const create = (reviewed: {
    loadIds: string[];
    bookedCommitFingerprint: string;
    candidateSelections: TripPlanningCandidateSelection[];
  }) => {
    if (!proposal || !driverId) return;
    const onSuccess = (receipt: { tripId: string }) => {
      setBuiltTripId(receipt.tripId);
      recordExperience({
        eventName: "scenario_commit_completed",
        resultCode: "succeeded",
        tripId: receipt.tripId,
        loadCount: reviewed.loadIds.length,
        candidateCount: reviewed.candidateSelections.length,
      });
    };
    const onError = (error: Error) => recordExperience({
      eventName: "scenario_commit_completed",
      resultCode: error instanceof RequestJsonError && error.status === 409
        ? "stale"
        : error instanceof RequestJsonError && (error.status === 400 || error.status === 422)
          ? "validation_failed"
          : "failed",
      loadCount: reviewed.loadIds.length,
      candidateCount: reviewed.candidateSelections.length,
    });
    if (reviewed.loadIds.length === 0) {
      const timing = planTripTiming({
        mode: "day",
        day: pickupDate,
        startLocal: "",
        endLocal: "",
      });
      if (!timing.ok) return;
      createShell.mutate({
        requestId: requestId(),
        driverId,
        truckId,
        trailerId,
        plannedStartAt: timing.plannedStartAt,
        plannedEndAt: timing.plannedEndAt,
        startAnchorReceipt: null,
        endAnchorReceipt: null,
        candidateSelections: reviewed.candidateSelections,
      }, { onSuccess, onError });
      return;
    }
    build.mutate({
      requestId: requestId(),
      bookedCommitFingerprint: reviewed.bookedCommitFingerprint,
      driverId,
      pickupDate,
      loadIds: reviewed.loadIds,
      truckId,
      trailerId,
      candidateSelections: reviewed.candidateSelections,
    }, {
      onSuccess,
      onError,
    });
  };
  const promoteCandidate = (candidate: TripScenarioCandidateInput) => {
    const prefill = tripCandidateLoadPrefill({
      candidate,
      driverId: driverId ?? undefined,
      pickupDate,
    });
    if (!prefill) return;
    setPendingPromotionId(candidate.candidateId);
    requestNewLoad(prefill);
  };
  React.useEffect(() => {
    if (!pendingPromotionId) return;
    const created = () => {
      setPromotedCandidateId(pendingPromotionId);
      setPendingPromotionId(null);
      void queryClient.invalidateQueries({ queryKey: tripBuilderCandidatesKey });
    };
    const cancelled = () => setPendingPromotionId(null);
    window.addEventListener(NEW_LOAD_CREATED_EVENT, created);
    window.addEventListener(NEW_LOAD_CANCELLED_EVENT, cancelled);
    return () => {
      window.removeEventListener(NEW_LOAD_CREATED_EVENT, created);
      window.removeEventListener(NEW_LOAD_CANCELLED_EVENT, cancelled);
    };
  }, [pendingPromotionId, queryClient]);

  return (
    <>
      <Drawer
      open={open}
      onClose={requestClose}
      placement="right"
      size="min(1420px, 100vw)"
      zIndex={90}
      closable={false}
      title={null}
      aria-labelledby="trip-builder-title"
      destroyOnHidden
      styles={{ body: tripWorkspaceDrawerBodyStyle }}
    >
      <header className="sticky top-0 z-20 border-b bg-background/95 px-5 py-4 backdrop-blur">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary">Trip Operations</p>
            <h2 id="trip-builder-title" className="mt-1 text-xl font-bold text-foreground">
              {builtTripId
                ? "Trip built — finish the run plan"
                : creationMode === "freight"
                  ? "Build a profitable driver-day"
                  : "Start a flexible Trip plan"}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {builtTripId
                ? "Order stops, confirm the rig, and clear release blockers."
                : creationMode === "freight"
                  ? "Stage booked and outside freight, compare the run, then commit only what you reviewed."
                  : "Create an empty or partially planned shell, then add freight and assignments when they are known."}
            </p>
          </div>
          <Button size="icon-sm" variant="ghost" onClick={requestClose} aria-label="Close Trip builder"><X /></Button>
        </div>
      </header>

      <div className="p-5">
        {builtTripId ? (
          <TripBuilderCanvas tripId={builtTripId} onOpenTrip={(id) => { close(); onOpenTrip(id); }} />
        ) : (
          <>
            <div className="mb-5 rounded-xl border border-border-strong bg-card p-2 shadow-sm">
              <Segmented<TripCreationMode>
                block
                size="large"
                className={MODE_TOGGLE_LABEL_CLASS}
                aria-label="Trip creation method"
                value={creationMode}
                onChange={requestMode}
                options={[
                  { value: "freight", label: "Build from freight" },
                  { value: "flexible", label: "Start flexible plan" },
                ]}
              />
            </div>
            {creationMode === "flexible" ? (
              <TripEmptyPlanForm
                drivers={driversQuery.data ?? []}
                driversLoading={driversQuery.isLoading}
                driversError={driversQuery.error}
                onRetryDrivers={() => void driversQuery.refetch()}
                onCreated={(receipt) => setBuiltTripId(receipt.tripId)}
              />
            ) : (
              <>
            <Card className="mb-5 grid gap-4 shadow-none md:grid-cols-2 xl:grid-cols-4">
              <div className="text-xs font-semibold text-muted-foreground">
                <span id="trip-builder-driver-label">Driver</span>
                <AntdSelect
                  className="mt-1 h-10 w-full"
                  value={driverId}
                  loading={driversQuery.isLoading}
                  placeholder="Select an active driver"
                  aria-labelledby="trip-builder-driver-label"
                  options={(driversQuery.data ?? []).filter(({ status }) => status === "Active").map((driver) => ({ value: driver.id, label: driver.name }))}
                  onChange={chooseDriver}
                />
              </div>
              <label htmlFor="trip-builder-day" className="text-xs font-semibold text-muted-foreground">
                Pickup day
                <Input id="trip-builder-day" type="date" className="mt-1" value={pickupDate} onChange={(event) => { setPickupDate(event.target.value); setBuiltTripId(null); }} />
              </label>
              <FleetSelector kind="truck" label="Truck" selectedId={truckId} selectedUnitNumber={selectedDriver?.truck?.unitNumber ?? null} onAssign={(value) => setTruckId(value || null)} />
              <FleetSelector kind="trailer" label="Trailer" selectedId={trailerId} selectedUnitNumber={selectedDriver?.trailer?.unitNumber ?? null} onAssign={(value) => setTrailerId(value || null)} />
            </Card>
            {driversQuery.error ? (
              <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-error-bg px-4 py-3 text-xs font-semibold text-error">
                <span>Couldn&apos;t refresh drivers. Existing selections remain visible.</span>
                <Button size="lg" variant="secondary" onClick={() => void driversQuery.refetch()}>Retry</Button>
              </div>
            ) : null}

            {!query ? (
              <Card className="border-dashed px-6 py-20 text-center shadow-none">
                <p className="text-base font-semibold text-foreground">Select the driver who owns the day</p>
                <p className="mt-2 text-sm text-muted-foreground">Haulspan will find that driver&apos;s loads and unassigned booked freight for the pickup day.</p>
              </Card>
            ) : candidates.isLoading && !proposal ? (
              <BlockSkeleton className="h-[620px]" />
            ) : candidates.error && !proposal ? (
              <QueryError message={candidates.error.message} onRetry={() => void candidates.refetch()} />
            ) : proposal ? (
              <>
                {candidates.error ? (
                  <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-error-bg px-4 py-3 text-xs font-semibold text-error">
                    <span>Couldn&apos;t refresh the freight pool. The last reviewed candidates remain visible.</span>
                    <Button size="lg" variant="secondary" onClick={() => void candidates.refetch()}>Retry</Button>
                  </div>
                ) : null}
                <TripScenarioWorkspace
                  key={`${query.driverId}:${query.pickupDate}:${query.truckId ?? ""}:${query.trailerId ?? ""}`}
                  query={query}
                  proposal={proposal}
                  pending={build.isPending || createShell.isPending}
                  onBuild={create}
                  onPromoteCandidate={promoteCandidate}
                  promotedCandidateId={promotedCandidateId}
                  onDirtyChange={setScenarioDirty}
                />
              </>
            ) : null}
              </>
            )}
          </>
        )}
      </div>
      </Drawer>
      <AlertDialog open={discardOpen} onOpenChange={(next) => {
        setDiscardOpen(next);
        if (!next) setPendingMode(null);
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this Trip sandbox?</AlertDialogTitle>
            <AlertDialogDescription>
              Your current staged choices will be cleared. Saved planning candidates remain on the candidate bench, and no Billing or Trip records have been changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep planning</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmDiscard}>
              {pendingMode ? "Discard and switch" : "Discard sandbox"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
