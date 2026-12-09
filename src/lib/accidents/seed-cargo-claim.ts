import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { logAction } from "@/lib/audit";
import { createClaim } from "@/lib/claims/claim";
import { linkDamages } from "@/lib/claims/claim-evidence";
import {
  findLiveClaimCitingInspection,
  type LiveClaimCitation,
} from "@/lib/claims/claim-evidence-guard";
import type { ClaimRefusal } from "@/lib/claims/claim-refusal";
import { startOfDayUTC } from "@/lib/date-utils";
import { lockInspectionOrder } from "@/lib/inspection-core";
import { parseCargoVinSnapshot } from "./cargo-snapshot";
import { refuse, type AccidentRefusal } from "./refusal";
import type { SeedSkipReason } from "./vocabulary";
import { bumpAccidentVersion, type AccidentActor } from "./write";

type Tx = Prisma.TransactionClient;

interface LockedSeedAccident {
  id: string;
  accidentNumber: string;
  loadId: string | null;
  occurredOn: Date;
  archivedAt: Date | null;
  version: number;
  cargoVinSnapshot: Prisma.JsonValue | null;
}

export interface SeedCreatedClaim {
  claimId: string;
  claimNumber: string;
  vehicleId: string;
  linkedDamageIds: string[];
}

export interface SeedExistingClaim {
  claimId: string;
  claimNumber: string;
  vehicleId: string;
}

export interface SeedSkippedVehicle {
  vehicleId: string;
  inspectionId: string | null;
  reason: SeedSkipReason;
  claimId?: string;
}

export type SeedCargoClaimsResult =
  | {
      ok: true;
      created: SeedCreatedClaim[];
      existing: SeedExistingClaim[];
      skipped: SeedSkippedVehicle[];
      accident: { version: number };
    }
  | { ok: false; refusal: AccidentRefusal | ClaimRefusal };

/** A typed downstream writer refusal must unwind earlier claims from this
 * seed call. The private savepoint catch below is the only place this sentinel
 * becomes a returned refusal; infrastructure errors still escape withOrg. */
export class SeedCargoClaimsRollback extends Error {
  constructor(readonly refusal: ClaimRefusal) {
    super(`Roll back accident claim seed: ${refusal.code}`);
    this.name = "SeedCargoClaimsRollback";
  }
}

interface SeedCandidate {
  vehicleId: string;
  inspectionId: string;
  damageIds: string[];
}

function existingClaim(
  citation: LiveClaimCitation,
  vehicleId: string
): SeedExistingClaim {
  return {
    claimId: citation.id,
    claimNumber: citation.claimNumber,
    vehicleId,
  };
}

