import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import {
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../../tests/helpers/accident-db";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accfk_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

describe.skipIf(!URL)("Accident persistence and composite FK round-trip", () => {
  let owner: pg.Client;
  let ids: AccidentFixtureIds;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedAccidentFixture(owner, RUN);
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  it("persists every subject pointer and the historical cargo snapshot", async () => {
    const row = await owner.query<{
      accidentNumber: string;
      driverId: string;
      truckId: string;
      trailerId: string;
      tripId: string;
      loadId: string;
      cargoVinSnapshot: Array<{ vehicleId: string; vin: string }>;
    }>(
      `SELECT "accidentNumber","driverId","truckId","trailerId","tripId",
              "loadId","cargoVinSnapshot"
         FROM "Accident" WHERE id = $1`,
      [ids.accident]
    );
    expect(row.rows[0]).toMatchObject({
      accidentNumber: "ACC-2026-0001",
      driverId: ids.driver,
      truckId: ids.truck,
      trailerId: ids.trailer,
      tripId: ids.trip,
      loadId: ids.load,
      cargoVinSnapshot: [{ vehicleId: ids.vehicle }],
    });
  });

  it("round-trips Claim.accidentId through its tenant-composite FK", async () => {
    const claimId = `${RUN}_claim`;
    await owner.query(
      `INSERT INTO "Claim"
         (id,"orgId","claimNumber","claimType",status,"reportedDate",
          "accidentId","updatedAt")
       VALUES ($1,$2,'CLM-202608-0001','Other','Open','2026-08-30',$3,now())`,
      [claimId, ids.org, ids.accident]
    );
    const row = await owner.query<{ accidentId: string }>(
      `SELECT "accidentId" FROM "Claim" WHERE id = $1`,
      [claimId]
    );
    expect(row.rows[0].accidentId).toBe(ids.accident);
  });
});
