import "server-only";

import type { Prisma } from "@prisma/client";
import { logAction } from "@/lib/audit";
import { isUniqueViolation } from "@/lib/prisma-errors";
import type { OrgSession } from "@/lib/require-auth";
import {
  type TripOpportunityAlertActionReceipt,
  type TripOpportunityWatchPutInput,
  type TripOpportunityWatchResultCode,
  type TripOpportunityWatchView,
} from "./opportunity-watch-contract";
import { expireStaleTripOpportunityAlertsTx } from "./opportunity-watch-alert-state";
import { requireTripWritesEnabledTx } from "./settings";

export type TripOpportunityWatchErrorCode =
  | "trip_not_found"
  | "trip_not_planning"
  | "watch_not_found"
  | "watch_stale"
  | "alert_not_found"
  | "alert_stale"
  | "alert_terminal"
  | "alert_expired";

export class TripOpportunityWatchError extends Error {
  constructor(
    readonly code: TripOpportunityWatchErrorCode,
    message: string,
    readonly currentVersion?: number
  ) {
    super(message);
    this.name = "TripOpportunityWatchError";
  }
}

const watchSelect = {
  id: true,
  tripId: true,
  enabled: true,
  version: true,
  cadenceMinutes: true,
  maxIncrementalDistanceMeters: true,
  minGrossPerIncrementalMileCents: true,
  minConfirmedGrossCents: true,
  minDeadheadReductionMeters: true,
  maxAlertsPerRun: true,
  alertTtlMinutes: true,
  nextRunAt: true,
  lastRunAt: true,
  lastRunResultCode: true,
  lastAlertCount: true,
  consecutiveFailures: true,
  disabledAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.TripOpportunityWatchSelect;

type WatchRow = Prisma.TripOpportunityWatchGetPayload<{
  select: typeof watchSelect;
}>;

function watchView(row: WatchRow): TripOpportunityWatchView {
  return {
    ...row,
    nextRunAt: row.nextRunAt.toISOString(),
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastRunResultCode:
      row.lastRunResultCode as TripOpportunityWatchResultCode | null,
    disabledAt: row.disabledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    source: "available_haulspan_loads",
    delivery: "in_app_only",
  };
}

async function readWatchRowTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string
): Promise<WatchRow | null> {
  return tx.tripOpportunityWatch.findFirst({
    where: { orgId, tripId },
    select: watchSelect,
  });
}

export async function readTripOpportunityWatchTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  tripId: string
): Promise<TripOpportunityWatchView | null> {
  const row = await readWatchRowTx(tx, orgId, tripId);
  return row ? watchView(row) : null;
}

function watchConfiguration(input: TripOpportunityWatchPutInput) {
  return {
    cadenceMinutes: input.cadenceMinutes,
    maxIncrementalDistanceMeters: input.maxIncrementalDistanceMeters,
    minGrossPerIncrementalMileCents:
      input.minGrossPerIncrementalMileCents,
    minConfirmedGrossCents: input.minConfirmedGrossCents,
    minDeadheadReductionMeters: input.minDeadheadReductionMeters,
    maxAlertsPerRun: input.maxAlertsPerRun,
    alertTtlMinutes: input.alertTtlMinutes,
  };
}

