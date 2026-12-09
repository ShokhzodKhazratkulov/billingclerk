import type pg from "pg";

/**
 * Shared DATABASE fixtures for the claims db tests and the RLS claims tests
 * (coordinator addendum 2 — exported once so tree 3's seed-cargo-claim tests
 * reuse them; C-17 for fixtures). Raw SQL through the OWNER connection, the
 * `src/lib/rls-behavior.test.ts:112-143` idiom (`Order → Load → Vehicle →
 * LoadInspection`), plus InspectionDamage marks; signing is SIMULATED by
 * stamping `pickupSignedAt`/`deliverySignedAt` + `status` directly — these
 * fixtures prove DB/writer behaviour, never the sign route.
 *
 * Test-only: nothing under src/** imports this outside *.db.test.ts and the
 * rls-*claims* tests (claim-single-writer.test.ts lists it as a fixture file
 * so its raw INSERTs into "Claim" are not read as a second writer).
 *
 * Every id carries the caller's RUN scope so parallel runs never collide and
 * every assertion can be scoped to it. Teardown deletes children first
 * (ClaimCost → ClaimDamageLink → Claim → InspectionDamage → LoadInspection →
 * Vehicle → Load → Order → Customer → Driver → Organization) because the
 * claim FKs RESTRICT their subjects.
 */
export interface ClaimEvidenceFixtureIds {
  org: string;
  driver: string;
  customer: string;
  order: string;
  load: string;
  vehicle: string;
  inspection: string;
  /** Pickup marks P1, P2 and Delivery mark D1 (codes S, D, MD). */
  pickupMarks: [string, string];
  deliveryMark: string;
}

export interface SeedClaimEvidenceOptions {
  /** Default: both phases signed (status Completed). */
  pickupSigned?: boolean;
  deliverySigned?: boolean;
  /** Default: "Pending" — a draft load the delete route may consider. */
  loadStatus?: string;
  vin?: string;
  vehicleInfo?: string;
  /** Seed a LEGACY-shaped load instead: no explicit Order/Vehicle — the P6
   *  `p6_mirror_legacy_load_insert_before` trigger mints `p6o_<loadId>` and a
   *  placeholder Vehicle at position 1, exactly what deleteDraftLegacyLoadTx
   *  (the DELETE /api/loads path) accepts. No inspection is created. */
  legacyMirror?: boolean;
}

/** Seed org + driver + customer + order + load + vehicle + a signed
 *  LoadInspection with three marks. `prefix` is the RUN scope. */
export async function seedClaimEvidenceFixture(
  owner: pg.Client,
  prefix: string,
  options: SeedClaimEvidenceOptions = {}
): Promise<ClaimEvidenceFixtureIds> {
  const ids: ClaimEvidenceFixtureIds = {
    org: `${prefix}_org`,
    driver: `${prefix}_driver`,
    customer: `${prefix}_customer`,
    order: `${prefix}_order`,
    load: `${prefix}_load`,
    vehicle: `${prefix}_vehicle`,
    inspection: `${prefix}_insp`,
    pickupMarks: [`${prefix}_p1`, `${prefix}_p2`],
    deliveryMark: `${prefix}_d1`,
  };
  const pickupSigned = options.pickupSigned ?? true;
  const deliverySigned = options.deliverySigned ?? true;
  const status = deliverySigned ? "Completed" : pickupSigned ? "PickupSigned" : "Draft";
  const vin = options.vin ?? "1HGCM82633A004352";

  await owner.query(`INSERT INTO "Organization" (id, name, "updatedAt") VALUES ($1, $2, now())`, [ids.org, `Claims fixture ${prefix}`]);
  await owner.query(`INSERT INTO "Driver" (id, "orgId", name, "updatedAt") VALUES ($1, $2, $3, now())`, [ids.driver, ids.org, `Driver ${prefix}`]);
  await owner.query(`INSERT INTO "Customer" (id, "orgId", name, "updatedAt") VALUES ($1, $2, $3, now())`, [ids.customer, ids.org, `Broker ${prefix}`]);
  if (options.legacyMirror) {
    await owner.query(
      `INSERT INTO "Load" (id, "orgId", origin, destination, "customerName", "customerId", "driverId", status, "loadNumber", "vehicleInfo", vin, "vehicleCount", "updatedAt")
       VALUES ($1, $2, 'Dallas, TX', 'Austin, TX', $3, $4, $5, $6, $7, $8, $9, 1, now())`,
      [ids.load, ids.org, `Broker ${prefix}`, ids.customer, ids.driver, options.loadStatus ?? "Pending", `L-${prefix}`, options.vehicleInfo ?? "2021 Honda Accord", vin]
    );
    const mirror = await owner.query<{ orderId: string | null }>(`SELECT "orderId" FROM "Load" WHERE id = $1`, [ids.load]);
    const mirrorVehicle = await owner.query<{ id: string }>(`SELECT id FROM "Vehicle" WHERE "orgId" = $1 AND "assignedLoadId" = $2 ORDER BY position LIMIT 1`, [ids.org, ids.load]);
    if (!mirror.rows[0]?.orderId || !mirrorVehicle.rows[0]) throw new Error("P6 legacy mirror did not fire for the fixture load");
    return { ...ids, order: mirror.rows[0].orderId, vehicle: mirrorVehicle.rows[0].id, inspection: "" };
  }
  await owner.query(
    `INSERT INTO "Order" (id, "orgId", "externalOrderId", "customerName", "customerId", origin, destination, "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 'Dallas, TX', 'Austin, TX', now())`,
    [ids.order, ids.org, `EXT-${prefix}`, `Broker ${prefix}`, ids.customer]
  );
  await owner.query(
    `INSERT INTO "Load" (id, "orderId", "orgId", origin, destination, "customerName", "customerId", "driverId", status, "loadNumber", "vehicleInfo", vin, "updatedAt")
     VALUES ($1, $2, $3, 'Dallas, TX', 'Austin, TX', $4, $5, $6, $7, $8, $9, $10, now())`,
    [ids.load, ids.order, ids.org, `Broker ${prefix}`, ids.customer, ids.driver, options.loadStatus ?? "Pending", `L-${prefix}`, options.vehicleInfo ?? "2021 Honda Accord", vin]
  );
  await owner.query(
    `INSERT INTO "Vehicle" (id, "orgId", "orderId", "assignedLoadId", position, "rawVin", "normalizedVin", "vehicleInfo", source, "updatedAt")
     VALUES ($1, $2, $3, $4, 1, $5, $5, $6, 'manual', now())`,
    [ids.vehicle, ids.org, ids.order, ids.load, vin, options.vehicleInfo ?? "2021 Honda Accord"]
  );
  await owner.query(
    `INSERT INTO "LoadInspection" (id, "orgId", "loadId", "orderId", "vehicleId", status, "pickupSignedAt", "deliverySignedAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
    [
      ids.inspection,
      ids.org,
      ids.load,
      ids.order,
      ids.vehicle,
      status,
      pickupSigned ? new Date("2026-08-20T10:00:00.000Z") : null,
      deliverySigned ? new Date("2026-08-22T15:00:00.000Z") : null,
    ]
  );
  for (const [id, phase, code, view, x, y] of [
    [ids.pickupMarks[0], "Pickup", "S", "left", 0.3, 0.4],
    [ids.pickupMarks[1], "Pickup", "D", "left", 0.6, 0.5],
    [ids.deliveryMark, "Delivery", "MD", "left", 0.45, 0.55],
  ] as const) {
    await owner.query(
      `INSERT INTO "InspectionDamage" (id, "orgId", "inspectionId", phase, code, area, view, x, y)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, ids.org, ids.inspection, phase, code, "Left front door", view, x, y]
    );
  }
  return ids;
}

