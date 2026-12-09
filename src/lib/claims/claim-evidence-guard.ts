import "server-only";
import type { Prisma } from "@prisma/client";
import { CLAIM_LIVE_STATUSES } from "./claim-kinds";

/**
 * The evidence guard READS (spec §5.6, R1-F1/F2, §14 R-8). Two guards here
 * deliberately DISAGREE on status, and that asymmetry is the point:
 *
 *   - `countLiveClaimsCitingInspection` reads LIVE claims only. Voiding an
 *     inspection is a STATUS change (voidInspection never deletes the row),
 *     so no FK fires; a voided claim must not block re-doing an inspection.
 *
 *   - `countClaimsOnLoad` / `countClaimsCitingVehicles` read ANY status.
 *     They front HARD DELETES (deleteDraftLegacyLoadTx's load.delete,
 *     vehicle-writer's vehicle.deleteMany, legacy-sync's placeholder
 *     truncation), and the RESTRICT FKs they front —
 *     Claim_orgId_loadId_fkey, Claim_orgId_vehicleId_fkey,
 *     ClaimDamageLink_orgId_vehicleId_fkey — are status-blind: they bind a
 *     voided claim's row exactly as they bind a live one. "Voided evidence
 *     is still historical evidence and its restrictive FK continues to bind"
 *     (src/lib/p6/vehicle-writer.ts:60-61). A LIVE-only count here would
 *     pass a voided claim through to the FK and 500 (R1-F2).
 *
 * A future "consistency" edit that makes the three agree in either direction
 * reintroduces one of those two defects; claim-evidence-restrict.db.test.ts
 * §8.3(v) pins the asymmetry.
 *
 * LIVE selection uses the POSITIVE form `status: { in: [...] }`, never
 * `{ not: "Voided" }` — status is NOT NULL today so either is C-1-safe, but
 * the positive form is the one that survives a nullable refactor.
 */
export async function countLiveClaimsCitingInspection(
  tx: Prisma.TransactionClient,
  orgId: string,
  inspectionId: string
): Promise<number> {
  return tx.claim.count({
    where: { orgId, inspectionId, status: { in: [...CLAIM_LIVE_STATUSES] } },
  });
}

export interface LiveClaimCitation {
  id: string;
  claimNumber: string;
  version: number;
  accidentId: string | null;
}

/** Deterministic row resolver used by accident seeding for both its exact
 * idempotency read and its wider "some live claim owns this inspection"
 * refusal. One predicate owns both answers (C-17). */
export async function findLiveClaimCitingInspection(
  tx: Prisma.TransactionClient,
  orgId: string,
  inspectionId: string,
  accidentId?: string
): Promise<LiveClaimCitation | null> {
  return tx.claim.findFirst({
    where: {
      orgId,
      inspectionId,
      status: { in: [...CLAIM_LIVE_STATUSES] },
      ...(accidentId ? { accidentId } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, claimNumber: true, version: true, accidentId: true },
  });
}

export async function countLiveClaimsCitingAccident(
  tx: Prisma.TransactionClient,
  orgId: string,
  accidentId: string
): Promise<number> {
  return tx.claim.count({
    where: { orgId, accidentId, status: { in: [...CLAIM_LIVE_STATUSES] } },
  });
}

/** ANY status — fronts a hard delete; the FK is status-blind. */
export async function countClaimsOnLoad(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadId: string
): Promise<number> {
  return tx.claim.count({ where: { orgId, loadId } });
}

/** ANY status — fronts a hard delete; the FK is status-blind. */
export async function countClaimsCitingVehicles(
  tx: Prisma.TransactionClient,
  orgId: string,
  vehicleIds: readonly string[]
): Promise<number> {
  if (vehicleIds.length === 0) return 0;
  return tx.claim.count({ where: { orgId, vehicleId: { in: [...vehicleIds] } } });
}
