import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { withOrg } from "@/lib/with-org";
import {
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../../tests/helpers/accident-db";
import { seedCargoClaims } from "./seed-cargo-claim";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accseed_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

describe.skipIf(!URL)("seedCargoClaims on PostgreSQL 18", () => {
  let owner: pg.Client;
  let ids: AccidentFixtureIds;
  const noInspectionVehicle = `${RUN}_vehicle_no_inspection`;
  const actor = {
    session: {
      orgId: "",
      role: "dispatcher",
      email: "dispatcher@example.test",
      userId: `user_${RUN}`,
    },
    route: "test.accident.seed",
  };

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedAccidentFixture(owner, RUN, {
      occurredOn: "2026-08-22",
    });
    actor.session.orgId = ids.org;
    await owner.query(
      `INSERT INTO "Vehicle"
         (id,"orgId","orderId","assignedLoadId",position,"rawVin",
          "normalizedVin","vehicleInfo",source,"updatedAt")
       VALUES ($1,$2,$3,$4,2,'1HGCM82633A004354','1HGCM82633A004354',
               'No inspection','manual',now())`,
      [noInspectionVehicle, ids.org, ids.order, ids.load]
    );
    await owner.query(
      `UPDATE "Accident"
          SET "cargoVinSnapshot" = $2::jsonb
        WHERE id = $1`,
      [
        ids.accident,
        JSON.stringify([
          {
            vehicleId: ids.vehicle,
            vin: "1HGCM82633A004352",
            label: "2021 Honda Accord",
            position: 1,
          },
          {
            vehicleId: noInspectionVehicle,
            vin: "1HGCM82633A004354",
            label: "No inspection",
            position: 2,
          },
        ]),
      ]
    );
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  it("mints one CargoDamage claim, links only delivery marks, and reports no-inspection", async () => {
    const result = await withOrg(ids.org, (tx) =>
      seedCargoClaims(tx, ids.org, ids.accident, 0, actor)
    );
    expect(result).toMatchObject({
      ok: true,
      created: [
        {
          vehicleId: ids.vehicle,
          linkedDamageIds: [ids.deliveryMark],
        },
      ],
      skipped: [
        {
          vehicleId: noInspectionVehicle,
          inspectionId: null,
          reason: "no-inspection",
        },
      ],
      accident: { version: 1 },
    });
    if (!result.ok) throw new Error(result.refusal.code);
    const claimId = result.created[0].claimId;
    const claim = await owner.query<{
      claimType: string;
      accidentId: string;
      inspectionId: string;
      vehicleId: string;
      claimedAmountCents: number;
      approvedAmountCents: number | null;
    }>(`SELECT * FROM "Claim" WHERE id = $1`, [claimId]);
    expect(claim.rows[0]).toMatchObject({
      claimType: "CargoDamage",
      accidentId: ids.accident,
      inspectionId: ids.inspection,
      vehicleId: ids.vehicle,
      claimedAmountCents: 0,
      approvedAmountCents: null,
    });
    const links = await owner.query<{ damageId: string; phase: string }>(
      `SELECT "damageId",phase FROM "ClaimDamageLink" WHERE "claimId" = $1`,
      [claimId]
    );
    expect(links.rows).toEqual([
      { damageId: ids.deliveryMark, phase: "Delivery" },
    ]);
  });

  it("is idempotent per live accident+inspection claim", async () => {
    const result = await withOrg(ids.org, (tx) =>
      seedCargoClaims(tx, ids.org, ids.accident, 1, actor)
    );
    expect(result).toMatchObject({
      ok: true,
      created: [],
      existing: [{ vehicleId: ids.vehicle }],
      accident: { version: 2 },
    });
    const count = await owner.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "Claim"
        WHERE "orgId" = $1 AND "accidentId" = $2`,
      [ids.org, ids.accident]
    );
    expect(count.rows[0].count).toBe(1);
  });
});