/** A Claim row inserted directly (proving DB behaviour, not the writer). */
export async function insertClaimRow(
  owner: pg.Client,
  ids: Pick<ClaimEvidenceFixtureIds, "org" | "load" | "vehicle" | "inspection" | "driver" | "customer" | "order">,
  claim: {
    id: string;
    claimNumber: string;
    status?: string;
    claimType?: string;
    claimedAmountCents?: number;
    approvedAmountCents?: number | null;
    voidedAt?: Date | null;
    voidReason?: string | null;
    createRequestId?: string | null;
    /** Omit subject columns (null) to model a claim that cites nothing. */
    cite?: boolean;
  }
): Promise<void> {
  const cite = claim.cite ?? true;
  await owner.query(
    `INSERT INTO "Claim" (id, "orgId", "claimNumber", "claimType", status, "reportedDate", "orderId", "loadId", "vehicleId", "inspectionId", "driverId", "customerId",
       "claimedAmountCents", "approvedAmountCents", "voidedAt", "voidReason", "createRequestId", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, now(), $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now())`,
    [
      claim.id,
      ids.org,
      claim.claimNumber,
      claim.claimType ?? "CargoDamage",
      claim.status ?? "Open",
      cite ? ids.order : null,
      cite ? ids.load : null,
      cite ? ids.vehicle : null,
      cite ? ids.inspection : null,
      cite ? ids.driver : null,
      cite ? ids.customer : null,
      claim.claimedAmountCents ?? 100000,
      claim.approvedAmountCents ?? null,
      claim.voidedAt ?? null,
      claim.voidReason ?? null,
      claim.createRequestId ?? null,
    ]
  );
}

export async function insertClaimLinkRow(
  owner: pg.Client,
  orgId: string,
  link: { id: string; claimId: string; damageId: string; vehicleId: string | null; phase: string; damageCodeSnapshot: string }
): Promise<void> {
  await owner.query(
    `INSERT INTO "ClaimDamageLink" (id, "orgId", "claimId", "damageId", "vehicleId", phase, "damageCodeSnapshot")
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [link.id, orgId, link.claimId, link.damageId, link.vehicleId, link.phase, link.damageCodeSnapshot]
  );
}

/** Children-first teardown for everything the fixture (and the test) created under `ids.org`. */
export async function teardownClaimEvidenceFixture(owner: pg.Client, orgIds: readonly string[]): Promise<void> {
  if (orgIds.length === 0) return;
  const orgs = [...orgIds];
  await owner.query(`DELETE FROM "AuditLog" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "ClaimCost" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "ClaimDamageLink" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Claim" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "AppConfig" WHERE key LIKE ANY($1)`, [orgs.map((o) => `claim_seq:%:${o}`)]);
  await owner.query(`DELETE FROM "InspectionToken" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "InspectionPhoto" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "InspectionDamage" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "LoadInspection" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Vehicle" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Load" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Order" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Customer" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Driver" WHERE "orgId" = ANY($1)`, [orgs]);
  await owner.query(`DELETE FROM "Organization" WHERE id = ANY($1)`, [orgs]);
}
