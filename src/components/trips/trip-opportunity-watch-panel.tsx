"use client";

import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/kit/dialog";
import { Bell, Clock, Gear, Sparkle } from "@/components/kit/icons";
import { Input } from "@/components/kit/input";
import { BlockSkeleton } from "@/components/kit/query-state";
import { Switch } from "@/components/kit/switch";
import {
  useDisableTripOpportunityWatch,
  useDismissTripOpportunityAlert,
  useAcceptTripOpportunityAlert,
  useSaveTripOpportunityWatch,
  useTripOpportunityAlerts,
  useTripOpportunityWatch,
  useViewTripOpportunityAlert,
} from "@/lib/hooks/use-trip-opportunity-watch";
import { useTripExperienceRecorder } from "@/lib/hooks/use-trip-experience-recorder";
import {
  formatUSD,
  toDollars,
} from "@/lib/money";
import {
  moneyCentsInput,
  milesInputValue,
  optionalNumberInput,
  TRIP_METERS_PER_MILE,
} from "@/lib/trips/opportunity-watch-form";
import {
  tripOpportunityWatchPutSchema,
  type TripOpportunityAlertMetricSnapshot,
  type TripOpportunityWatchPutInput,
  type TripOpportunityAlertReviewState,
  type TripOpportunityWatchView,
} from "@/lib/trips/opportunity-watch-contract";
import { MapboxServiceDisclosure } from "./mapbox-service-disclosure";

