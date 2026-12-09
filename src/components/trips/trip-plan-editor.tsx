"use client";

import * as React from "react";
import { Modal, Segmented } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Calendar, PencilSimple, Route, WarningCircle } from "@/components/kit/icons";
import { Input } from "@/components/kit/input";
import { toDayStringInTimeZone } from "@/lib/date-utils";
import { useUpdateTripPlan } from "@/lib/hooks/use-trip-mutations";
import type { TripPlanUpdateInput } from "@/lib/trips/contract";
import {
  planTripTiming,
  tripTimingDraftFromPlan,
  type TripTimingMode,
} from "@/lib/trips/create-plan";
import type { TripLocationSelection } from "@/lib/trips/location-search-contract";
import type { TripDetail } from "@/lib/trips/types";
import { formatTripWindow, isTripDateDayWindow } from "./trip-date-labels";
import { tripDialogModalStyles } from "./trip-drawer-styles";
import { TripPlaceSearchField } from "./trip-place-search-field";

type AnchorAction = "keep" | "clear" | "replace";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-plan-${Date.now()}-${Math.random()}`;
}

function todayDay(): string {
  return toDayStringInTimeZone(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone);
}

function exactDefault(day: string, time: "08:00" | "17:00"): string {
  return day ? `${day}T${time}` : "";
}

function anchorMutation(
  action: AnchorAction,
  selection: TripLocationSelection | null
): TripPlanUpdateInput["startAnchor"] {
  if (action === "replace") {
    if (!selection) throw new Error("A replacement anchor selection is required.");
    return { action: "replace", receipt: selection.receipt };
  }
  return { action };
}

function planLabel(trip: TripDetail): string {
  if (!trip.plannedStartAt && !trip.plannedEndAt) return "Schedule not set";
  if (isTripDateDayWindow(trip.plannedStartAt, trip.plannedEndAt)) {
    return formatTripWindow(trip.plannedStartAt, trip.plannedEndAt);
  }
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const start = trip.plannedStartAt ? formatter.format(new Date(trip.plannedStartAt)) : "Open start";
  const end = trip.plannedEndAt ? formatter.format(new Date(trip.plannedEndAt)) : "Open end";
  return `${start} – ${end}`;
}

function AnchorEditor({
  id,
  label,
  current,
  action,
  selection,
  onAction,
  onSelection,
  showError,
}: {
  id: string;
  label: string;
  current: TripDetail["startAnchor"];
  action: AnchorAction;
  selection: TripLocationSelection | null;
  onAction: (action: AnchorAction) => void;
  onSelection: (selection: TripLocationSelection | null) => void;
  showError: boolean;
}) {
  const options: Array<{ value: AnchorAction; label: string }> = current
    ? [
        { value: "keep", label: "Keep" },
        { value: "replace", label: "Replace" },
        { value: "clear", label: "Remove" },
      ]
    : [
        { value: "keep", label: "Leave open" },
        { value: "replace", label: "Set place" },
      ];
  return (
    <div className="rounded-xl border bg-muted/20 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-black text-foreground">{label}</p>
          <p className="mt-1 truncate text-xs text-muted-foreground">
            {current?.name ?? current?.address ?? "No anchor set"}
          </p>
        </div>
        <Badge variant={current ? "outline" : "neutral"}>{current ? "Saved" : "Open"}</Badge>
      </div>
      <Segmented<AnchorAction>
        className="mt-3"
        block
        size="small"
        aria-label={`${label} action`}
        value={action}
        options={options}
        onChange={(next) => {
          onAction(next);
          if (next !== "replace") onSelection(null);
        }}
      />
      {action === "replace" ? (
        <div className="mt-3">
          <TripPlaceSearchField
            id={id}
            label={`New ${label.toLowerCase()}`}
            value={selection}
            onChange={onSelection}
            required
            showRequiredError={showError}
          />
        </div>
      ) : null}
    </div>
  );
}

export function TripPlanEditor({ trip }: { trip: TripDetail }) {
  const update = useUpdateTripPlan(trip.id);
  const formId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [timingMode, setTimingMode] = React.useState<TripTimingMode>("later");
  const [day, setDay] = React.useState("");
  const [startLocal, setStartLocal] = React.useState("");
  const [endLocal, setEndLocal] = React.useState("");
  const [startAction, setStartAction] = React.useState<AnchorAction>("keep");
  const [endAction, setEndAction] = React.useState<AnchorAction>("keep");
  const [startSelection, setStartSelection] = React.useState<TripLocationSelection | null>(null);
  const [endSelection, setEndSelection] = React.useState<TripLocationSelection | null>(null);
  const [submitted, setSubmitted] = React.useState(false);

  const reset = () => {
    const draft = tripTimingDraftFromPlan(trip.plannedStartAt, trip.plannedEndAt, todayDay());
    setName(trip.name ?? "");
    setTimingMode(draft.mode);
    setDay(draft.day);
    setStartLocal(draft.startLocal);
    setEndLocal(draft.endLocal);
    setStartAction("keep");
    setEndAction("keep");
    setStartSelection(null);
    setEndSelection(null);
    setSubmitted(false);
    update.reset();
  };
  const launch = () => {
    reset();
    setOpen(true);
  };
  const timing = planTripTiming({ mode: timingMode, day, startLocal, endLocal });
  const anchorsValid =
    (startAction !== "replace" || startSelection?.storage === "permanent") &&
    (endAction !== "replace" || endSelection?.storage === "permanent");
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
    if (!timing.ok || !anchorsValid || name.trim().length > 120) return;
    update.mutate({
      requestId: requestId(),
      expectedVersion: trip.version,
      name: name.trim() || null,
      plannedStartAt: timing.plannedStartAt,
      plannedEndAt: timing.plannedEndAt,
      startAnchor: anchorMutation(startAction, startSelection),
      endAnchor: anchorMutation(endAction, endSelection),
    }, { onSuccess: () => setOpen(false) });
  };
  const timingError = submitted && !timing.ok ? timing : null;

  return (
    <>
      <Card className="gap-0 overflow-hidden border-primary/20 p-0 shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
              <Calendar className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-black uppercase tracking-[0.14em] text-muted-foreground">Plan details</p>
              <p className="mt-1 truncate text-sm font-bold text-foreground">{trip.name ?? trip.tripNumber} · {planLabel(trip)}</p>
              <p className="mt-1 truncate text-xs text-muted-foreground">
                {trip.startAnchor?.name ?? "Open start"} → {trip.endAnchor?.name ?? "Open end"}
              </p>
            </div>
          </div>
          <Button size="sm" variant="secondary" onClick={launch}>
            <PencilSimple /> Edit plan
          </Button>
        </div>
      </Card>

      <Modal
        open={open}
        onCancel={() => { if (!update.isPending) setOpen(false); }}
        title="Edit Trip plan"
        width={820}
        centered
        destroyOnHidden
        mask={{ closable: !update.isPending }}
        styles={tripDialogModalStyles}
        footer={(
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" size="lg" variant="ghost" disabled={update.isPending} onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" form={formId} size="lg" isLoading={update.isPending}>Save plan details</Button>
          </div>
        )}
      >
        <form id={formId} className="mt-5 space-y-5" onSubmit={submit}>
          <label htmlFor="trip-plan-name" className="block text-xs font-bold text-foreground">
            Trip name <span className="font-normal text-muted-foreground">· optional</span>
            <Input
              id="trip-plan-name"
              className="mt-1"
              uiSize="lg"
              maxLength={120}
              value={name}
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
              <label htmlFor="trip-plan-day" className="mt-4 block text-xs font-bold text-foreground">
                Trip day
                <Input
                  id="trip-plan-day"
                  className="mt-1"
                  uiSize="lg"
                  type="date"
                  value={day}
                  aria-invalid={timingError?.field === "day"}
                  aria-describedby={timingError?.field === "day" ? "trip-plan-day-error" : undefined}
                  onChange={(event) => setDay(event.target.value)}
                />
                {timingError?.field === "day" ? <span id="trip-plan-day-error" role="alert" className="mt-1.5 block text-xs text-error">{timingError.message}</span> : null}
              </label>
            ) : timingMode === "exact" ? (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label htmlFor="trip-plan-start" className="text-xs font-bold text-foreground">
                  Starts
                  <Input id="trip-plan-start" className="mt-1" uiSize="lg" type="datetime-local" value={startLocal} aria-invalid={timingError?.field === "startLocal"} aria-describedby={timingError?.field === "startLocal" ? "trip-plan-start-error" : undefined} onChange={(event) => setStartLocal(event.target.value)} />
                  {timingError?.field === "startLocal" ? <span id="trip-plan-start-error" role="alert" className="mt-1.5 block text-xs text-error">{timingError.message}</span> : null}
                </label>
                <label htmlFor="trip-plan-end" className="text-xs font-bold text-foreground">
                  Ends <span className="font-normal text-muted-foreground">· optional</span>
                  <Input id="trip-plan-end" className="mt-1" uiSize="lg" type="datetime-local" value={endLocal} aria-invalid={timingError?.field === "endLocal"} aria-describedby={timingError?.field === "endLocal" ? "trip-plan-end-error" : undefined} onChange={(event) => setEndLocal(event.target.value)} />
                  {timingError?.field === "endLocal" ? <span id="trip-plan-end-error" role="alert" className="mt-1.5 block text-xs text-error">{timingError.message}</span> : null}
                </label>
              </div>
            ) : (
              <p className="mt-3 rounded-lg bg-info-bg px-3 py-3 text-xs leading-5 text-info">The Trip remains unscheduled and editable in Planning.</p>
            )}
          </div>

          <div>
            <div className="mb-3 flex items-start gap-2">
              <Route className="mt-0.5 size-4 shrink-0 text-primary" />
              <div>
                <p className="text-xs font-black text-foreground">Route anchors</p>
                <p className="mt-0.5 text-xs text-muted-foreground">Keep, remove, or replace each boundary independently.</p>
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <AnchorEditor id="trip-plan-start-anchor" label="Start anchor" current={trip.startAnchor} action={startAction} selection={startSelection} onAction={setStartAction} onSelection={setStartSelection} showError={submitted} />
              <AnchorEditor id="trip-plan-end-anchor" label="End anchor" current={trip.endAnchor} action={endAction} selection={endSelection} onAction={setEndAction} onSelection={setEndSelection} showError={submitted} />
            </div>
          </div>

          {submitted && !anchorsValid ? (
            <p role="alert" className="flex items-start gap-2 rounded-lg bg-warning-bg px-3 py-3 text-xs font-semibold leading-5 text-warning">
              <WarningCircle className="mt-0.5 size-4 shrink-0" />
              Select a verified full street-address result for every replacement.
            </p>
          ) : null}
          {update.error ? <p role="alert" className="rounded-lg bg-error-bg px-3 py-3 text-xs font-semibold text-error">{update.error.message}</p> : null}

        </form>
      </Modal>
    </>
  );
}