export async function putTripOpportunityWatchTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  input: TripOpportunityWatchPutInput,
  now = new Date()
): Promise<TripOpportunityWatchView> {
  await requireTripWritesEnabledTx(tx, actor.orgId);
  const trip = await tx.trip.findFirst({
    where: { id: tripId, orgId: actor.orgId },
    select: { id: true, status: true },
  });
  if (!trip) {
    throw new TripOpportunityWatchError("trip_not_found", "Trip not found.");
  }
  if (trip.status !== "Planning") {
    throw new TripOpportunityWatchError(
      "trip_not_planning",
      "Opportunity watches are available only while a Trip is Planning."
    );
  }

  const existing = await readWatchRowTx(tx, actor.orgId, tripId);
  const configuration = watchConfiguration(input);
  if (!existing) {
    if (input.expectedVersion !== null) {
      throw new TripOpportunityWatchError(
        "watch_stale",
        "The opportunity watch changed. Refresh and try again."
      );
    }
    let created: WatchRow;
    try {
      created = await tx.tripOpportunityWatch.create({
        data: {
          orgId: actor.orgId,
          tripId,
          ...configuration,
          nextRunAt: now,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
        },
        select: watchSelect,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TripOpportunityWatchError(
          "watch_stale",
          "The opportunity watch changed. Refresh and try again."
        );
      }
      throw error;
    }
    await logAction(actor, {
      action: "trip.opportunity_watch.upsert",
      entityType: "TripOpportunityWatch",
      entityId: created.id,
      changes: { after: { tripId, version: created.version, ...configuration } },
      route: `/api/trips/${tripId}/opportunity-watch`,
    }, tx);
    return watchView(created);
  }

  if (input.expectedVersion !== existing.version) {
    throw new TripOpportunityWatchError(
      "watch_stale",
      "The opportunity watch changed. Refresh and try again.",
      existing.version
    );
  }
  const updated = await tx.tripOpportunityWatch.updateMany({
    where: { id: existing.id, orgId: actor.orgId, version: existing.version },
    data: {
      ...configuration,
      enabled: true,
      disabledAt: null,
      nextRunAt: now,
      leaseUntil: null,
      leaseOwner: null,
      updatedByUserId: actor.userId,
      version: { increment: 1 },
    },
  });
  if (updated.count !== 1) {
    throw new TripOpportunityWatchError(
      "watch_stale",
      "The opportunity watch changed. Refresh and try again."
    );
  }
  await expireStaleTripOpportunityAlertsTx(tx, {
    orgId: actor.orgId,
    watchId: existing.id,
    now,
  });
  const row = await readWatchRowTx(tx, actor.orgId, tripId);
  if (!row) throw new TripOpportunityWatchError("watch_not_found", "Watch not found.");
  await logAction(actor, {
    action: "trip.opportunity_watch.upsert",
    entityType: "TripOpportunityWatch",
    entityId: row.id,
    changes: {
      before: { version: existing.version },
      after: { tripId, version: row.version, enabled: true, ...configuration },
    },
    route: `/api/trips/${tripId}/opportunity-watch`,
  }, tx);
  return watchView(row);
}

export async function disableTripOpportunityWatchTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  tripId: string,
  expectedVersion: number,
  now = new Date()
): Promise<TripOpportunityWatchView> {
  const existing = await readWatchRowTx(tx, actor.orgId, tripId);
  if (!existing) {
    throw new TripOpportunityWatchError("watch_not_found", "Watch not found.");
  }
  if (expectedVersion !== existing.version) {
    throw new TripOpportunityWatchError(
      "watch_stale",
      "The opportunity watch changed. Refresh and try again.",
      existing.version
    );
  }
  if (!existing.enabled) {
    await expireStaleTripOpportunityAlertsTx(tx, {
      orgId: actor.orgId,
      watchId: existing.id,
      now,
    });
    return watchView(existing);
  }
  const disabled = await tx.tripOpportunityWatch.updateMany({
    where: {
      id: existing.id,
      orgId: actor.orgId,
      version: existing.version,
      enabled: true,
    },
    data: {
      enabled: false,
      disabledAt: now,
      leaseUntil: null,
      leaseOwner: null,
      updatedByUserId: actor.userId,
      version: { increment: 1 },
    },
  });
  if (disabled.count !== 1) {
    throw new TripOpportunityWatchError(
      "watch_stale",
      "The opportunity watch changed. Refresh and try again."
    );
  }
  await expireStaleTripOpportunityAlertsTx(tx, {
    orgId: actor.orgId,
    watchId: existing.id,
    now,
  });
  const row = await readWatchRowTx(tx, actor.orgId, tripId);
  if (!row) throw new TripOpportunityWatchError("watch_not_found", "Watch not found.");
  await logAction(actor, {
    action: "trip.opportunity_watch.disable",
    entityType: "TripOpportunityWatch",
    entityId: row.id,
    changes: {
      before: { enabled: true, version: existing.version },
      after: { enabled: false, version: row.version },
    },
    route: `/api/trips/${tripId}/opportunity-watch`,
  }, tx);
  return watchView(row);
}