const METERS_PER_MILE = TRIP_METERS_PER_MILE;
const DEFAULT_WATCH: Omit<TripOpportunityWatchPutInput, "expectedVersion"> = {
  cadenceMinutes: 60,
  maxIncrementalDistanceMeters: 402_336,
  minGrossPerIncrementalMileCents: 200,
  minConfirmedGrossCents: null,
  minDeadheadReductionMeters: null,
  maxAlertsPerRun: 3,
  alertTtlMinutes: 1_440,
};

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-alert-${Date.now()}-${Math.random()}`;
}

function miles(meters: number): string {
  return (meters / METERS_PER_MILE).toLocaleString("en-US", {
    maximumFractionDigits: 0,
  });
}

function nextCheck(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "soon";
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function checkedAt(value: string | null): string {
  if (!value) return "Not checked yet";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Last check unavailable";
  return `Last checked ${date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

function optionalMoney(value: number | null): string {
  return value == null ? "Not available" : formatUSD(value);
}

function reduction(value: number | null, unit: "mi" | "slot-mi"): string {
  if (value == null) return "Not available";
  const amount = value / METERS_PER_MILE;
  if (amount === 0) return "No change";
  return `${Math.abs(amount).toLocaleString("en-US", { maximumFractionDigits: 0 })} ${unit} ${amount > 0 ? "less" : "more"}`;
}

function lastResult(watch: TripOpportunityWatchView): string {
  switch (watch.lastRunResultCode) {
    case "alerted": return "A new match cleared your rules";
    case "no_match": return "No matching load at the last check";
    case "trip_unavailable": return "Auto-find paused when planning ended";
    case "source_invalid": return "Available-load facts need attention";
    case "config_invalid": return "Auto-find rules need attention";
    case "provider_unavailable": return "Road comparison will retry";
    case "rate_limited": return "Route budget paused; Haulspan will retry";
    case "stale": return "Trip changed; Haulspan will recheck";
    case "feature_disabled": return "Auto-find is unavailable";
    default: return "Waiting for the first check";
  }
}

function alertReviewMessage(state: TripOpportunityAlertReviewState): string {
  switch (state) {
    case "current": return "Exact Mapbox fit for the current Trip and Billing facts";
    case "watch_changed": return "Auto-find rules changed; this match must be recalculated";
    case "watch_disabled": return "Auto-find is off; turn it on during Planning to recalculate";
    case "trip_changed": return "The Trip plan changed; this match must be recalculated";
    case "trip_not_planning": return "Planning ended; this suggestion can no longer be added";
    case "source_changed": return "The source load changed in Billing; this match must be recalculated";
    case "source_unavailable": return "The source load is no longer available for a safe comparison";
    case "verification_deferred": return "Open this Trip to recheck the fit";
    case "expired": return "This suggestion expired and must be recalculated";
    case "terminal": return "This suggestion is no longer actionable";
  }
}

function alertUnavailableFacts(metrics: TripOpportunityAlertMetricSnapshot): string | null {
  const facts = [
    metrics.incrementalContributionCents == null ? "contribution needs authoritative Trip pay" : null,
    metrics.contributionPerIncrementalMileCents == null ? "contribution per mile needs authoritative Trip pay" : null,
    metrics.deadheadReductionMeters == null ? "deadhead needs complete movement coverage" : null,
    metrics.emptySlotMeterUnitsReduction == null ? "empty-space change needs complete capacity coverage" : null,
  ].filter((value): value is string => value != null);
  return facts.length > 0 ? facts.join("; ") : null;
}

function WatchSettingsDialog({
  open,
  onOpenChange,
  watch,
  onSave,
  pending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  watch: TripOpportunityWatchView | null;
  onSave: (input: TripOpportunityWatchPutInput) => void;
  pending: boolean;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const formId = React.useId();
  const values = watch ?? DEFAULT_WATCH;
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const minDeadheadMiles = optionalNumberInput(form.get("minDeadheadReductionMiles"));
    const parsed = tripOpportunityWatchPutSchema.safeParse({
      expectedVersion: watch?.version ?? null,
      cadenceMinutes: Number(form.get("cadenceMinutes")),
      maxIncrementalDistanceMeters: Math.round(
        Number(form.get("maxIncrementalMiles")) * METERS_PER_MILE
      ),
      minGrossPerIncrementalMileCents: moneyCentsInput(
        form.get("minGrossPerIncrementalMileDollars"),
        false
      ),
      minConfirmedGrossCents: moneyCentsInput(
        form.get("minConfirmedGrossDollars"),
        true
      ),
      minDeadheadReductionMeters: minDeadheadMiles == null
        ? null
        : Math.round(minDeadheadMiles * METERS_PER_MILE),
      maxAlertsPerRun: Number(form.get("maxAlertsPerRun")),
      alertTtlMinutes: Math.round(Number(form.get("alertTtlHours")) * 60),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the Auto-find rules.");
      return;
    }
    setError(null);
    onSave(parsed.data);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Auto-find rules</DialogTitle>
          <DialogDescription>
            Haulspan checks only available loads in your organization. It creates an in-app suggestion; it never books or adds freight by itself.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          <div className="grid gap-4 sm:grid-cols-2">
            <label htmlFor={`${formId}-cadence`} className="grid gap-1.5 text-xs font-bold text-foreground">
              Check every (minutes)
              <Input id={`${formId}-cadence`} name="cadenceMinutes" autoComplete="off" type="number" min={15} max={1440} step={15} defaultValue={values.cadenceMinutes} required />
            </label>
            <label htmlFor={`${formId}-distance`} className="grid gap-1.5 text-xs font-bold text-foreground">
              Maximum added miles
              <Input id={`${formId}-distance`} name="maxIncrementalMiles" autoComplete="off" type="number" min={0.001} max={1000} step={0.001} defaultValue={milesInputValue(values.maxIncrementalDistanceMeters)} required />
            </label>
            <label htmlFor={`${formId}-gross-mile`} className="grid gap-1.5 text-xs font-bold text-foreground">
              Minimum gross per added mile
              <Input id={`${formId}-gross-mile`} name="minGrossPerIncrementalMileDollars" autoComplete="off" type="number" min={0} max={1000} step="0.01" defaultValue={toDollars(values.minGrossPerIncrementalMileCents)} required />
            </label>
            <label htmlFor={`${formId}-gross`} className="grid gap-1.5 text-xs font-bold text-foreground">
              Minimum load gross (optional)
              <Input id={`${formId}-gross`} name="minConfirmedGrossDollars" autoComplete="off" type="number" min={0} step="0.01" defaultValue={values.minConfirmedGrossCents == null ? "" : toDollars(values.minConfirmedGrossCents)} />
            </label>
            <label htmlFor={`${formId}-deadhead`} className="grid gap-1.5 text-xs font-bold text-foreground">
              Minimum deadhead reduction (optional miles)
              <Input id={`${formId}-deadhead`} name="minDeadheadReductionMiles" autoComplete="off" type="number" min={0} max={1000} step={0.001} defaultValue={values.minDeadheadReductionMeters == null ? "" : milesInputValue(values.minDeadheadReductionMeters)} />
            </label>
            <label htmlFor={`${formId}-count`} className="grid gap-1.5 text-xs font-bold text-foreground">
              Suggestions per check
              <Input id={`${formId}-count`} name="maxAlertsPerRun" autoComplete="off" type="number" min={1} max={5} step={1} defaultValue={values.maxAlertsPerRun} required />
            </label>
            <label htmlFor={`${formId}-ttl`} className="grid gap-1.5 text-xs font-bold text-foreground sm:col-span-2">
              Keep suggestions for (hours)
              <Input id={`${formId}-ttl`} name="alertTtlHours" autoComplete="off" type="number" min={1} max={168} step={1} defaultValue={Math.round(values.alertTtlMinutes / 60)} required />
            </label>
          </div>
          {error ? <p role="alert" className="rounded-lg bg-error-bg px-3 py-2 text-xs font-semibold text-error">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" isLoading={pending}>{watch?.enabled ? "Save rules" : "Save and turn on"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TripOpportunityWatchPanel({
  tripId,
  canManage,
  canConfigure,
}: {
  tripId: string;
  canManage: boolean;
  canConfigure: boolean;
}) {
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [alertLimit, setAlertLimit] = React.useState(12);
  const watchQuery = useTripOpportunityWatch(tripId, canManage);
  const alertsQuery = useTripOpportunityAlerts(tripId, canManage, alertLimit);
  const save = useSaveTripOpportunityWatch(tripId);
  const disable = useDisableTripOpportunityWatch(tripId);
  const dismiss = useDismissTripOpportunityAlert(tripId);
  const accept = useAcceptTripOpportunityAlert(tripId);
  const view = useViewTripOpportunityAlert(tripId);
  const recordExperience = useTripExperienceRecorder();
  const watch = watchQuery.data?.watch ?? null;
  const active = watch?.enabled === true;
  const recordedAlertsRef = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    const alerts = alertsQuery.data?.alerts ?? [];
    const unseen = alerts.filter((alert) =>
      !recordedAlertsRef.current.has(`${alert.id}:${alert.version}`)
    );
    if (unseen.length === 0) return;
    unseen.forEach((alert) => recordedAlertsRef.current.add(`${alert.id}:${alert.version}`));
    recordExperience({
      eventName: "opportunity_match_reviewed",
      resultCode: "shown",
      tripId,
      candidateCount: Math.min(12, unseen.length),
    });
  }, [alertsQuery.data?.alerts, recordExperience, tripId]);

  if (!canManage) return null;
  if (watchQuery.isLoading && !watchQuery.data) return <div className="border-b p-4"><BlockSkeleton className="h-16" /></div>;

  const toggle = (enabled: boolean) => {
    if (enabled) {
      if (!canConfigure) return;
      save.mutate({
        expectedVersion: watch?.version ?? null,
        cadenceMinutes: watch?.cadenceMinutes ?? DEFAULT_WATCH.cadenceMinutes,
        maxIncrementalDistanceMeters: watch?.maxIncrementalDistanceMeters ?? DEFAULT_WATCH.maxIncrementalDistanceMeters,
        minGrossPerIncrementalMileCents: watch?.minGrossPerIncrementalMileCents ?? DEFAULT_WATCH.minGrossPerIncrementalMileCents,
        minConfirmedGrossCents: watch?.minConfirmedGrossCents ?? null,
        minDeadheadReductionMeters: watch?.minDeadheadReductionMeters ?? null,
        maxAlertsPerRun: watch?.maxAlertsPerRun ?? DEFAULT_WATCH.maxAlertsPerRun,
        alertTtlMinutes: watch?.alertTtlMinutes ?? DEFAULT_WATCH.alertTtlMinutes,
      });
    } else if (watch) {
      disable.mutate({ expectedVersion: watch.version });
    }
  };
  const healthNeedsAttention = active && Boolean(
    watch && (watch.consecutiveFailures > 0 || [
      "trip_unavailable",
      "source_invalid",
      "config_invalid",
      "provider_unavailable",
      "rate_limited",
      "feature_disabled",
    ].includes(watch.lastRunResultCode ?? ""))
  );
  const watchSummary = watch
    ? `${lastResult(watch)}.${active ? ` Due after ${nextCheck(watch.nextRunAt)}.` : ""}`
    : "Haulspan can recheck available loads in the background and surface only rule-clearing matches.";

  return (
    <section className="border-b bg-primary/[0.025]" aria-labelledby="trip-auto-find-heading">
      <div className="flex min-h-20 flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><Bell /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p id="trip-auto-find-heading" className="text-sm font-black text-foreground">Auto-find fitting loads</p>
              <Badge variant={active ? "success" : "outline"}>{active ? "On" : "Off"}</Badge>
              {healthNeedsAttention ? <Badge variant="warning">Needs attention</Badge> : null}
            </div>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              {watchSummary}
            </p>
            <p className="text-xs leading-5 text-muted-foreground">
              {watch ? `${checkedAt(watch.lastRunAt)}${watch.consecutiveFailures > 0 ? ` · ${watch.consecutiveFailures} consecutive failed check${watch.consecutiveFailures === 1 ? "" : "s"}` : ""}. ` : ""}
              Nothing is booked or added without your approval.
            </p>
          </div>
        </div>
        <div className="flex min-h-11 items-center gap-3">
          <Button size="sm" variant="ghost" disabled={!canConfigure || Boolean(watchQuery.error && !watchQuery.data)} onClick={() => setSettingsOpen(true)}><Gear /> Rules</Button>
          <Switch
            checked={active}
            disabled={save.isPending || disable.isPending || Boolean(watchQuery.error && !watchQuery.data) || (!active && !canConfigure)}
            aria-label={active ? "Turn off Auto-find" : canConfigure ? "Turn on Auto-find" : "Auto-find can only be turned on while the Trip is Planning"}
            onCheckedChange={toggle}
          />
        </div>
      </div>
      {!canConfigure ? (
        <p className="border-t bg-muted/30 px-5 py-2 text-xs text-muted-foreground">
          Planning has ended. Existing suggestions remain reviewable, and an active watch can still be turned off.
        </p>
      ) : null}
      {watchQuery.error ? (
        <div role="alert" className="flex items-center justify-between gap-3 border-t bg-error-bg px-5 py-3 text-xs font-semibold text-error">
          <span>{watchQuery.error.message}</span>
          <Button size="sm" variant="secondary" onClick={() => void watchQuery.refetch()}>Retry</Button>
        </div>
      ) : null}
      {alertsQuery.isLoading && !alertsQuery.data ? (
        <div className="border-t p-4"><BlockSkeleton className="h-24" /></div>
      ) : null}
      {alertsQuery.error ? (
        <div role="alert" className="flex items-center justify-between gap-3 border-t bg-error-bg px-5 py-3 text-xs font-semibold text-error">
          <span>{alertsQuery.data ? "Couldn’t refresh suggestions. Last reviewed suggestions remain visible." : alertsQuery.error.message}</span>
          <Button size="sm" variant="secondary" isLoading={alertsQuery.isFetching} disabled={alertsQuery.isFetching} onClick={() => void alertsQuery.refetch()}>Retry suggestions</Button>
        </div>
      ) : null}
      {(alertsQuery.data?.alerts.length ?? 0) > 0 ? (
        <div className="border-t bg-card">
          <div className="flex min-h-12 items-center justify-between gap-3 px-5">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-primary">New Auto-find suggestions</p>
            <Badge variant="info">{alertsQuery.data?.alerts.length}{alertsQuery.data?.truncated ? "+" : ""}</Badge>
          </div>
          <ul className="divide-y">
            {alertsQuery.data?.alerts.map((alert) => (
              <li key={alert.id} className="grid gap-3 px-5 py-4 xl:grid-cols-[minmax(220px,0.8fr)_minmax(440px,1.4fr)_auto] xl:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Sparkle className="size-4 text-primary" />
                    <p className="truncate font-mono text-xs font-black text-foreground">{alert.load.loadNumber ?? "Unnumbered load"}</p>
                    <Badge variant={alert.status === "New" ? "info" : "outline"}>{alert.status === "New" ? "New" : "Reviewed"}</Badge>
                    {alert.reviewState !== "current" ? <Badge variant="warning">Recheck needed</Badge> : null}
                  </div>
                  <p className="mt-1 truncate text-sm font-bold text-foreground">{alert.load.origin} → {alert.load.destination}</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">{alert.load.customerName}</p>
                </div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs sm:grid-cols-4">
                  <div><dt className="text-muted-foreground">Adds</dt><dd className="mt-1 font-mono font-black text-foreground">{miles(alert.metrics.incrementalDistanceMeters)} mi</dd></div>
                  <div><dt className="text-muted-foreground">Gross</dt><dd className="mt-1 font-mono font-black text-foreground">{formatUSD(alert.metrics.confirmedGrossCents)}</dd></div>
                  <div><dt className="text-muted-foreground">Gross / added mi</dt><dd className="mt-1 font-mono font-black text-foreground">{formatUSD(alert.metrics.grossPerIncrementalMileCents)}</dd></div>
                  <div><dt className="text-muted-foreground">Contribution</dt><dd className="mt-1 font-mono font-black text-foreground">{optionalMoney(alert.metrics.incrementalContributionCents)}</dd></div>
                  <div><dt className="text-muted-foreground">Contribution / mi</dt><dd className="mt-1 font-mono font-black text-foreground">{optionalMoney(alert.metrics.contributionPerIncrementalMileCents)}</dd></div>
                  <div><dt className="text-muted-foreground">Deadhead change</dt><dd className="mt-1 font-mono font-black text-foreground">{reduction(alert.metrics.deadheadReductionMeters, "mi")}</dd></div>
                  <div className="col-span-2"><dt className="text-muted-foreground">Empty-space change</dt><dd className="mt-1 font-mono font-black text-foreground">{reduction(alert.metrics.emptySlotMeterUnitsReduction, "slot-mi")}</dd></div>
                </dl>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button size="sm" variant="secondary" href={alert.load.billingHref}>Open Billing</Button>
                  {alert.status === "New" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={view.isPending || accept.isPending || dismiss.isPending}
                      isLoading={view.isPending && view.variables?.alertId === alert.id}
                      onClick={() => view.mutate({
                        alertId: alert.id,
                        input: { expectedVersion: alert.version },
                      })}
                    >Mark reviewed</Button>
                  ) : null}
                  <Button
                    size="sm"
                    disabled={!canConfigure || alert.reviewState !== "current" || accept.isPending || dismiss.isPending || view.isPending}
                    title={alert.reviewState === "current" ? undefined : alertReviewMessage(alert.reviewState)}
                    isLoading={accept.isPending && accept.variables?.alertId === alert.id}
                    onClick={() => accept.mutate({
                      alertId: alert.id,
                      input: { requestId: requestId(), expectedVersion: alert.version },
                    }, {
                      onSuccess: () => recordExperience({
                        eventName: "opportunity_match_reviewed",
                        resultCode: "accepted",
                        tripId,
                        candidateCount: 1,
                      }),
                    })}
                  >Add to Trip</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={dismiss.isPending || accept.isPending || view.isPending}
                    onClick={() => dismiss.mutate({
                      alertId: alert.id,
                      input: { expectedVersion: alert.version },
                    }, {
                      onSuccess: () => recordExperience({
                        eventName: "opportunity_match_reviewed",
                        resultCode: "dismissed",
                        tripId,
                        candidateCount: 1,
                      }),
                    })}
                  >Dismiss</Button>
                </div>
                <p className="flex items-center gap-1 text-xs text-muted-foreground xl:col-start-2 xl:col-span-2">
                  <Clock className="size-3.5" /> {alertReviewMessage(alert.reviewState)} for Trip {alert.trip.tripNumber}; expires {new Date(alert.expiresAt).toLocaleString()}.
                </p>
                {alertUnavailableFacts(alert.metrics) ? (
                  <p className="text-xs text-muted-foreground xl:col-start-2 xl:col-span-2">Unavailable facts: {alertUnavailableFacts(alert.metrics)}.</p>
                ) : null}
              </li>
            ))}
          </ul>
          {alertsQuery.data?.truncated ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-xs text-muted-foreground">
              <span>{alertLimit < 50 ? `Showing the latest ${alertLimit} active suggestions.` : "Showing the latest 50 active suggestions; older suggestions remain hidden."}</span>
              {alertLimit < 50 ? <Button size="sm" variant="ghost" onClick={() => setAlertLimit(50)}>Show up to 50</Button> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {active || (alertsQuery.data?.alerts.length ?? 0) > 0 ? (
        <MapboxServiceDisclosure service="Directions" className="border-t px-5 py-3" />
      ) : null}
      {canConfigure ? (
        <WatchSettingsDialog
          key={watch?.version ?? "new"}
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          watch={watch}
          pending={save.isPending}
          onSave={(input) => save.mutate(input, { onSuccess: () => setSettingsOpen(false) })}
        />
      ) : null}
    </section>
  );
}
