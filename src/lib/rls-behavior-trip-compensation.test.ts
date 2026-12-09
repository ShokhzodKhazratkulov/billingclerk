import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `trip_comp_rls_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const TABLES = [
  "DriverCompensationPolicy",
  "TripCompensation",
  "TripCompensationLoad",
] as const;

describe.skipIf(!OWNER_URL || !APP_URL)("RLS behavior — Trip compensation", () => {
  let owner: pg.Client;
  let app: pg.Client;
  const setOrg = (orgId: string) =>
    app.query(`SELECT set_config('app.current_org', $1, false)`, [orgId]);

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: OWNER_URL });
    app = new pg.Client({ connectionString: APP_URL });
    await owner.connect();
    await app.connect();

    for (const orgId of [ORG_A, ORG_B]) {
      const driverId = `${orgId}_driver`;
      const tripId = `${orgId}_trip`;
      const loadId = `${orgId}_load`;
      const policyId = `${orgId}_policy`;
      const compensationId = `${orgId}_compensation`;
      await owner.query(
        `INSERT INTO "Organization" ("id","name","createdAt","updatedAt")
         VALUES ($1,$1,now(),now())`,
        [orgId]
      );
      await owner.query(
        `INSERT INTO "Driver" ("id","orgId","name","updatedAt") VALUES ($1,$2,'Driver',now())`,
        [driverId, orgId]
      );
      await owner.query(
        `INSERT INTO "Trip" ("id","orgId","tripNumber","status","driverId","updatedAt")
         VALUES ($1,$2,$1,'Completed',$3,now())`,
        [tripId, orgId, driverId]
      );
      await owner.query(
        `INSERT INTO "Load" ("id","orgId","origin","destination","customerName","updatedAt")
         VALUES ($1,$2,'A','B','Broker',now())`,
        [loadId, orgId]
      );
      await owner.query(
        `INSERT INTO "DriverCompensationPolicy"
           ("id","orgId","driverId","executionScope","basis","percentBps","effectiveFrom","updatedAt")
         VALUES ($1,$2,$3,'Trip','PercentGross',3000,now(),now())`,
        [policyId, orgId, driverId]
      );
      await owner.query(
        `INSERT INTO "TripCompensation"
           ("id","orgId","tripId","policyId","status","grossBasisCents","vehicleCount",
            "mileageBasisMiles","stopCount","driverPayCents","contributionCents",
            "calculationSnapshot","confirmedAt","updatedAt")
         VALUES ($1,$2,$3,$4,'Confirmed',100000,1,NULL,2,30000,70000,'{}',now(),now())`,
        [compensationId, orgId, tripId, policyId]
      );
      await owner.query(
        `INSERT INTO "TripCompensationLoad"
           ("id","orgId","tripCompensationId","loadId","allocatedGrossCentsAtConfirm")
         VALUES ($1,$2,$3,$4,100000)`,
        [`${orgId}_comp_load`, orgId, compensationId, loadId]
      );
    }
  });

  afterAll(async () => {
    if (owner) {
      await owner.query(`DELETE FROM "Organization" WHERE "id" = ANY($1::text[])`, [[ORG_A, ORG_B]])
        .catch(() => {});
      await owner.end();
    }
    if (app) await app.end();
  });

  it.each(TABLES)("%s exposes only the current organization", async (table) => {
    await setOrg(ORG_A);
    const result = await app.query<{ orgId: string }>(`SELECT "orgId" FROM "${table}"`);
    expect(result.rows.map((row) => row.orgId)).toEqual([ORG_A]);
  });

  it("returns zero rows without an organization GUC", async () => {
    await app.query(`SELECT set_config('app.current_org', '', false)`);
    for (const table of TABLES) {
      const result = await app.query(`SELECT "id" FROM "${table}"`);
      expect(result.rows, `${table} leaked without a GUC`).toHaveLength(0);
    }
  });

  it("WITH CHECK rejects a policy attributed to another organization", async () => {
    await setOrg(ORG_A);
    await expect(app.query(
      `INSERT INTO "DriverCompensationPolicy"
         ("id","orgId","driverId","executionScope","basis","effectiveFrom","updatedAt")
       VALUES ($1,$2,$3,'Trip','Manual',now(),now())`,
      [`${RUN}_smuggled`, ORG_B, `${ORG_B}_driver`]
    )).rejects.toMatchObject({ code: "42501" });
  });

  it("cross-tenant Trip references fail at the composite FK even when RLS accepts orgId", async () => {
    await setOrg(ORG_B);
    await expect(app.query(
      `INSERT INTO "TripCompensation"
         ("id","orgId","tripId","policyId","status","grossBasisCents","vehicleCount",
          "stopCount","driverPayCents","contributionCents","calculationSnapshot","confirmedAt","updatedAt")
       VALUES ($1,$2,$3,$4,'Confirmed',100,1,1,30,70,'{}',now(),now())`,
      [`${RUN}_cross_comp`, ORG_B, `${ORG_A}_trip`, `${ORG_B}_policy`]
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("cannot update another organization's compensation", async () => {
    await setOrg(ORG_A);
    const result = await app.query(
      `UPDATE "TripCompensation" SET "contributionCents" = 1 WHERE "id" = $1`,
      [`${ORG_B}_compensation`]
    );
    expect(result.rowCount).toBe(0);
  });
});
