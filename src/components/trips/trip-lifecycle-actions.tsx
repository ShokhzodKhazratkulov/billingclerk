"use client";

import * as React from "react";
import { InputNumber, Modal } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Textarea } from "@/components/kit/textarea";
import { useConfirm } from "@/components/kit/confirm";
import {
  useAmendTrip,
  useCancelTrip,
  useCompleteTrip,
  useExecuteTrip,
  useMarkTripReady,
  useReleaseTrip,
} from "@/lib/hooks/use-trip-mutations";
import { useTripCloseoutPay, type TripCloseoutPayControl } from "@/lib/hooks/use-trip-closeout-pay";
import { useTripSettings } from "@/lib/hooks/use-trip-settings";
import { tripCloseoutPayOffered } from "@/lib/trips/closeout-pay";
import { canOverrideTripCapacity } from "@/lib/trips/settings-contract";
import type { TripDetail, TripStopSummary } from "@/lib/trips/types";
import { firstTripRefusal, tripRefusal, type TripRefusal } from "./trip-client-refusals";
import { TripCloseoutPayArm, TripCloseoutPayNotice } from "./trip-closeout-pay-panel";
import { departConfirmation, unrecordedStopWork } from "./trip-depart-confirmation";
import { tripDialogModalStyles } from "./trip-drawer-styles";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-${Date.now()}-${Math.random()}`;
}

/**
 * Every Trip write route answers a refusal with the server's own human
 * sentence. Rendering it next to the button the user pressed is the contract:
 * a corner toast alone let `trip_custody_blocked` read as a dead button.
 */
function TripRefusalNotice({ refusal }: { refusal: TripRefusal | null }) {
  if (!refusal) return null;
  return (
    <p
      role="alert"
      data-refusal-code={refusal.code ?? undefined}
      className="rounded-lg bg-error-bg px-3 py-3 text-xs font-semibold leading-5 text-error"
    >
      {refusal.message}
    </p>
  );
}

type DialogMode = "capacity" | "reopen" | "amend" | "cancel" | "complete" | null;

function LifecycleDialog({
  mode,
  trip,
  order,
  reason,
  actualMiles,
  pending,
  refusal,
  closeoutPay,
  onOrderChange,
  onReasonChange,
  onMilesChange,
  onCancel,
  onSubmit,
}: {
  mode: DialogMode;
  trip: TripDetail;
  order: string[];
  reason: string;
  actualMiles: number | null;
  pending: boolean;
  refusal: TripRefusal | null;
  closeoutPay: TripCloseoutPayControl;
  onOrderChange: (order: string[]) => void;
  onReasonChange: (reason: string) => void;
  onMilesChange: (miles: number | null) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const title = {
    capacity: "Override capacity check",
    reopen: "Reopen Trip planning",
    amend: "Amend released stop order",
    cancel: "Cancel Trip",
    complete: "Complete office closeout",
  }[mode ?? "cancel"];
  const needsReason = mode !== "complete" || trip.closeout.warnings.length > 0;
  const orderChanged = order.some((id, index) => id !== trip.stops[index]?.id);
  return (
    <Modal
      open={mode !== null}
      title={title}
      onCancel={onCancel}
      onOk={onSubmit}
      okText={mode === "complete" ? "Complete Trip" : "Save decision"}
      confirmLoading={pending}
      okButtonProps={{
        disabled: (needsReason && reason.trim().length < 3) || (mode === "amend" && !orderChanged),
      }}
      destroyOnHidden
      styles={tripDialogModalStyles}
    >
      {/* A refusal fired FROM this dialog leaves the dialog open; without this
          the server's sentence never reaches the user behind the mask. */}
      {refusal ? (
        <p
          role="alert"
          data-refusal-code={refusal.code ?? undefined}
          className="mb-4 rounded-lg bg-error-bg px-3 py-3 text-xs font-semibold leading-5 text-error"
        >
          {refusal.message}
        </p>
      ) : null}
      {mode === "amend" && (
        <ol className="mb-4 divide-y rounded-md border" aria-label="Amended stop order">
          {order.map((stopId, index) => {
            const stop = trip.stops.find(({ id }) => id === stopId);
            return (
              <li key={stopId} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate text-sm font-medium">
                  <span className="mr-2 font-mono text-xs text-primary">{index + 1}</span>
                  {stop?.name ?? stopId}
                </span>
                <span className="flex gap-1">
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={index === 0}
                    onClick={() => {
                      const next = [...order];
                      [next[index - 1], next[index]] = [next[index], next[index - 1]];
                      onOrderChange(next);
                    }}
                  >Up</Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={index === order.length - 1}
                    onClick={() => {
                      const next = [...order];
                      [next[index], next[index + 1]] = [next[index + 1], next[index]];
                      onOrderChange(next);
                    }}
                  >Down</Button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {/* The pay step is OPTIONAL and orchestrated entirely on the client: the
          completion POST below is unchanged and never waits on pay. */}
      {mode === "complete" && closeoutPay.offered && (
        <TripCloseoutPayArm
          armed={closeoutPay.armed}
          manualDollars={closeoutPay.manualDollars}
          manualError={closeoutPay.manualError}
          disabled={pending}
          onArmedChange={closeoutPay.setArmed}
          onManualDollarsChange={closeoutPay.setManualDollars}
        />
      )}
      {mode === "complete" && (
        <label htmlFor="trip-closeout-actual-miles" className="mb-4 block text-xs font-semibold text-muted-foreground">
          Actual miles
          <InputNumber
            id="trip-closeout-actual-miles"
            className="mt-1 w-full"
            min={0}
            max={10_000_000}
            precision={0}
            value={actualMiles}
            placeholder="Enter actual Trip mileage"
            onChange={(value) => onMilesChange(typeof value === "number" ? value : null)}
          />
        </label>
      )}
      <label className="block text-xs font-semibold text-muted-foreground">
        {mode === "complete" ? "Office override reason" : "Reason"}
        <Textarea
          className="mt-1"
          value={reason}
          maxLength={500}
          placeholder={mode === "complete" && trip.closeout.warnings.length === 0
            ? "Optional when all closeout checks pass"
            : "Required — recorded in the Trip audit trail"}
          onChange={(event) => onReasonChange(event.target.value)}
        />
      </label>
    </Modal>
  );
}

export function TripLifecycleActions({ trip, role }: { trip: TripDetail; role?: string }) {
  const ready = useMarkTripReady(trip.id);
  const release = useReleaseTrip(trip.id);
  const amend = useAmendTrip(trip.id);
  const execute = useExecuteTrip(trip.id);
  const complete = useCompleteTrip(trip.id);
  const cancel = useCancelTrip(trip.id);
  const [mode, setMode] = React.useState<DialogMode>(null);
  const [reason, setReason] = React.useState("");
  const [actualMiles, setActualMiles] = React.useState<number | null>(trip.closeout.actualMiles);
  const [order, setOrder] = React.useState(() => trip.stops.map(({ id }) => id));
  React.useEffect(() => setOrder(trip.stops.map(({ id }) => id)), [trip.stops]);
  React.useEffect(() => setActualMiles(trip.closeout.actualMiles), [trip.closeout.actualMiles]);

  const canDispatch = ["owner", "admin", "dispatcher"].includes(role ?? "");
  const canExecute = canDispatch || role === "driver";
  const canComplete = ["owner", "admin"].includes(role ?? "");
  const canCancel = canDispatch && (
    trip.status === "Planning" ||
    trip.status === "Ready" ||
    trip.status === "Released"
  );
  const pending = ready.isPending || release.isPending || amend.isPending ||
    execute.isPending || complete.isPending || cancel.isPending;
  const capacityOnly = trip.readiness.blockers.length > 0 && trip.readiness.blockers.every(
    (blocker) => blocker.code === "capacity"
  );
  // The SERVER authorizes whoever `capacityOverrideRoles` names, so the button
  // reads the same org setting through the same predicate. A hardcoded list here
  // silently withheld the action from a dispatcher the org had granted it to.
  const { data: tripSettings } = useTripSettings();
  const canOverrideCapacity = Boolean(
    tripSettings && canOverrideTripCapacity(tripSettings, role ?? "")
  );
  // Owner ruling: closeout is the natural home for recording driver pay. It is
  // offered only when the org switch is on and the actor may write pay; the
  // compensation routes remain the enforcement (C-2).
  const closeoutPay = useTripCloseoutPay(trip.id, {
    offered: tripCloseoutPayOffered({
      driverPayEnabled: tripSettings?.driverPayEnabled,
      role,
    }),
  });

  // One notice for whichever lifecycle write was refused; the buttons are
  // mutually exclusive per status, so at most one of these is ever populated
  // by a live attempt.
  const refusal = firstTripRefusal([
    ready.error,
    release.error,
    amend.error,
    execute.error,
    complete.error,
    cancel.error,
  ]);

  const openDialog = (next: Exclude<DialogMode, null>) => {
    // Don't reopen a dialog showing the PREVIOUS attempt's refusal.
    for (const mutation of [ready, release, amend, execute, complete, cancel]) {
      if (mutation.error) mutation.reset();
    }
    setMode(next);
  };
  const closeDialog = () => {
    setMode(null);
    setReason("");
  };
  const submitDialog = () => {
    const done = { onSuccess: closeDialog };
    if (mode === "capacity") {
      ready.mutate({ requestId: requestId(), expectedVersion: trip.version, capacityOverrideReason: reason.trim() }, done);
    } else if (mode === "reopen") {
      amend.mutate({ requestId: requestId(), expectedVersion: trip.version, action: "reopen_planning", reason: reason.trim() }, done);
    } else if (mode === "amend") {
      amend.mutate({ requestId: requestId(), expectedVersion: trip.version, action: "reorder_stops", reason: reason.trim(), stopIds: order }, done);
    } else if (mode === "cancel") {
      cancel.mutate({ requestId: requestId(), expectedVersion: trip.version, reason: reason.trim() }, done);
    } else if (mode === "complete") {
      // Validate the operator's optional pay amount BEFORE completing, so an
      // unreadable amount can never leave a Completed Trip with a pay step
      // that refuses to start.
      const prepared = closeoutPay.armed ? closeoutPay.prepare() : null;
      if (prepared && !prepared.ok) return;
      complete.mutate({
        requestId: requestId(),
        expectedVersion: trip.version,
        actualMiles,
        overrideReason: reason.trim() || null,
      }, {
        onSuccess: () => {
          closeDialog();
          // The Trip is Completed from here on. Whatever the pay step does
          // next is reported as its own outcome.
          if (prepared?.ok) closeoutPay.start(prepared.manualCents);
        },
      });
    }
  };

  /**
   * The pay dialog MUST keep its position across the status flip. A successful
   * closeout turns this Trip into a read-only one mid-flight, and if the pay
   * dialog moved (or lived only in the active branch) React would unmount it
   * the instant the completion it reports on succeeded.
   */
  const closeoutPayDialog = (
    <Modal
      open={closeoutPay.state.phase !== "off"}
      title="Driver pay for this Trip"
      onCancel={closeoutPay.dismiss}
      footer={null}
      destroyOnHidden
    >
      <TripCloseoutPayNotice
        state={closeoutPay.state}
        tripNumber={trip.tripNumber}
        pending={closeoutPay.state.phase === "calculating" || closeoutPay.state.phase === "recording"}
        onConfirm={closeoutPay.confirm}
        onDismiss={closeoutPay.dismiss}
      />
    </Modal>
  );

  if (!["Planning", "Ready", "Released", "InProgress", "AllDelivered"].includes(trip.status)) {
    return (
      <>
        <Card className="mb-4 gap-1 border-l-2 border-l-border-strong py-3 shadow-none">
          <p className="text-xs font-bold">{trip.status === "Completed" ? "Office closeout complete" : "Trip cancelled"}</p>
          <p className="text-xs text-muted-foreground">This Trip is read-only; its command history remains available below.</p>
        </Card>
        {/* Placeholder holding the LifecycleDialog's slot so the pay dialog
            below keeps the same child index in both branches. */}
        {null}
        {closeoutPayDialog}
      </>
    );
  }

  return (
    <>
      <Card className="mb-4 gap-3 border-l-2 border-l-primary shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-3xs font-semibold uppercase tracking-[0.14em] text-primary">Quick actions</p>
            <p className="mt-1 text-sm font-bold text-foreground">
              {trip.status === "Planning" ? "Clear the plan for release"
                : trip.status === "Ready" ? "Release the complete run"
                  : trip.status === "AllDelivered" ? "Review and close the run"
                    : "Advance the live Trip"}
            </p>
          </div>
          <Badge variant="outline">v{trip.version}</Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          {trip.status === "Planning" && canDispatch && (
            trip.readiness.ready
              ? <Button disabled={pending} onClick={() => ready.mutate({ requestId: requestId(), expectedVersion: trip.version })}>Mark ready</Button>
              : capacityOnly && canOverrideCapacity
                ? <Button disabled={pending} onClick={() => openDialog("capacity")}>Override capacity & mark ready</Button>
                : <Button disabled>Resolve {trip.readiness.blockers.length} blocker{trip.readiness.blockers.length === 1 ? "" : "s"}</Button>
          )}
          {trip.status === "Ready" && canDispatch && (
            <>
              <Button disabled={pending} onClick={() => release.mutate({ requestId: requestId(), expectedVersion: trip.version })}>Release to driver</Button>
              <Button variant="outline" disabled={pending} onClick={() => openDialog("reopen")}>Reopen planning</Button>
            </>
          )}
          {trip.status === "Released" && canDispatch && (
            <Button variant="outline" disabled={pending} onClick={() => openDialog("amend")}>Amend stop order</Button>
          )}
          {["Released", "InProgress"].includes(trip.status) && canExecute && !trip.driverAcknowledgedAt && (
            <Button variant="outline" disabled={pending} onClick={() => execute.mutate({ requestId: requestId(), expectedVersion: trip.version, command: "acknowledge" })}>Acknowledge plan</Button>
          )}
          {trip.status === "Released" && canExecute && (
            <Button disabled={pending} onClick={() => execute.mutate({ requestId: requestId(), expectedVersion: trip.version, command: "start" })}>Start Trip</Button>
          )}
          {trip.status === "AllDelivered" && canComplete && (
            <Button disabled={pending || trip.closeout.hardBlockers.length > 0} onClick={() => openDialog("complete")}>Complete closeout</Button>
          )}
          {canCancel && (
            <Button variant="destructive" disabled={pending} onClick={() => openDialog("cancel")}>Cancel Trip</Button>
          )}
        </div>
        {/* HS-7: the refused sentence stays on screen next to the action that
            was refused, instead of only riding a 4s corner toast. */}
        {mode === null ? <TripRefusalNotice refusal={refusal} /> : null}
        {canDispatch && (trip.status === "InProgress" || trip.status === "AllDelivered") ? (
          <p role="status" className="rounded-md bg-warning-bg px-3 py-2 text-xs leading-5 text-warning">
            Cancellation is locked after a Trip starts so active freight cannot lose its execution path. Complete the run or use a reviewed recovery workflow.
          </p>
        ) : null}
        {trip.status === "AllDelivered" && (
          <div className="grid gap-2 text-xs md:grid-cols-3">
            <p className="bg-muted/40 px-3 py-2"><strong>{trip.closeout.hardBlockers.length}</strong> hard blockers</p>
            <p className="bg-muted/40 px-3 py-2"><strong>{trip.closeout.warnings.length}</strong> review warnings</p>
            <p className="bg-muted/40 px-3 py-2"><strong>{trip.closeout.cod.reportedCount}/{trip.closeout.cod.requiredCount}</strong> COD reports</p>
          </div>
        )}
      </Card>
      <LifecycleDialog
        mode={mode}
        trip={trip}
        order={order}
        reason={reason}
        actualMiles={actualMiles}
        pending={pending}
        refusal={refusal}
        closeoutPay={closeoutPay}
        onOrderChange={setOrder}
        onReasonChange={setReason}
        onMilesChange={setActualMiles}
        onCancel={closeDialog}
        onSubmit={submitDialog}
      />
      {closeoutPayDialog}
    </>
  );
}

export function TripExecutionQuickActions({ trip, role }: { trip: TripDetail; role?: string }) {
  const execute = useExecuteTrip(trip.id);
  const confirm = useConfirm();
  if (!["owner", "admin", "dispatcher", "driver"].includes(role ?? "") ||
      !["Released", "InProgress"].includes(trip.status)) return null;
  const run = (command: "arrive_stop" | "depart_stop" | "pickup_movement" | "deliver_movement", id: string) => {
    const envelope = { requestId: requestId(), expectedVersion: trip.version };
    if (command === "arrive_stop" || command === "depart_stop") {
      execute.mutate({ ...envelope, command, stopId: id });
    } else {
      execute.mutate({ ...envelope, command, movementId: id });
    }
  };
  // HS-8: `depart_stop` stays permissive on the server (a dwell-skip is legal),
  // so the client owns the judgement call. ADVISORY only — confirming proceeds
  // and nothing server-side depends on this prompt (C-2).
  const departStop = async (stop: TripStopSummary) => {
    const prompt = departConfirmation(unrecordedStopWork(stop.id, trip.movements), stop.name);
    if (prompt) {
      const proceed = await confirm({
        title: prompt.title,
        body: prompt.body,
        confirmLabel: prompt.confirmLabel,
        cancelLabel: "Stay at this stop",
        destructive: false,
      });
      if (!proceed) return;
    }
    run("depart_stop", stop.id);
  };
  return (
    <section className="mt-5 space-y-3" aria-labelledby="trip-execution-actions-heading">
      <div>
        <p className="text-3xs font-semibold uppercase tracking-[0.14em] text-primary">Live execution</p>
        <h3 id="trip-execution-actions-heading" className="mt-1 text-sm font-bold">Stop and freight actions</h3>
      </div>
      {/* HS-7: every execute refusal (custody gate, stop/movement state,
          version conflict) renders the server's own sentence HERE, next to the
          button that was refused — the toast alone made a blocked "Confirm
          pickup" look like a dead button. */}
      <TripRefusalNotice refusal={tripRefusal(execute.error)} />
      <div className="space-y-2">
        {trip.stops.map((stop) => {
          const canArrive = ["Planned", "EnRoute"].includes(stop.status);
          const canDepart = trip.status === "InProgress" && ["Arrived", "Working"].includes(stop.status);
          if (!canArrive && !canDepart) return null;
          return (
            <div key={stop.id} className="flex items-center justify-between gap-3 border-l-2 border-l-border-strong bg-muted/25 px-3 py-2">
              <span className="min-w-0 truncate text-xs font-semibold">{stop.sequence}. {stop.name}</span>
              <Button
                size="xs"
                disabled={execute.isPending}
                onClick={() => {
                  if (canArrive) run("arrive_stop", stop.id);
                  else void departStop(stop);
                }}
              >
                {canArrive ? "Arrive" : "Depart"}
              </Button>
            </div>
          );
        })}
        {trip.movements.map((movement) => {
          const command = movement.status === "Planned"
            ? "pickup_movement"
            : movement.status === "PickedUp"
              ? "deliver_movement"
              : null;
          if (!command || trip.status !== "InProgress") return null;
          return (
            <div key={movement.id} className="flex items-center justify-between gap-3 border-l-2 border-l-primary bg-primary/5 px-3 py-2">
              <span className="min-w-0 truncate text-xs font-semibold">{movement.vehicleLabel}</span>
              <Button size="xs" variant="outline" disabled={execute.isPending} onClick={() => run(command, movement.id)}>
                {command === "pickup_movement" ? "Confirm pickup" : "Confirm delivery"}
              </Button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
