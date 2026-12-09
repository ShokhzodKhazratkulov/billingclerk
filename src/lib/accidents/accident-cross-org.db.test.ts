import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { withOrg } from "@/lib/with-org";
import { readAccident } from "./read";
import { createAccident, updateAccident } from "./write";
import {
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../../tests/helpers/accident-db";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accxorg_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const actor = (orgId: string) => ({
  session: {
    orgId,
    role: "admin",
    email: `${orgId}@example.test`,
    userId: `user_${orgId}`,
  },
  route: "test.accident.cross-org",
});

describe.skipIf(!URL)("Accident app-layer tenant isolation", () => {
  let owner: pg.Client;
  let a: AccidentFixtureIds;
  let b: AccidentFixtureIds;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    a = await seedAccidentFixture(owner, `${RUN}_a`);
    b = await seedAccidentFixture(owner, `${RUN}_b`);
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [a.org, b.org]);
    await owner.end();
  });

  it("cannot create with another tenant's driver", async () => {
    const result = await withOrg(a.org, (tx) =>
      createAccident(
        tx,
        a.org,
        {
          requestId: randomUUID(),
          occurredOn: "2026-08-30",
          driverId: b.driver,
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
        actor(a.org),
        true
      )
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: { code: "driver-not-found", status: 404 },
    });
  });

  it("cannot move an existing entry to another tenant's load", async () => {
    const result = await withOrg(a.org, (tx) =>
      updateAccident(
        tx,
        a.org,
        a.accident,
        0,
        { loadId: b.load },
        actor(a.org),
        true
      )
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: { code: "load-not-found", status: 404 },
    });
  });

  it("a tenant-scoped reader cannot name another tenant's entry", async () => {
    await expect(
      withOrg(a.org, (tx) => readAccident(tx, a.org, b.accident))
    ).resolves.toBeNull();
  });
});
