import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { withOrg } from "@/lib/with-org";
import {
  insertAccidentRow,
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../../tests/helpers/accident-db";
import { readAccident } from "./read";
import { createAccident, type AccidentActor } from "./write";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accsubject_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

describe.skipIf(!URL)("Accident subject provenance and driver snapshot", () => {
  let owner: pg.Client;
  let ids: AccidentFixtureIds;
  let actor: AccidentActor;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedAccidentFixture(owner, RUN);
    await owner.query(
      `UPDATE "Load" SET "truckId" = $2, "trailerId" = $3 WHERE id = $1`,
      [ids.load, ids.truck, ids.trailer]
    );
    actor = {
      session: {
        orgId: ids.org,
        role: "admin",
        email: "admin@example.test",
        userId: `user_${RUN}`,
      },
      route: "test.accident.subject-snapshot",
    };
  });

  afterAll(async () => {
    await owner.query(
      `UPDATE "Load" SET "truckId" = NULL, "trailerId" = NULL WHERE "orgId" = $1`,
      [ids.org]
    );
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  const base = () => ({
    requestId: randomUUID(),
    occurredOn: "2028-08-30",
    loadId: ids.load,
    fatalities: 0,
    injuries: 0,
    towAway: false,
    hazmatRelease: false,
    driverCondition: "NoInjuries" as const,
    driverReceivedMovingTrafficCitationWithin32Hours: false,
    operatedOnPublicRoadInCommerce: null,
    part382CoveredAndSafetySensitive: null,
    excludedActivityOnly: null,
  });

  it("derives omitted subjects but preserves explicit bobtail nulls", async () => {
    const derived = await withOrg(ids.org, (tx) =>
      createAccident(tx, ids.org, base(), actor, true)
    );
    const bobtail = await withOrg(ids.org, (tx) =>
      createAccident(
        tx,
        ids.org,
        {
          ...base(),
          driverId: null,
          truckId: null,
          trailerId: null,
        },
        actor,
        true
      )
    );
    expect(derived.ok && bobtail.ok).toBe(true);
    if (!derived.ok || !bobtail.ok) return;
    expect(derived.accident).toMatchObject({
      driverId: ids.driver,
      truckId: ids.truck,
      trailerId: ids.trailer,
    });
    expect(bobtail.accident).toMatchObject({
      driverId: null,
      truckId: null,
      trailerId: null,
    });

    const snapshot = derived.accident.driverNameSnapshot;
    expect(snapshot).toBeTruthy();
    await owner.query(`UPDATE "Driver" SET name = 'Renamed Driver' WHERE id = $1`, [
      ids.driver,
    ]);
    const read = await withOrg(ids.org, (tx) =>
      readAccident(tx, ids.org, derived.accident.id)
    );
    expect(read?.driverNameSnapshot).toBe(snapshot);
    expect(read?.driverNameSnapshot).not.toBe("Renamed Driver");
  });

  it("requires a free-text driver snapshot for a recordable no-driver row", async () => {
    const refused = await withOrg(ids.org, (tx) =>
      createAccident(
        tx,
        ids.org,
        {
          ...base(),
          driverId: null,
          injuries: 1,
          driverCondition: "Hospitalized",
        },
        actor,
        true
      )
    );
    expect(refused).toMatchObject({
      ok: false,
      refusal: { code: "driver-name-required", status: 422 },
    });

    const created = await withOrg(ids.org, (tx) =>
      createAccident(
        tx,
        ids.org,
        {
          ...base(),
          driverId: null,
          driverNameSnapshot: "Unidentified driver (police report)",
          city: "Tulsa",
          state: "OK",
          injuries: 1,
          driverCondition: "Hospitalized",
        },
        actor,
        true
      )
    );
    expect(created).toMatchObject({
      ok: true,
      accident: {
        driverId: null,
        driverNameSnapshot: "Unidentified driver (police report)",
      },
    });

    await expect(
      insertAccidentRow(owner, {
        id: `${RUN}_invalid_recordable`,
        orgId: ids.org,
        accidentNumber: "ACC-2028-9999",
        driverId: null,
        driverNameSnapshot: null,
        city: "Tulsa",
        state: "OK",
        injuries: 1,
      })
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "Accident_recordable_driver_name_check",
    });

    const missingLocation = await withOrg(ids.org, (tx) =>
      createAccident(
        tx,
        ids.org,
        {
          ...base(),
          driverId: null,
          driverNameSnapshot: "Unidentified driver (police report)",
          injuries: 1,
          driverCondition: "Hospitalized",
        },
        actor,
        true
      )
    );
    expect(missingLocation).toMatchObject({
      ok: false,
      refusal: { code: "accident-location-required", status: 422 },
    });
  });
});
