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
import { createClaim, updateClaimFields } from "./claim";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `claimacc_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

describe.skipIf(!URL)("Claim accident attach writer seam", () => {
  let owner: pg.Client;
  let a: AccidentFixtureIds;
  let b: AccidentFixtureIds;
  let claimId = "";
  const alternateOrderId = `${RUN}_alternate_order`;
  const alternateLoadId = `${RUN}_alternate_load`;
  const alternateAccidentId = `${RUN}_alternate_accident`;
  const actor = (orgId: string) => ({
    session: {
      orgId,
      role: "admin",
      email: `${orgId}@example.test`,
      userId: `user_${orgId}`,
    },
    route: "test.claim.accident",
  });

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    a = await seedAccidentFixture(owner, `${RUN}_a`, {
      occurredOn: "2026-08-22",
    });
    b = await seedAccidentFixture(owner, `${RUN}_b`, {
      occurredOn: "2026-08-22",
    });
    await owner.query(
      `INSERT INTO "Order"
         (id,"orgId","externalOrderId","customerName","customerId",origin,destination,"updatedAt")
       VALUES ($1,$2,$3,'Alternate broker',$4,'Dallas, TX','Austin, TX',now())`,
      [alternateOrderId, a.org, `EXT-${RUN}-alternate`, a.customer]
    );
    await owner.query(
      `INSERT INTO "Load"
         (id,"orderId","orgId",origin,destination,"customerName","customerId",
          "driverId",status,"loadNumber","updatedAt")
       VALUES ($1,$2,$3,'Dallas, TX','Austin, TX','Alternate broker',$4,$5,
               'Pending',$6,now())`,
      [
        alternateLoadId,
        alternateOrderId,
        a.org,
        a.customer,
        a.driver,
        `L-${RUN}-alternate`,
      ]
    );
    await insertAccidentRow(owner, {
      id: alternateAccidentId,
      orgId: a.org,
      accidentNumber: "ACC-2026-0002",
      occurredOn: "2026-08-22",
      loadId: alternateLoadId,
    });
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [a.org, b.org]);
    await owner.end();
  });

  it("createClaim attaches a live same-tenant accident", async () => {
    const result = await withOrg(a.org, (tx) =>
      createClaim(
        tx,
        a.org,
        {
          requestId: randomUUID(),
          claimType: "CargoDamage",
          loadId: a.load,
          inspectionId: a.inspection,
          accidentId: a.accident,
          claimedAmountCents: 0,
        },
        actor(a.org)
      )
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.refusal.code);
    claimId = result.claim.id;
    expect(result.claim.accidentId).toBe(a.accident);
  });

  it("refuses create and PATCH across different same-tenant loads without inserting or version-bumping", async () => {
    const requestId = randomUUID();
    const created = await withOrg(a.org, (tx) =>
      createClaim(
        tx,
        a.org,
        {
          requestId,
          claimType: "Other",
          loadId: a.load,
          accidentId: alternateAccidentId,
          claimedAmountCents: 0,
        },
        actor(a.org)
      )
    );
    expect(created).toMatchObject({
      ok: false,
      refusal: {
        code: "accident-load-mismatch",
        status: 422,
        detail: {
          accidentLoadId: alternateLoadId,
          claimLoadId: a.load,
        },
      },
    });
    const inserted = await owner.query(
      `SELECT id FROM "Claim" WHERE "orgId" = $1 AND "createRequestId" = $2`,
      [a.org, requestId]
    );
    expect(inserted.rowCount).toBe(0);

    const updated = await withOrg(a.org, (tx) =>
      updateClaimFields(
        tx,
        a.org,
        claimId,
        0,
        { accidentId: alternateAccidentId },
        actor(a.org)
      )
    );
    expect(updated).toMatchObject({
      ok: false,
      refusal: {
        code: "accident-load-mismatch",
        status: 422,
      },
    });
    const unchanged = await owner.query<{
      accidentId: string;
      version: number;
    }>(`SELECT "accidentId",version FROM "Claim" WHERE id = $1`, [claimId]);
    expect(unchanged.rows[0]).toEqual({ accidentId: a.accident, version: 0 });
  });

  it("refuses a cross-tenant or archived accident before changing the claim", async () => {
    const foreign = await withOrg(a.org, (tx) =>
      updateClaimFields(
        tx,
        a.org,
        claimId,
        0,
        { accidentId: b.accident },
        actor(a.org)
      )
    );
    expect(foreign).toMatchObject({
      ok: false,
      refusal: { code: "accident-not-found", status: 404 },
    });
    await owner.query(
      `UPDATE "Accident" SET "archivedAt" = now() WHERE id = $1`,
      [a.accident]
    );
    const archived = await withOrg(a.org, (tx) =>
      createClaim(
        tx,
        a.org,
        {
          requestId: randomUUID(),
          claimType: "Other",
          accidentId: a.accident,
          claimedAmountCents: 0,
        },
        actor(a.org)
      )
    );
    expect(archived).toMatchObject({
      ok: false,
      refusal: { code: "accident-not-found", status: 404 },
    });
    const row = await owner.query<{ accidentId: string }>(
      `SELECT "accidentId" FROM "Claim" WHERE id = $1`,
      [claimId]
    );
    expect(row.rows[0].accidentId).toBe(a.accident);
  });
});
