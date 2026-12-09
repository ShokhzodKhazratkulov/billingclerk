import type pg from "pg";
import {
  seedClaimEvidenceFixture,
  teardownClaimEvidenceFixture,
  type ClaimEvidenceFixtureIds,
  type SeedClaimEvidenceOptions,
} from "../../src/lib/claims/claim-db-fixtures";

export interface AccidentFixtureIds extends ClaimEvidenceFixtureIds {
  accident: string;
  truck: string;
  trailer: string;
  trip: string;
}

export interface SeedAccidentFixtureOptions extends SeedClaimEvidenceOptions {
  occurredOn?: string;
  archived?: boolean;
}

export async function insertAccidentRow(
  owner: pg.Client,
  input: {
    id: string;
    orgId: string;
    accidentNumber: string;
    createRequestId?: string;
    createFingerprint?: string;
    occurredOn?: string;
    state?: string | null;
    city?: string | null;
    driverId?: string | null;
    driverNameSnapshot?: string | null;
    truckId?: string | null;
    trailerId?: string | null;
    tripId?: string | null;
    loadId?: string | null;
    cargoVinSnapshot?: unknown;
    archivedAt?: Date | null;
    fatalities?: number;
    injuries?: number;
    towAway?: boolean;
    driverReceivedMovingTrafficCitationWithin32Hours?: boolean;
    operatedOnPublicRoadInCommerce?: boolean | null;
    part382CoveredAndSafetySensitive?: boolean | null;
    excludedActivityOnly?: boolean | null;
    drugTestRequired?: boolean;
  }
): Promise<void> {
  await owner.query(
    `INSERT INTO "Accident"
       ("id","orgId","accidentNumber","createRequestId","createFingerprint",
        "occurredOn","state","city","driverId","driverNameSnapshot","truckId",
        "trailerId","tripId","loadId","cargoVinSnapshot","archivedAt",
        "fatalities","injuries","towAway","driverReceivedMovingTrafficCitationWithin32Hours",
        "operatedOnPublicRoadInCommerce","part382CoveredAndSafetySensitive","excludedActivityOnly",
        "drugTestRequired","updatedAt")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21,$22,$23,$24,now())`,
    [
      input.id,
      input.orgId,
      input.accidentNumber,
      input.createRequestId ?? `${input.id}_request`,
      input.createFingerprint ?? `v1:${"0".repeat(64)}`,
      input.occurredOn ?? "2026-08-23",
      input.state ?? null,
      input.city ?? null,
      input.driverId ?? null,
      input.driverNameSnapshot === undefined
        ? input.driverId
          ? `Driver ${input.driverId}`
          : null
        : input.driverNameSnapshot,
      input.truckId ?? null,
      input.trailerId ?? null,
      input.tripId ?? null,
      input.loadId ?? null,
      JSON.stringify(input.cargoVinSnapshot ?? null),
      input.archivedAt ?? null,
      input.fatalities ?? 0,
      input.injuries ?? 0,
      input.towAway ?? false,
      input.driverReceivedMovingTrafficCitationWithin32Hours ?? false,
      input.operatedOnPublicRoadInCommerce === undefined
        ? true
        : input.operatedOnPublicRoadInCommerce,
      input.part382CoveredAndSafetySensitive === undefined
        ? true
        : input.part382CoveredAndSafetySensitive,
      input.excludedActivityOnly === undefined
        ? false
        : input.excludedActivityOnly,
      input.drugTestRequired ?? false,
    ]
  );
}

export async function seedAccidentFixture(
  owner: pg.Client,
  prefix: string,
  options: SeedAccidentFixtureOptions = {}
): Promise<AccidentFixtureIds> {
  const evidence = await seedClaimEvidenceFixture(owner, prefix, options);
  const ids: AccidentFixtureIds = {
    ...evidence,
    accident: `${prefix}_accident`,
    truck: `${prefix}_truck`,
    trailer: `${prefix}_trailer`,
    trip: `${prefix}_trip`,
  };
  await owner.query(
    `INSERT INTO "Truck" (id,"orgId","unitNumber","updatedAt")
     VALUES ($1,$2,$3,now())`,
    [ids.truck, ids.org, `TRK-${prefix}`]
  );
  await owner.query(
    `INSERT INTO "Trailer"
       (id,"orgId","unitNumber","trailerType","nominalVehicleCapacity","updatedAt")
     VALUES ($1,$2,$3,'CarHauler',9,now())`,
    [ids.trailer, ids.org, `TRL-${prefix}`]
  );
  await owner.query(
    `INSERT INTO "Trip" (id,"orgId","tripNumber","updatedAt")
     VALUES ($1,$2,$3,now())`,
    [ids.trip, ids.org, `TRIP-${prefix}`]
  );
  await insertAccidentRow(owner, {
    id: ids.accident,
    orgId: ids.org,
    accidentNumber: "ACC-2026-0001",
    occurredOn: options.occurredOn,
    driverId: ids.driver,
    truckId: ids.truck,
    trailerId: ids.trailer,
    tripId: ids.trip,
    loadId: ids.load,
    cargoVinSnapshot: [
      {
        vehicleId: ids.vehicle,
        vin: options.vin ?? "1HGCM82633A004352",
        label: options.vehicleInfo ?? "2021 Honda Accord",
        position: 1,
      },
    ],
    archivedAt: options.archived ? new Date() : null,
  });
  return ids;
}

export async function teardownAccidentFixtures(
  owner: pg.Client,
  orgIds: readonly string[]
): Promise<void> {
  if (orgIds.length === 0) return;
  const orgs = [...orgIds];
  await owner.query(`DELETE FROM "AuditLog" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "ClaimCost" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "ClaimDamageLink" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Claim" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Accident" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "ComplianceAlertSent" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "ComplianceDocVersion" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "ComplianceDoc" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "AppConfig" WHERE key LIKE ANY($1)`, [
    orgs.flatMap((orgId) => [
      `accident_seq:%:${orgId}`,
      `claim_seq:%:${orgId}`,
    ]),
  ]);
  await owner.query(`DELETE FROM "Trip" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Truck" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Trailer" WHERE "orgId" = ANY($1)`, [orgs]);
  await teardownClaimEvidenceFixture(owner, orgs);
}
