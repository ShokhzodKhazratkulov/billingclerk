"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { Drawer } from "antd";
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
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/kit/tabs";
import { X } from "@/components/kit/icons";
import { useTrip } from "@/lib/hooks/use-trip";
import { useMe } from "@/lib/hooks/use-me";
import { useRemoveTripLoad } from "@/lib/hooks/use-trip-mutations";
import { formatUSD } from "@/lib/money";
import { canPlanTrips } from "@/lib/trips/permissions";
import type { TripDetail, TripLoadSummary } from "@/lib/trips/types";
import { tripDrawerHeading } from "./trip-client-refusals";
import { formatTripWindow, isTripDateDayWindow } from "./trip-date-labels";
import { TripFinancialTab } from "./trip-financial-tab";
import { TripStatusBadge } from "./trip-status";
import { TripExecutionQuickActions, TripLifecycleActions } from "./trip-lifecycle-actions";
import { TripReportWorkspace } from "./trip-report-workspace";
import { tripWorkspaceDrawerBodyStyle } from "./trip-drawer-styles";
import { TripRoutePanel } from "./trip-route-panel";

const emptySubscribe = () => () => {};

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-${Date.now()}-${Math.random()}`;
}

const TripBuilderCanvas = dynamic(
  () => import("./trip-builder-canvas").then((module) => module.TripBuilderCanvas),
  { ssr: false, loading: () => <BlockSkeleton className="h-[620px]" /> }
);

function instant(value: string | null): string {
  if (!value) return "Not recorded";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="border-b border-border/70 py-3 last:border-0">
      <dt className="text-3xs font-semibold uppercase tracking-[0.13em] text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-1 text-sm font-semibold text-foreground">{value}</dd>
    </div>
  );
}

function SummaryTab({ trip }: { trip: TripDetail }) {
  const dateDayPlan = isTripDateDayWindow(trip.plannedStartAt, trip.plannedEndAt);
  return (
    <div className="space-y-6 py-2">
      <section>
        <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-foreground">Assignment</h3>
        <dl className="mt-2 grid grid-cols-2 gap-x-5">
          <Fact label="Driver" value={trip.driver?.label ?? "Unassigned"} />
          <Fact label="Truck" value={trip.truck?.label ?? "Unassigned"} />
          <Fact label="Trailer" value={trip.trailer?.label ?? "Unassigned"} />
          <Fact label="Version" value={`v${trip.version}`} />
        </dl>
      </section>
      <section>
        <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-foreground">Plan</h3>
        <dl className="mt-2 grid grid-cols-2 gap-x-5">
          {dateDayPlan ? (
            <div className="col-span-2">
              <Fact label="Trip day" value={formatTripWindow(trip.plannedStartAt, trip.plannedEndAt)} />
            </div>
          ) : (
            <>
              <Fact label="Starts" value={instant(trip.plannedStartAt)} />
              <Fact label="Ends" value={instant(trip.plannedEndAt)} />
            </>
          )}
          <Fact label="Start anchor" value={trip.startAnchor?.name ?? trip.startAnchor?.address ?? "None"} />
          <Fact label="End anchor" value={trip.endAnchor?.name ?? trip.endAnchor?.address ?? "None"} />
          <Fact label="Loads" value={trip.loadCount} />
          <Fact label="Stops" value={trip.stopCount} />
        </dl>
      </section>
    </div>
  );
}

function StopsTab({ trip, role }: { trip: TripDetail; role?: string }) {
  return (
    <div className="py-2">
    <ol className="space-y-0" aria-label="Trip stop manifest">
      {trip.stops.map((stop, index) => {
        const pickups = trip.movements.filter((movement) => movement.pickupStopId === stop.id);
        const deliveries = trip.movements.filter((movement) => movement.deliveryStopId === stop.id);
        return (
          <li key={stop.id} className="relative flex gap-4 pb-6 last:pb-0">
            {index < trip.stops.length - 1 && (
              <span className="absolute bottom-0 left-[15px] top-8 w-px bg-border-strong" aria-hidden="true" />
            )}
            <span className="relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full border-2 border-primary bg-background font-mono text-xs font-bold text-primary">
              {stop.sequence}
            </span>
            <div className="min-w-0 flex-1 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-foreground">{stop.name}</p>
                <Badge variant="outline">{stop.status}</Badge>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {[stop.city, stop.state].filter(Boolean).join(", ") || stop.purpose || "Location"}
              </p>
              {(pickups.length > 0 || deliveries.length > 0) && (
                <div className="mt-3 space-y-1 rounded-md bg-muted/45 px-3 py-2 text-xs">
                  {pickups.map((movement) => (
                    <p key={`pickup-${movement.id}`}><strong>Pick up</strong> · {movement.vehicleLabel}</p>
                  ))}
                  {deliveries.map((movement) => (
                    <p key={`delivery-${movement.id}`}><strong>Deliver</strong> · {movement.vehicleLabel}</p>
                  ))}
                </div>
              )}
            </div>
          </li>
        );
      })}
      {trip.stops.length === 0 && (
        <li className="py-10 text-center text-sm text-muted-foreground">No stops planned.</li>
      )}
    </ol>
    <TripExecutionQuickActions trip={trip} role={role} />
    </div>
  );
}

function CloseoutTab({ trip }: { trip: TripDetail }) {
  const issues = [...trip.closeout.hardBlockers, ...trip.closeout.warnings];
  return (
    <div className="space-y-4 py-2">
      <div className="grid grid-cols-3 gap-2">
        <Fact label="Hard blockers" value={trip.closeout.hardBlockers.length} />
        <Fact label="Warnings" value={trip.closeout.warnings.length} />
        <Fact label="Actual miles" value={trip.closeout.actualMiles == null ? "Not recorded" : `${trip.closeout.actualMiles.toLocaleString()} mi`} />
      </div>
      <div className="border-l-4 border-primary bg-muted/35 px-4 py-3 text-xs">
        <p className="font-bold">COD reports: {trip.closeout.cod.reportedCount} of {trip.closeout.cod.requiredCount}</p>
        <p className="mt-1 text-muted-foreground">Closeout never invents a missing collection amount.</p>
      </div>
      {issues.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">All closeout checks pass.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {issues.map((issue, index) => (
            <li key={`${issue.code}-${issue.subjectId ?? issue.loadId ?? index}`} className="px-3 py-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-bold capitalize">{issue.code.replaceAll("_", " ")}</p>
                <Badge variant={trip.closeout.hardBlockers.includes(issue) ? "error" : "warning"}>
                  {trip.closeout.hardBlockers.includes(issue) ? "Blocks closeout" : "Review"}
                </Badge>
              </div>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{issue.message}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LoadsTab({ trip, role }: { trip: TripDetail; role?: string }) {
  // Mirror of the server rule, not a substitute for it: removeLoadFromTrip runs
  // readPlanningTrip (Planning only) behind requireRole(["admin","dispatcher"]),
  // and the org owner is granted by requireRole — canPlanTrips matches that set.
  const canRemove = trip.status === "Planning" && canPlanTrips(role);
  const remove = useRemoveTripLoad(trip.id);
  const [pending, setPending] = React.useState<TripLoadSummary | null>(null);
  const pendingLabel = pending?.loadNumber ?? "This load";
  return (
    <>
      <ul className="divide-y">
        {trip.loads.map((load) => (
          <li key={load.id} className="flex items-center justify-between gap-4 py-4">
            <div className="min-w-0">
              <p className="truncate font-mono text-sm font-bold text-foreground">
                {load.loadNumber ?? "Unnumbered load"}
              </p>
              <p className="mt-1 truncate text-xs text-muted-foreground">
                {load.customerName} · {load.status}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              <Button size="sm" variant="outline" href={load.billingHref}>Open in Billing</Button>
              {canRemove && (
                <Button
                  size="sm"
                  variant="outline"
                  className="text-error"
                  disabled={remove.isPending}
                  onClick={() => setPending(load)}
                  aria-label={`Remove ${load.loadNumber ?? "unnumbered load"} from this Trip`}
                >
                  Remove from Trip
                </Button>
              )}
            </div>
          </li>
        ))}
        {trip.loads.length === 0 && (
          <li className="py-10 text-center text-sm text-muted-foreground">No loads on this Trip.</li>
        )}
      </ul>
      <AlertDialog
        open={pending != null}
        onOpenChange={(next) => { if (!next && !remove.isPending) setPending(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {pendingLabel} from this Trip?</AlertDialogTitle>
            <AlertDialogDescription>
              Stops for this load will be cancelled; the load returns to Unplanned. Its address stays
              on the Trip, and no Billing record is deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>Keep on Trip</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={!pending || remove.isPending}
              onClick={() => {
                if (!pending) return;
                remove.mutate(
                  {
                    requestId: requestId(),
                    expectedVersion: trip.version,
                    loadId: pending.id,
                  },
                  { onSettled: () => setPending(null) }
                );
              }}
            >
              Remove load
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function DocumentsTab({ trip }: { trip: TripDetail }) {
  if (trip.documents.length === 0) {
    return <p className="py-10 text-center text-sm text-muted-foreground">No documents attached to these loads.</p>;
  }
  return (
    <ul className="divide-y">
      {trip.documents.map((document) => (
        <li key={document.id} className="py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-foreground">
                {document.filename ?? `${document.kind} document`}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Load {document.loadNumber ?? "unnumbered"} · {document.source} · {instant(document.createdAt)}
              </p>
            </div>
            <Badge variant="outline">{document.kind}</Badge>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" href={document.billingHref}>Open load</Button>
            {document.emailHref && (
              <Button size="sm" variant="outline" href={document.emailHref}>Open source email</Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function ActivityTab({ trip }: { trip: TripDetail }) {
  if (trip.activity.length === 0) {
    return <p className="py-10 text-center text-sm text-muted-foreground">No Trip activity recorded.</p>;
  }
  return (
    <ol className="divide-y">
      {trip.activity.map((item) => (
        <li key={item.id} className="py-4">
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm font-semibold capitalize text-foreground">{item.command.replaceAll("_", " ")}</p>
            <Badge variant="outline">{item.channel}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {instant(item.createdAt)}{item.versionAfter == null ? "" : ` · version ${item.versionAfter}`}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function TripDetailDrawer({ tripId, onClose }: { tripId: string | null; onClose: () => void }) {
  const mounted = React.useSyncExternalStore(emptySubscribe, () => true, () => false);
  const titleId = "trip-detail-title";
  const tripQuery = useTrip(tripId);
  const meQuery = useMe();
  const trip = tripQuery.data;
  return (
    <Drawer
      open={mounted && Boolean(tripId)}
      onClose={onClose}
      placement="right"
      size="min(1040px, 100vw)"
      closable={false}
      title={null}
      aria-label={trip ? undefined : "Trip details"}
      aria-labelledby={trip ? titleId : undefined}
      destroyOnHidden
      styles={{ body: tripWorkspaceDrawerBodyStyle }}
    >
      <header className="sticky top-0 z-10 border-b bg-background/95 px-5 py-4 backdrop-blur">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-3xs font-semibold uppercase tracking-[0.16em] text-primary">Trip details</p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {/* HS-9: a deep link to a Trip that doesn't exist resolves the
                  query to a 404 — the header must say so instead of claiming
                  the Trip is still loading forever. */}
              <h2 id={titleId} className="truncate font-mono text-xl font-bold text-foreground">
                {tripDrawerHeading({ tripNumber: trip?.tripNumber, error: tripQuery.error })}
              </h2>
              {trip && <TripStatusBadge status={trip.status} />}
            </div>
          </div>
          <Button size="icon-sm" variant="ghost" onClick={onClose} aria-label="Close Trip details">
            <X />
          </Button>
        </div>
      </header>
      <div className="px-5 py-4">
        {tripQuery.isLoading ? (
          <BlockSkeleton className="h-96" />
        ) : tripQuery.error ? (
          <QueryError message={tripQuery.error.message} onRetry={() => void tripQuery.refetch()} />
        ) : trip ? (
          <>
          <TripLifecycleActions trip={trip} role={meQuery.data?.role} />
          <Tabs defaultValue="route">
            <TabsList>
              <TabsTrigger value="route">Route</TabsTrigger>
              {trip.status === "Planning" ? <TabsTrigger value="plan">Plan</TabsTrigger> : null}
              <TabsTrigger value="summary">Summary</TabsTrigger>
              <TabsTrigger value="stops">Stops & manifest</TabsTrigger>
              <TabsTrigger value="loads">Loads</TabsTrigger>
              <TabsTrigger value="documents">Documents</TabsTrigger>
              <TabsTrigger value="financial">Financial</TabsTrigger>
              <TabsTrigger value="closeout">Closeout</TabsTrigger>
              <TabsTrigger value="reports">Reports</TabsTrigger>
              <TabsTrigger value="activity">Activity</TabsTrigger>
            </TabsList>
            <TabsContent value="route"><TripRoutePanel trip={trip} /></TabsContent>
            {trip.status === "Planning" ? <TabsContent value="plan"><TripBuilderCanvas tripId={trip.id} /></TabsContent> : null}
            <TabsContent value="summary"><SummaryTab trip={trip} /></TabsContent>
            <TabsContent value="stops"><StopsTab trip={trip} role={meQuery.data?.role} /></TabsContent>
            <TabsContent value="loads"><LoadsTab trip={trip} role={meQuery.data?.role} /></TabsContent>
            <TabsContent value="documents"><DocumentsTab trip={trip} /></TabsContent>
            <TabsContent value="financial">
              <TripFinancialTab trip={trip} role={meQuery.data?.role} />
            </TabsContent>
            <TabsContent value="closeout"><CloseoutTab trip={trip} /></TabsContent>
            <TabsContent value="reports">
              <TripReportWorkspace tripId={trip.id} tripNumber={trip.tripNumber} tripName={trip.name} />
            </TabsContent>
            <TabsContent value="activity"><ActivityTab trip={trip} /></TabsContent>
          </Tabs>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}
