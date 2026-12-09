import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * RLS BEHAVIOR proof for the PR 2.1 trip spine.
 *
 * `rls-ddl-trips.test.ts` proves the policies are DECLARED as written, from the
 * catalog. This file proves they FILTER, by driving the real NOBYPASSRLS app
 * role (`rls_app` — the role prod and CI's app server run as) at real rows in
 * two orgs. Same two-role convention as `rls-behavior.test.ts` and
 * `rls-behavior-fleet.test.ts`.
 *
 * Why the owner-role suites cannot cover this:
 *   - `rls-coverage.test.ts` runs as the DB owner, which BYPASSES RLS, so it can
 *     never observe filtering at all.
 *   - A policy with a correct USING and a missing WITH CHECK reads safely and
 *     writes wrongly: the org-A session cannot SEE org-B's trip but can still
 *     INSERT one attributed to org B. Test 3 catches exactly that.
 *
 * THE TEST THAT MATTERS MOST IS 6. PostgreSQL referential-integrity checks
 * ALWAYS run with row security disabled. RLS is therefore NOT a backstop against
 * a cross-tenant foreign key — the composite FK shape is. Test 6 drives that
 * from the app role to prove the structural defense holds in the one place
 * policy enforcement provably does not reach.
 *
 * GATING: both URLs, because this suite genuinely opens both connections. Skips
 * cleanly when RLS_APP_DATABASE_URL is unset so a DB-less or owner-only pipeline
 * is never blocked; CI's unit-test job bootstraps rls_app and sets it.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

// Unique per-run suffix so a crashed prior run's rows cannot collide with this
// run's fixtures, and parallel runs do not clobber each other.
const RUN = `trips_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const TRIP_A = `${RUN}_trip_a`;
const TRIP_B = `${RUN}_trip_b`;
const LOAD_A = `${RUN}_load_a`;
const LOAD_B = `${RUN}_load_b`;

const GUC = "app.current_org"; // the key withOrg() sets via set_config

/** Postgres SQLSTATE for foreign_key_violation. */
const FK_VIOLATION = "23503";
/** Postgres SQLSTATE for a WITH CHECK / policy refusal. */
const RLS_VIOLATION = "42501";

describe.skipIf(!APP_URL || !OWNER_URL)(
  "RLS behavior — trips are visible only to their own org",
  () => {
    let owner: pg.Client;
    let app: pg.Client;

    /** Point the app session at one org, the way withOrg() does. */
    const setOrg = (org: string) => app.query(`SELECT set_config($1, $2, false)`, [GUC, org]);

    beforeAll(async () => {
      owner = new pg.Client({ connectionString: OWNER_URL });
      app = new pg.Client({ connectionString: APP_URL });
      await owner.connect();
      await app.connect();

      // The owner bypasses RLS, so it can seed BOTH orgs regardless of any GUC.
      for (const [org, trip, load] of [
        [ORG_A, TRIP_A, LOAD_A],
        [ORG_B, TRIP_B, LOAD_B],
      ]) {
        await owner.query(
          `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$1,now(),now())`,
          [org]
        );
        await owner.query(
          `INSERT INTO "Trip" ("id","orgId","tripNumber","status","updatedAt")
           VALUES ($1,$2,$3,'Planning',now())`,
          [trip, org, trip]
        );
        await owner.query(
          `INSERT INTO "Load" ("id","orgId","origin","destination","customerName","updatedAt")
           VALUES ($1,$2,'A','B','Cust',now())`,
          [load, org]
        );
        await owner.query(
          `INSERT INTO "TripStop" ("id","orgId","tripId","sequence","name","updatedAt")
           VALUES ($1,$2,$3,1,'Stop',now())`,
          [`${trip}_stop`, org, trip]
        );
        // A second stop plus a vehicle and a membership, so test 8 can exercise
        // VehicleMovement behaviorally. Without these it is the ONE trip table
        // whose policy is proved only from the catalog.
        await owner.query(
          `INSERT INTO "TripStop" ("id","orgId","tripId","sequence","name","updatedAt")
           VALUES ($1,$2,$3,2,'Drop',now())`,
          [`${trip}_stop2`, org, trip]
        );
        await owner.query(
          `INSERT INTO "Order" ("id","orgId","customerName","origin","destination","updatedAt")
           VALUES ($1,$2,'Cust','A','B',now())`,
          [`${org}_order`, org]
        );
        await owner.query(
          `INSERT INTO "Vehicle" ("id","orgId","orderId","position","source","updatedAt")
           VALUES ($1,$2,$3,1,'manual',now())`,
          [`${org}_veh`, org, `${org}_order`]
        );
        // A DEDICATED load for the movement fixture. Reusing LOAD_A / LOAD_B
        // here would occupy TripLoad_active_load_key and make tests 6 and 8 fail
        // with 23505 before their real assertion ever ran.
        await owner.query(
          `INSERT INTO "Load" ("id","orgId","origin","destination","customerName","updatedAt")
           VALUES ($1,$2,'C','D','Cust',now())`,
          [`${org}_load_seed`, org]
        );
        await owner.query(
          `INSERT INTO "TripLoad" ("id","orgId","tripId","loadId","addedByUserId")
           VALUES ($1,$2,$3,$4,'seed')`,
          [`${org}_tl_seed`, org, trip, `${org}_load_seed`]
        );
        await owner.query(
          `INSERT INTO "VehicleMovement"
             ("id","orgId","tripId","tripLoadId","loadId","vehicleId","pickupStopId","deliveryStopId","updatedAt")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
          [
            `${org}_vm`,
            org,
            trip,
            `${org}_tl_seed`,
            // MUST match the membership's loadId — the 3-column tripLoad FK
            // exists precisely so these two cannot disagree.
            `${org}_load_seed`,
            `${org}_veh`,
            `${trip}_stop`,
            `${trip}_stop2`,
          ]
        );
      }
    });

    afterAll(async () => {
      // Organization cascades through every trip table.
      if (owner) {
        await owner
          .query(`DELETE FROM "Organization" WHERE "id" = ANY($1::text[])`, [[ORG_A, ORG_B]])
          .catch(() => {});
        await owner.end();
      }
      if (app) await app.end();
    });

    it("1. org A sees ONLY its own trip", async () => {
      await setOrg(ORG_A);
      const { rows } = await app.query<{ id: string }>(`SELECT "id" FROM "Trip"`);
      expect(rows.map((r) => r.id)).toEqual([TRIP_A]);
    });

    it("2. org B sees ONLY its own trip — the policy is not a one-way filter", async () => {
      await setOrg(ORG_B);
      const { rows } = await app.query<{ id: string }>(`SELECT "id" FROM "Trip"`);
      expect(rows.map((r) => r.id)).toEqual([TRIP_B]);
    });

    it("3. WITH CHECK: org A cannot INSERT a trip attributed to org B", async () => {
      await setOrg(ORG_A);
      let code: string | undefined;
      try {
        await app.query(
          `INSERT INTO "Trip" ("id","orgId","tripNumber","status","updatedAt")
           VALUES ($1,$2,$3,'Planning',now())`,
          [`${RUN}_smuggled`, ORG_B, `${RUN}_smuggled`]
        );
      } catch (e) {
        code = (e as { code?: string }).code;
      }
      // Without WITH CHECK this INSERT SUCCEEDS: the session cannot see org B's
      // rows but can still create one attributed to it.
      expect(code).toBe(RLS_VIOLATION);
    });

    it("4. org A cannot UPDATE its own trip across the tenant boundary", async () => {
      await setOrg(ORG_A);
      let code: string | undefined;
      try {
        await app.query(`UPDATE "Trip" SET "orgId" = $1 WHERE "id" = $2`, [ORG_B, TRIP_A]);
      } catch (e) {
        code = (e as { code?: string }).code;
      }
      expect(code).toBe(RLS_VIOLATION);

      // And the row is untouched.
      const { rows } = await owner.query<{ orgId: string }>(
        `SELECT "orgId" FROM "Trip" WHERE "id" = $1`,
        [TRIP_A]
      );
      expect(rows[0].orgId).toBe(ORG_A);
    });

    it("5. with NO GUC set, the app role sees ZERO trips rather than erroring", async () => {
      // C-1 instance 3. A bare query taken under RLS with no org set returns an
      // empty set, which reads as "no data" rather than "misconfigured". Pinned
      // so a future "helpful" default org in the policy fails loudly here.
      await app.query(`SELECT set_config($1, '', false)`, [GUC]);
      const { rows } = await app.query(`SELECT "id" FROM "Trip"`);
      expect(rows).toHaveLength(0);
      await setOrg(ORG_A); // restore for any later test
    });

    it("6. RI bypasses RLS — the COMPOSITE FK is what stops a cross-tenant child", async () => {
      // This is the case policy enforcement provably cannot cover: PostgreSQL
      // runs referential-integrity checks with row security DISABLED. Org B
      // attempts a membership on its OWN org id but pointing at org A's trip.
      // WITH CHECK is satisfied (orgId is B's own), so RLS lets it through —
      // only the (orgId, tripId) composite FK refuses, because no Trip row
      // exists with orgId = B and id = TRIP_A.
      await setOrg(ORG_B);
      let code: string | undefined;
      try {
        await app.query(
          `INSERT INTO "TripLoad" ("id","orgId","tripId","loadId","addedByUserId")
           VALUES ($1,$2,$3,$4,'test_user')`,
          [`${RUN}_tl_cross`, ORG_B, TRIP_A, LOAD_B]
        );
      } catch (e) {
        code = (e as { code?: string }).code;
      }
      // A SINGLE-COLUMN tripId FK would make this insert SUCCEED: the referenced
      // Trip row genuinely exists, RI does not apply the tenant policy, and org
      // B ends up owning a membership on org A's trip with no error anywhere.
      expect(code).toBe(FK_VIOLATION);
    });

    it("7. a stop is invisible across the boundary, and its trip cannot be borrowed", async () => {
      await setOrg(ORG_B);
      const { rows } = await app.query<{ id: string }>(`SELECT "id" FROM "TripStop" ORDER BY "sequence"`);
      // Both of org B's stops, and neither of org A's.
      expect(rows.map((r) => r.id)).toEqual([`${TRIP_B}_stop`, `${TRIP_B}_stop2`]);

      // Org B cannot attach a stop to org A's trip either — same structural
      // defense, different table.
      let code: string | undefined;
      try {
        await app.query(
          `INSERT INTO "TripStop" ("id","orgId","tripId","sequence","name","updatedAt")
           VALUES ($1,$2,$3,99,'Smuggled',now())`,
          [`${RUN}_stop_cross`, ORG_B, TRIP_A]
        );
      } catch (e) {
        code = (e as { code?: string }).code;
      }
      expect(code).toBe(FK_VIOLATION);
    });

    it("8. every trip table filters, not just Trip itself", async () => {
      // Seed one child row per table in each org as the owner, then confirm the
      // app role sees exactly its own. A policy missing from ONE child table is
      // the realistic failure — the migration writes five near-identical blocks.
      await owner.query(
        `INSERT INTO "TripLoad" ("id","orgId","tripId","loadId","addedByUserId")
         VALUES ($1,$2,$3,$4,'seed'), ($5,$6,$7,$8,'seed')`,
        [
          `${RUN}_tl_a`, ORG_A, TRIP_A, LOAD_A,
          `${RUN}_tl_b`, ORG_B, TRIP_B, LOAD_B,
        ]
      );
      await owner.query(
        `INSERT INTO "TripCommand" ("id","orgId","tripId","requestId","command","channel","actorUserId","payloadHash")
         VALUES ($1,$2,$3,$4,'create','web','u','h'), ($5,$6,$7,$8,'create','web','u','h')`,
        [
          `${RUN}_cmd_a`, ORG_A, TRIP_A, `${RUN}_req_a`,
          `${RUN}_cmd_b`, ORG_B, TRIP_B, `${RUN}_req_b`,
        ]
      );

      await setOrg(ORG_A);
      // VehicleMovement is seeded in beforeAll and included here deliberately:
      // without it, it is the ONE trip table whose policy is proved only from
      // the catalog and never exercised against a real NOBYPASSRLS session.
      for (const table of ["TripLoad", "TripCommand", "TripStop", "VehicleMovement"]) {
        const { rows } = await app.query<{ orgId: string }>(`SELECT "orgId" FROM "${table}"`);
        expect(
          [...new Set(rows.map((r) => r.orgId))],
          `${table} leaked across orgs`
        ).toEqual([ORG_A]);
        expect(rows.length, `${table} returned nothing — the assertion would pass vacuously`).toBeGreaterThan(0);
      }
    });
  }
);
