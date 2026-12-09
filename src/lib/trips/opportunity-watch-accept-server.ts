import "server-only";

import type { Prisma } from "@prisma/client";
import { logAction } from "@/lib/audit";
import type { OrgSession } from "@/lib/require-auth";
import type { TripMutationReceipt, TripWriteFailure } from "./command-store";
import type {
  TripOpportunityAlertAcceptInput,
  TripOpportunityAlertAcceptReceipt,
} from "./opportunity-watch-contract";
import { acceptTripOpportunity } from "./opportunity-accept-server";
import { TripOpportunityWatchError } from "./opportunity-watch-server";
import { requireTripWritesEnabledTx } from "./settings";

type TripOpportunityAlertAcceptResult =
  | { ok: true; receipt: TripOpportunityAlertAcceptReceipt }
  | TripWriteFailure;

interface AlertAcceptanceSource {
  id: string;
  tripId: string;
  loadId: string;
  tripVersion: number;
  sourceFingerprint: string;
  status: string;
  version: number;
  expiresAt: Date;
  viewedAt: Date | null;
}

function validateAlert(
  row: AlertAcceptanceSource | null,
  expectedVersion: number,
  now: Date
): AlertAcceptanceSource {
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
  if (row.status !== "New" && row.status !== "Viewed") {
    throw new TripOpportunityWatchError(
      "alert_terminal",
      `This opportunity alert is already ${row.status.toLowerCase()}.`
    );
  }
  if (row.expiresAt <= now) {
    throw new TripOpportunityWatchError(
      "alert_expired",
      "This opportunity alert has expired. Refresh available freight."
    );
  }
  return row;
}

function loadAddedReceipt(receipt: TripMutationReceipt): asserts receipt is
  TripMutationReceipt & { effect: "load_added" } {
  if (receipt.effect !== "load_added") {
    throw new Error("Trip opportunity alert acceptance returned an invalid command effect.");
  }
}

/**
 * Atomic quick action. Lock order remains the canonical acceptance order:
 * feature gate, optimistic alert read, then shared load-owner → Trip/request →
 * Order/Load locks. No Trip or alert row lock precedes the load-owner mutex.
 * The final alert CAS is after the shared Trip write; failure throws so the
 * surrounding transaction rolls back every membership/stop/movement change.
 */
export async function acceptTripOpportunityAlertTx(
  tx: Prisma.TransactionClient,
  actor: OrgSession,
  alertId: string,
  input: TripOpportunityAlertAcceptInput,
  now = new Date()
): Promise<TripOpportunityAlertAcceptResult> {
  await requireTripWritesEnabledTx(tx, actor.orgId);
  const found = await tx.tripOpportunityAlert.findFirst({
      where: { id: alertId, orgId: actor.orgId },
      select: {
        id: true,
        tripId: true,
        loadId: true,
        tripVersion: true,
        sourceFingerprint: true,
        status: true,
        version: true,
        expiresAt: true,
        viewedAt: true,
      },
    });
  if (!found) {
    throw new TripOpportunityWatchError("alert_not_found", "Alert not found.");
  }

  // Lost-ACK replay: the first transaction committed both the Trip command and
  // alert transition. The same body carries the previous alert version, so let
  // the canonical requestId store prove replay/collision before returning the
  // current Accepted receipt. No second alert write or audit row is emitted.
  if (
    found.status === "Accepted" &&
    input.expectedVersion === found.version - 1
  ) {
    const replay = await acceptTripOpportunity(tx, actor, found.tripId, {
      requestId: input.requestId,
      expectedVersion: found.tripVersion,
      loadId: found.loadId,
      sourceFingerprint: found.sourceFingerprint,
    });
    if (!replay.ok) return replay;
    loadAddedReceipt(replay.receipt);
    return {
      ok: true,
      receipt: {
        trip: replay.receipt,
        alert: { id: found.id, status: "Accepted", version: found.version },
      },
    };
  }

  const alert = validateAlert(found, input.expectedVersion, now);

  const accepted = await acceptTripOpportunity(tx, actor, alert.tripId, {
    requestId: input.requestId,
    expectedVersion: alert.tripVersion,
    loadId: alert.loadId,
    sourceFingerprint: alert.sourceFingerprint,
  });
  if (!accepted.ok) return accepted;
  loadAddedReceipt(accepted.receipt);

  const transitioned = await tx.tripOpportunityAlert.updateMany({
    where: {
      id: alert.id,
      orgId: actor.orgId,
      version: alert.version,
      status: { in: ["New", "Viewed"] },
      expiresAt: { gt: now },
    },
    data: {
      status: "Accepted",
      viewedAt: alert.viewedAt ?? now,
      acceptedAt: now,
      statusChangedByUserId: actor.userId,
      version: { increment: 1 },
    },
  });
  if (transitioned.count !== 1) {
    throw new TripOpportunityWatchError(
      "alert_stale",
      "The opportunity alert changed while its load was being accepted. The Trip was not changed."
    );
  }
  await logAction(actor, {
    action: "trip.opportunity_alert.accept",
    entityType: "TripOpportunityAlert",
    entityId: alert.id,
    changes: {
      before: { status: alert.status, version: alert.version },
      after: { status: "Accepted", version: alert.version + 1 },
    },
    route: `/api/trips/opportunity-alerts/${alert.id}/accept`,
  }, tx);
  return {
    ok: true,
    receipt: {
      trip: accepted.receipt,
      alert: { id: alert.id, status: "Accepted", version: alert.version + 1 },
    },
  };
}