interface AlertStateRow {
  id: string;
  status: string;
  version: number;
  expiresAt: Date;
  viewedAt: Date | null;
}

async function readAlertStateTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  alertId: string
): Promise<AlertStateRow | null> {
  return tx.tripOpportunityAlert.findFirst({
    where: { id: alertId, orgId },
    select: {
      id: true,
      status: true,
      version: true,
      expiresAt: true,
      viewedAt: true,
    },
  });
}

function validateAlertAction(
  row: AlertStateRow | null,
  expectedVersion: number,
  now: Date
): AlertStateRow {
  if (!row) {
    throw new TripOpportunityWatchError("alert_not_found", "Alert not found.");
  }
  if (row.version !== expectedVersion) {
    throw new TripOpportunityWatchError(
      "alert_stale",
      "The opportunity alert changed. Refresh and try again.",
      row.version
    );
  }
  if (row.expiresAt <= now && ["New", "Viewed"].includes(row.status)) {
    throw new TripOpportunityWatchError(
      "alert_expired",
      "This opportunity alert has expired. Refresh available freight."
    );
  }
  return row;
}

async function transitionAlertTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  alertId: string,
  expectedVersion: number,
  target: "Viewed" | "Dismissed",
  now: Date
): Promise<TripOpportunityAlertActionReceipt> {
  const row = validateAlertAction(
    await readAlertStateTx(tx, actor.orgId, alertId),
    expectedVersion,
    now
  );
  if (row.status === target) {
    return { id: row.id, status: target, version: row.version };
  }
  const allowed = target === "Viewed" ? ["New"] : ["New", "Viewed"];
  if (!allowed.includes(row.status)) {
    throw new TripOpportunityWatchError(
      "alert_terminal",
      `This opportunity alert is already ${row.status.toLowerCase()}.`
    );
  }
  const updated = await tx.tripOpportunityAlert.updateMany({
    where: {
      id: row.id,
      orgId: actor.orgId,
      version: row.version,
      status: { in: allowed },
      expiresAt: { gt: now },
    },
    data: {
      status: target,
      viewedAt: row.viewedAt ?? now,
      ...(target === "Dismissed" ? { dismissedAt: now } : {}),
      statusChangedByUserId: actor.userId,
      version: { increment: 1 },
    },
  });
  if (updated.count !== 1) {
    throw new TripOpportunityWatchError(
      "alert_stale",
      "The opportunity alert changed. Refresh and try again."
    );
  }
  const receipt = { id: row.id, status: target, version: row.version + 1 } as const;
  const actionSegment = target === "Viewed" ? "view" : "dismiss";
  await logAction(actor, {
    action: `trip.opportunity_alert.${actionSegment}`,
    entityType: "TripOpportunityAlert",
    entityId: row.id,
    changes: {
      before: { status: row.status, version: row.version },
      after: { status: target, version: receipt.version },
    },
    route: `/api/trips/opportunity-alerts/${row.id}/${actionSegment}`,
  }, tx);
  return receipt;
}

export function viewTripOpportunityAlertTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  alertId: string,
  expectedVersion: number,
  now = new Date()
): Promise<TripOpportunityAlertActionReceipt> {
  return transitionAlertTx(tx, actor, alertId, expectedVersion, "Viewed", now);
}

export function dismissTripOpportunityAlertTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  alertId: string,
  expectedVersion: number,
  now = new Date()
): Promise<TripOpportunityAlertActionReceipt> {
  return transitionAlertTx(tx, actor, alertId, expectedVersion, "Dismissed", now);
}
