import "server-only";
import type { Prisma } from "@prisma/client";
import { toDayStringUTC } from "@/lib/date-utils";
import { isCodOutcome, type CodOutcome } from "@/lib/cod-outcome";
import { collectionDueCents } from "@/lib/collection-amount";
import { isDriverCollectionMethod, collectionStageForMethod } from "@/lib/collection-method";
import type { MobileContext } from "./context";
import type { MobileCodCollection, MobileCodPrompt } from "./cod-contract";
import { NATIVE_TRIP_WORKSPACE_STATUSES } from "./active-work";
type Db = Prisma.TransactionClient;

export const COLLECTION_SELECT = {
  loadId: true,
  driverId: true,
  amountCents: true,
  outcome: true,
  note: true,
  collectedOn: true,
  reportedAt: true,
  acknowledgedAt: true,
  requestId: true,
  collectionStage: true, collectionDueCents: true, paymentInstrument: true,
  paymentReference: true, collectedAt: true, reviewedByUserId: true, reviewNote: true,
  tripId: true,
  stopId: true,
  movementId: true,
  load: { select: { loadNumber: true } },
} as const;

export type CollectionRow = {
  loadId: string;
  driverId: string;
  amountCents: number;
  outcome: string;
  note: string | null;
  collectedOn: Date;
  reportedAt: Date;
  acknowledgedAt: Date | null;
  requestId: string | null;
  collectionStage?: string | null;
  collectionDueCents?: number | null;
  paymentInstrument?: string | null;
  paymentReference?: string | null;
  collectedAt?: Date | null;
  reviewedByUserId?: string | null;
  reviewNote?: string | null;
  tripId: string | null;
  stopId: string | null;
  movementId: string | null;
  load: { loadNumber: string | null } | null;
};

export function project(row: CollectionRow): MobileCodCollection {
  return {
    loadId: row.loadId,
    loadNumber: row.load?.loadNumber ?? null,
    driverId: row.driverId,
    amountCents: row.amountCents,
    outcome: (isCodOutcome(row.outcome) ? row.outcome : "other") as CodOutcome,
    note: row.note,
    collectedOn: toDayStringUTC(row.collectedOn),
    reportedAt: row.reportedAt.toISOString(),
    acknowledged: row.acknowledgedAt !== null,
    requestId: row.requestId,
    collectionStage: row.collectionStage === 'Pickup' ? 'Pickup' : 'Delivery',
    collectionDueCents: row.collectionDueCents ?? null,
    paymentInstrument: row.paymentInstrument ?? null,
    paymentReference: row.paymentReference ?? null,
    collectedAt: row.collectedAt?.toISOString() ?? null,
    reviewedByUserId: row.reviewedByUserId ?? null,
    reviewNote: row.reviewNote ?? null,
    tripScope:
      row.tripId && row.stopId && row.movementId
        ? {
            tripId: row.tripId,
            stopId: row.stopId,
            movementId: row.movementId,
          }
        : null,
  };
}

/** Exact contractual amount; historical COD may inherit its operational gross. */
export function ceilingFor(load: Parameters<typeof collectionDueCents>[0]): number | null {
  return collectionDueCents(load);
}

export const PROMPT_SELECT = {
  id: true,
  loadNumber: true,
  paymentMethod: true,
  collectionAmountCents: true, collectionPayer: true, collectionInstrument: true,
  driverId: true,
  customer: { select: { name: true } },
  financials: { select: { grossRate: true, driverPay: true, netProfit: true } },
  compensation: {
    select: {
      allocatedGrossCents: true,
      driverPayCents: true,
      netProfitCents: true,
      allocationStatus: true,
    },
  },
  tripLoads: {
    where: {
      removedAt: null,
      // WORKSPACE, intentionally — not the ownership set. This only names the
      // trip the COD prompt belongs to; custody and eligibility are decided
      // elsewhere. A Completed trip is no longer a workspace to prompt in
      // (D-2026-0908-33 review).
      trip: { status: { in: [...NATIVE_TRIP_WORKSPACE_STATUSES] } },
    },
    select: { tripId: true },
    take: 1,
  },
  codCollection: { select: COLLECTION_SELECT },
} satisfies Prisma.LoadSelect;

export type CodPromptResult =
  | { status: "ok"; prompt: MobileCodPrompt }
  | { status: "not_found" };

/**
 * What the driver sees before reporting: whether this load is COD, the cash
 * ceiling, and any report already filed.
 *
 * A driver may only read their OWN assigned load; an office actor may read any
 * load in the org.
 */
export async function readCodPrompt(
  actor: MobileContext,
  loadId: string,
  options: { canReport: boolean },
  tx: Db
): Promise<CodPromptResult> {
  const row = await tx.load.findFirst({
    where:
      actor.role === "driver"
        ? { id: loadId, orgId: actor.orgId, driverId: actor.driverId ?? "__none__" }
        : { id: loadId, orgId: actor.orgId },
    select: PROMPT_SELECT,
  });
  if (!row) return { status: "not_found" };

  const isCod = isDriverCollectionMethod(row.paymentMethod);
  return {
    status: "ok",
    prompt: {
      loadId: row.id,
      loadNumber: row.loadNumber,
      customerName: row.customer?.name ?? null,
      isCod,
      maxCollectibleCents: isCod ? ceilingFor(row) : null,
      paymentMethod: row.paymentMethod,
      collectionStage: collectionStageForMethod(row.paymentMethod),
      payer: row.collectionPayer ?? row.customer?.name ?? null,
      acceptedInstrument: row.collectionInstrument ?? null,
      existing: row.codCollection
        ? project({ ...(row.codCollection as CollectionRow), load: { loadNumber: row.loadNumber } })
        : null,
      // Only a COD load can carry a COD report, and only the assigned driver
      // (or an office actor) may file one.
      canReport: options.canReport && isCod && row.tripLoads.length === 0,
    },
  };
}
