import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { withOrg } from "@/lib/with-org";
import {
  seedClaimEvidenceFixture,
  type ClaimEvidenceFixtureIds,
} from "@/lib/claims/claim-db-fixtures";
import { teardownAccidentFixtures } from "../../../tests/helpers/accident-db";
import { readAccident } from "./read";
import { createAccident, updateAccident } from "./write";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accvin_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

describe.skipIf(!URL)("Accident cargo VIN snapshot is historical evidence", () => {
  let owner: pg.Client;
  let ids: ClaimEvidenceFixtureIds;
  let accidentId = "";
  const secondVehicle = `${RUN}_vehicle_2`;
  const actor = {
    session: {
      orgId: "",
      role: "admin",
      email: "admin@example.test",
      userId: `user_${RUN}`,
    },
    route: "test.accident.snapshot",
  };

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedClaimEvidenceFixture(owner, RUN, {
      vin: "1HGCM82633A004352",
      vehicleInfo: "Original vehicle",
    });
    actor.session.orgId = ids.org;
    await owner.query(
      `INSERT INTO "Vehicle"
         (id,"orgId","orderId","assignedLoadId",position,"rawVin",
          "normalizedVin","vehicleInfo",source,"updatedAt")
       VALUES ($1,$2,$3,$4,2,'1HGCM82633A004353','1HGCM82633A004353',
               'Second vehicle','manual',now())`,
      [secondVehicle, ids.org, ids.order, ids.load]
    );
    const created = await withOrg(ids.org, (tx) =>
      createAccident(
        tx,
        ids.org,
        {
          requestId: randomUUID(),
          occurredOn: "2026-08-22",
          loadId: ids.load,
          state: null,
          city: null,
          locationNote: null,
          fatalities: 0,
          injuries: 0,
          towAway: false,
          hazmatRelease: false,
          driverCondition: "NoInjuries",
          policeAgency: null,
          policeReportNumber: null,
          driverReceivedMovingTrafficCitationWithin32Hours: false,
          operatedOnPublicRoadInCommerce: null,
          part382CoveredAndSafetySensitive: null,
          excludedActivityOnly: null,
          narrative: null,
        },
        actor,
        true
      )
    );
    if (!created.ok) throw new Error(created.refusal.code);
    accidentId = created.accident.id;
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  it("survives live VIN edits, a vehicle hard-delete, and unrelated saves", async () => {
    const before = await withOrg(ids.org, (tx) =>
      readAccident(tx, ids.org, accidentId)
    );
    expect(before?.cargoVinSnapshot).toEqual([
      {
        vehicleId: ids.vehicle,
        vin: "1HGCM82633A004352",
        label: "Original vehicle",
        position: 1,
      },
      {
        vehicleId: secondVehicle,
        vin: "1HGCM82633A004353",
        label: "Second vehicle",
        position: 2,
      },
    ]);

    await owner.query(
      `UPDATE "Vehicle"
          SET "rawVin" = '1HGCM82633A004355',
              "normalizedVin" = '1HGCM82633A004355',
              "vehicleInfo" = 'Changed live row'
        WHERE id = $1`,
      [ids.vehicle]
    );
    await owner.query(`DELETE FROM "Vehicle" WHERE id = $1`, [secondVehicle]);
    const updated = await withOrg(ids.org, (tx) =>
      updateAccident(
        tx,
        ids.org,
        accidentId,
        0,
        { narrative: "Corrected narrative only" },
        actor,
        true
      )
    );
    expect(updated.ok).toBe(true);

    const after = await withOrg(ids.org, (tx) =>
      readAccident(tx, ids.org, accidentId)
    );
    expect(after?.cargoVinSnapshot).toEqual(before?.cargoVinSnapshot);
  });
});