export async function seedCargoClaims(
  tx: Tx,
  orgId: string,
  accidentId: string,
  expectedVersion: number,
  actor: AccidentActor,
  now: Date = new Date()
): Promise<SeedCargoClaimsResult> {
  const locked = await tx.$queryRaw<LockedSeedAccident[]>`
    SELECT "id", "accidentNumber", "loadId", "occurredOn", "archivedAt",
           "version", "cargoVinSnapshot"
    FROM "Accident"
    WHERE "id" = ${accidentId} AND "orgId" = ${orgId}
    FOR UPDATE`;
  const accident = locked[0];
  if (!accident) return refuse("not-found");
  if (accident.version !== expectedVersion) {
    return refuse("stale-version", { currentVersion: accident.version });
  }
  if (accident.archivedAt) return refuse("archived");
  if (!accident.loadId) return refuse("load-required");

  // Candidate identity comes only from the immutable accident snapshot. A
  // vehicle put on the load after the accident cannot become legal evidence.
  const snapshot = parseCargoVinSnapshot(
    accident.cargoVinSnapshot,
    accident.id
  );
  const snapshotVehicleIds = [
    ...new Set((snapshot ?? []).map((vehicle) => vehicle.vehicleId)),
  ];
  const inspections = await tx.loadInspection.findMany({
    where: {
      orgId,
      loadId: accident.loadId,
      vehicleId: { in: snapshotVehicleIds },
      status: { in: ["Draft", "PickupSigned", "Completed"] },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      vehicleId: true,
      deliverySignedAt: true,
      damages: {
        where: { phase: "Delivery" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      },
    },
  });
  const inspectionByVehicle = new Map(
    inspections.flatMap((inspection) =>
      inspection.vehicleId ? [[inspection.vehicleId, inspection] as const] : []
    )
  );
  const candidates: SeedCandidate[] = [];
  const skipped: SeedSkippedVehicle[] = [];
  const accidentDay = startOfDayUTC(accident.occurredOn);

  for (const vehicleId of snapshotVehicleIds) {
    const inspection = inspectionByVehicle.get(vehicleId);
    if (!inspection) {
      skipped.push({ vehicleId, inspectionId: null, reason: "no-inspection" });
      continue;
    }
    if (!inspection.deliverySignedAt) {
      skipped.push({
        vehicleId,
        inspectionId: inspection.id,
        reason: "delivery-unsigned",
      });
      continue;
    }
    if (startOfDayUTC(inspection.deliverySignedAt) < accidentDay) {
      skipped.push({
        vehicleId,
        inspectionId: inspection.id,
        reason: "delivered-before-accident",
      });
      continue;
    }
    if (inspection.damages.length === 0) {
      skipped.push({
        vehicleId,
        inspectionId: inspection.id,
        reason: "no-delivery-damages",
      });
      continue;
    }
    candidates.push({
      vehicleId,
      inspectionId: inspection.id,
      damageIds: inspection.damages.map((damage) => damage.id),
    });
  }

  if (candidates.length === 0) {
    return refuse("no-delivery-damages", { skipped });
  }

  const created: SeedCreatedClaim[] = [];
  const existing: SeedExistingClaim[] = [];
  await tx.$executeRaw`SAVEPOINT accident_seed_claims`;
  try {
    for (const candidate of candidates) {
      // Global order is Accident -> Order -> Claim. The shared Order lock is
      // also the serialization point used by ordinary createClaim calls. It
      // must precede BOTH reads below; otherwise seed can observe "none"
      // while an ordinary create is already minting a claim for this row.
      await lockInspectionOrder(orgId, candidate.inspectionId, tx);
      const exact = await findLiveClaimCitingInspection(
        tx,
        orgId,
        candidate.inspectionId,
        accident.id
      );
      if (exact) {
        existing.push(existingClaim(exact, candidate.vehicleId));
        continue;
      }
      const cited = await findLiveClaimCitingInspection(
        tx,
        orgId,
        candidate.inspectionId
      );
      if (cited) {
        skipped.push({
          vehicleId: candidate.vehicleId,
          inspectionId: candidate.inspectionId,
          reason: "claim-exists",
          claimId: cited.id,
        });
        continue;
      }

      const claim = await createClaim(
        tx,
        orgId,
        {
          requestId: randomUUID(),
          claimType: "CargoDamage",
          loadId: accident.loadId,
          inspectionId: candidate.inspectionId,
          accidentId: accident.id,
          incidentDate: accident.occurredOn,
          reportedDate: startOfDayUTC(now),
          description: `Seeded from accident ${accident.accidentNumber}`,
          claimedAmountCents: 0,
        },
        actor,
        now
      );
      if (!claim.ok) throw new SeedCargoClaimsRollback(claim.refusal);

      const links = await linkDamages(
        tx,
        orgId,
        claim.claim.id,
        claim.claim.version,
        candidate.damageIds,
        actor
      );
      if (!links.ok) throw new SeedCargoClaimsRollback(links.refusal);
      created.push({
        claimId: claim.claim.id,
        claimNumber: claim.claim.claimNumber,
        vehicleId: candidate.vehicleId,
        linkedDamageIds: candidate.damageIds,
      });
    }

    const version = await bumpAccidentVersion(
      tx,
      orgId,
      accident.id,
      expectedVersion
    );
    await logAction(
      actor.session,
      {
        action: "accident.seedClaims",
        entityType: "Accident",
        entityId: accident.id,
        changes: {
          created: created.map((claim) => claim.claimId),
          existing: existing.map((claim) => claim.claimId),
          skipped,
        },
        route: actor.route,
        ip: actor.ip,
        userAgent: actor.userAgent,
      },
      tx
    );
    await tx.$executeRaw`RELEASE SAVEPOINT accident_seed_claims`;
    return { ok: true, created, existing, skipped, accident: { version } };
  } catch (error) {
    if (!(error instanceof SeedCargoClaimsRollback)) throw error;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT accident_seed_claims`;
    await tx.$executeRaw`RELEASE SAVEPOINT accident_seed_claims`;
    return { ok: false, refusal: error.refusal };
  }
}
