import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * RLS BEHAVIOR proof for the Trip Operations PR 1 fleet tables — `Truck` and
 * `Trailer`.
 *
 * The companion `rls-ddl-fleet.test.ts` proves the policies are DECLARED as
 * written, from the catalog. This file proves they FILTER, by driving the real
 * NOBYPASSRLS app role (rls_app — the role prod and CI's app server run as) at
 * real rows in two orgs. Same two-role convention as `rls-behavior.test.ts`.
 *
 * Why both directions and both verbs are asserted here:
 *   - `rls-coverage.test.ts` runs as the DB owner, which BYPASSES RLS, so it can
 *     never observe filtering at all.
 *   - A policy with a correct USING and a missing WITH CHECK reads safely and
 *     writes wrongly: the org-A session cannot SEE org-B's truck but can still
 *     INSERT one attributed to org B. Test 3 is what catches that.
 *   - Defect class C-1, instance 3: a bare query taken under RLS with NO GUC set
 *     returns zero rows rather than erroring. Test 5 pins that behaviour so a
 *     future "helpful" default org in the policy would fail loudly.
 *
 * A new file rather than an append: rls-behavior.test.ts is 449 LOC and
 * rls-behavior-attention.test.ts is 557, against MAX_LOC = 600 in
 * scripts/check-loc.mjs. Neither has room.
 *
 * GATING: both URLs, because this suite genuinely opens both connections.
 * Skips cleanly when RLS_APP_DATABASE_URL is unset so a DB-less or owner-only
 * pipeline is never blocked; CI's unit-test job bootstraps rls_app and sets it.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

// Unique per-run suffix so a crashed prior run's leftover rows can't collide
// with this run's fixtures (and so parallel runs don't clobber each other).
const RUN = `fleet_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const TRUCK_A = `${RUN}_truck_a`;
const TRUCK_B = `${RUN}_truck_b`;
const TRAILER_A = `${RUN}_trailer_a`;
const TRAILER_B = `${RUN}_trailer_b`;

const GUC = "app.current_org"; // same key withOrg() sets via set_config

describe.skipIf(!APP_URL || !OWNER_URL)(
  "RLS behavior — fleet assets are visible only to their own org",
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

      // Owner bypasses RLS, so it can seed BOTH orgs regardless of any GUC.
      for (const [org, truck, trailer] of [
        [ORG_A, TRUCK_A, TRAILER_A],
        [ORG_B, TRUCK_B, TRAILER_B],
      ] as const) {
        await owner.query(
          `INSERT INTO "Organization" (id, name, "updatedAt") VALUES ($1, $2, now())`,
          [org, `RLS fleet ${org}`]
        );
        await owner.query(
          `INSERT INTO "Truck" (id, "orgId", "unitNumber", "updatedAt")
           VALUES ($1, $2, $3, now())`,
          [truck, org, `unit-${org}`]
        );
        await owner.query(
          `INSERT INTO "Trailer"
             (id, "orgId", "unitNumber", "trailerType", "nominalVehicleCapacity", "updatedAt")
           VALUES ($1, $2, $3, 'CarHauler', 9, now())`,
          [trailer, org, `tr-${org}`]
        );
      }
    });

    afterAll(async () => {
      // The orgId FK is ON DELETE CASCADE, so the assets go with the orgs.
      await owner?.query(`DELETE FROM "Organization" WHERE id = ANY($1)`, [[ORG_A, ORG_B]]);
      await owner?.end();
      await app?.end();
    });

    it("org A's session sees only org A's truck and trailer", async () => {
      await setOrg(ORG_A);

      const trucks = await app.query<{ id: string }>(`SELECT id FROM "Truck"`);
      expect(trucks.rows.map((r) => r.id)).toEqual([TRUCK_A]);

      const trailers = await app.query<{ id: string }>(`SELECT id FROM "Trailer"`);
      expect(trailers.rows.map((r) => r.id)).toEqual([TRAILER_A]);
    });

    it("org B's session sees only org B's truck and trailer", async () => {
      await setOrg(ORG_B);

      const trucks = await app.query<{ id: string }>(`SELECT id FROM "Truck"`);
      expect(trucks.rows.map((r) => r.id)).toEqual([TRUCK_B]);

      const trailers = await app.query<{ id: string }>(`SELECT id FROM "Trailer"`);
      expect(trailers.rows.map((r) => r.id)).toEqual([TRAILER_B]);
    });

    it("an explicit lookup of the other org's row returns nothing, not a filtered row", async () => {
      await setOrg(ORG_A);
      // Naming org B's id directly is the case a WHERE-clause-only mental model
      // gets wrong: the row is INVISIBLE, not merely absent from a list view.
      const truck = await app.query(`SELECT id FROM "Truck" WHERE id = $1`, [TRUCK_B]);
      expect(truck.rowCount).toBe(0);
      const trailer = await app.query(`SELECT id FROM "Trailer" WHERE id = $1`, [TRAILER_B]);
      expect(trailer.rowCount).toBe(0);
    });

    it("WITH CHECK rejects an INSERT attributed to another org", async () => {
      await setOrg(ORG_A);
      // Without WITH CHECK this INSERT SUCCEEDS and creates a row org A can
      // never see again — a silent cross-tenant write.
      await expect(
        app.query(
          `INSERT INTO "Truck" (id, "orgId", "unitNumber", "updatedAt")
           VALUES ($1, $2, $3, now())`,
          [`${RUN}_smuggled`, ORG_B, "smuggled"]
        )
      ).rejects.toMatchObject({ code: "42501" });

      await expect(
        app.query(
          `INSERT INTO "Trailer"
             (id, "orgId", "unitNumber", "trailerType", "nominalVehicleCapacity", "updatedAt")
           VALUES ($1, $2, $3, 'CarHauler', 9, now())`,
          [`${RUN}_smuggled_tr`, ORG_B, "smuggled-tr"]
        )
      ).rejects.toMatchObject({ code: "42501" });
    });

    it("an UPDATE aimed at the other org's row affects zero rows", async () => {
      await setOrg(ORG_A);
      // UPDATE is filtered by USING before WITH CHECK is ever consulted, so this
      // is a silent no-op rather than an error. Asserting rowCount 0 is what
      // distinguishes "isolated" from "wrote to the wrong tenant".
      const res = await app.query(`UPDATE "Trailer" SET "status" = 'OutOfService' WHERE id = $1`, [
        TRAILER_B,
      ]);
      expect(res.rowCount).toBe(0);

      // And confirm from the owner (which bypasses RLS) that org B's row is
      // untouched — the assertion the app role structurally cannot make.
      const check = await owner.query<{ status: string }>(
        `SELECT "status" FROM "Trailer" WHERE id = $1`,
        [TRAILER_B]
      );
      expect(check.rows[0].status).toBe("Active");
    });

    it("with NO org GUC set, both tables return zero rows", async () => {
      // C-1 instance 3: a bare query under RLS with no GUC sees nothing and does
      // not raise. Pinned deliberately — a policy rewritten to fall back to some
      // default org would leak here and pass every other test in this file.
      await app.query(`SELECT set_config($1, '', false)`, [GUC]);
      const trucks = await app.query(`SELECT id FROM "Truck"`);
      expect(trucks.rowCount).toBe(0);
      const trailers = await app.query(`SELECT id FROM "Trailer"`);
      expect(trailers.rowCount).toBe(0);
    });
  }
);
