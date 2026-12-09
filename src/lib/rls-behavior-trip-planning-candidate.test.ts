import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

const OWNER_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const RUN = `trip_candidate_rls_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const TRIP_A = `${RUN}_trip_a`;
const TRIP_B = `${RUN}_trip_b`;
const CANDIDATE_A = "10000000-0000-4000-8000-000000000001";
const CANDIDATE_B = "20000000-0000-4000-8000-000000000002";

function candidateValues(id: string, orgId: string, tripId: string) {
  return [
    id,
    orgId,
    tripId,
    `Candidate ${orgId}`,
    `pickup.${orgId}`,
    `delivery.${orgId}`,
  ];
}

describe.skipIf(!OWNER_URL || !APP_URL)("RLS behavior — Trip planning candidates", () => {
  let owner: pg.Client;
  let app: pg.Client;
  const setOrg = (orgId: string) =>
    app.query(`SELECT set_config('app.current_org', $1, false)`, [orgId]);

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: OWNER_URL });
    app = new pg.Client({ connectionString: APP_URL });
    await owner.connect();
    await app.connect();
    for (const [orgId, tripId, candidateId] of [
      [ORG_A, TRIP_A, CANDIDATE_A],
      [ORG_B, TRIP_B, CANDIDATE_B],
    ]) {
      await owner.query(
        `INSERT INTO "Organization" ("id","name","createdAt","updatedAt")
         VALUES ($1,$1,now(),now())`,
        [orgId]
      );
      await owner.query(
        `INSERT INTO "Trip" ("id","orgId","tripNumber","status","updatedAt")
         VALUES ($1,$2,$1,'Planning',now())`,
        [tripId, orgId]
      );
      await owner.query(
        `INSERT INTO "TripPlanningCandidate"
          ("id","orgId","tripId","label","pickupMapboxId","pickupName",
           "pickupLatitude","pickupLongitude","deliveryMapboxId","deliveryName",
           "deliveryLatitude","deliveryLongitude","capacityUnits","createdByUserId",
           "updatedByUserId","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$4,42,-83,$6,$4,41,-82,1,'seed','seed',now())`,
        candidateValues(candidateId, orgId, tripId)
      );
      await owner.query(
        `INSERT INTO "TripPlanningCandidateCommand"
          ("id","orgId","candidateId","requestId","command","payloadHash",
           "expectedVersion","versionAfter","result","actorUserId")
         VALUES ($1,$2,$3,$4,'create',$5,NULL,1,$6::jsonb,'seed')`,
        [
          `${orgId}_command`,
          orgId,
          candidateId,
          `${orgId}_request`,
          "a".repeat(64),
          JSON.stringify({
            candidateId,
            status: "Active",
            version: 1,
            tripId,
            effect: "created",
          }),
        ]
      );
    }
  });

  afterAll(async () => {
    if (owner) {
      await owner.query(`DELETE FROM "Organization" WHERE "id" = ANY($1::text[])`, [[ORG_A, ORG_B]])
        .catch(() => undefined);
      await owner.end();
    }
    if (app) await app.end();
  });

  it("shows candidate and append-only command rows only to the current org", async () => {
    await setOrg(ORG_A);
    const candidates = await app.query<{ orgId: string }>(
      `SELECT "orgId" FROM "TripPlanningCandidate"`
    );
    const commands = await app.query<{ orgId: string }>(
      `SELECT "orgId" FROM "TripPlanningCandidateCommand"`
    );
    expect(candidates.rows.map(({ orgId }) => orgId)).toEqual([ORG_A]);
    expect(commands.rows.map(({ orgId }) => orgId)).toEqual([ORG_A]);
  });

  it("returns no planning rows without an org GUC", async () => {
    await app.query(`SELECT set_config('app.current_org', '', false)`);
    for (const table of ["TripPlanningCandidate", "TripPlanningCandidateCommand"]) {
      const rows = await app.query(`SELECT "id" FROM "${table}"`);
      expect(rows.rows, `${table} leaked without tenant context`).toHaveLength(0);
    }
  });

  it("WITH CHECK refuses cross-org writes and the composite Trip FK refuses borrowed parents", async () => {
    await setOrg(ORG_A);
    await expect(app.query(
      `INSERT INTO "TripPlanningCandidate"
        ("id","orgId","tripId","label","pickupMapboxId","pickupName",
         "pickupLatitude","pickupLongitude","deliveryMapboxId","deliveryName",
         "deliveryLatitude","deliveryLongitude","capacityUnits","createdByUserId",
         "updatedByUserId","updatedAt")
       VALUES ('30000000-0000-4000-8000-000000000003',$1,$2,'Smuggled','p','P',42,-83,'d','D',41,-82,1,'u','u',now())`,
      [ORG_B, TRIP_B]
    )).rejects.toMatchObject({ code: "42501" });

    await setOrg(ORG_B);
    await expect(app.query(
      `INSERT INTO "TripPlanningCandidate"
        ("id","orgId","tripId","label","pickupMapboxId","pickupName",
         "pickupLatitude","pickupLongitude","deliveryMapboxId","deliveryName",
         "deliveryLatitude","deliveryLongitude","capacityUnits","createdByUserId",
         "updatedByUserId","updatedAt")
       VALUES ('40000000-0000-4000-8000-000000000004',$1,$2,'Borrowed','p','P',42,-83,'d','D',41,-82,1,'u','u',now())`,
      [ORG_B, TRIP_A]
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("has no hard-delete or command-rewrite authority for the app role", async () => {
    await setOrg(ORG_A);
    const deleted = await app.query(
      `DELETE FROM "TripPlanningCandidate" WHERE "id" = $1`,
      [CANDIDATE_A]
    );
    const rewritten = await app.query(
      `UPDATE "TripPlanningCandidateCommand" SET "actorUserId" = 'rewrite' WHERE "orgId" = $1`,
      [ORG_A]
    );
    expect(deleted.rowCount).toBe(0);
    expect(rewritten.rowCount).toBe(0);
  });
});
