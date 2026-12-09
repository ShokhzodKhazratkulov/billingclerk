import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * RLS BEHAVIOR proof (P3) — the companion to rls-coverage.test.ts. Coverage
 * proves the tenant_isolation policy DDL EXISTS on every orgId table; it runs as
 * the DB OWNER, which BYPASSES RLS, so it can never prove the policy actually
 * FILTERS. This test connects through the NON-BYPASS app role (rls_app,
 * NOBYPASSRLS — the role prod and CI's app server run as) and asserts that with
 * org-A's GUC set, org-B's rows are INVISIBLE, and vice-versa. That is the real
 * cross-tenant wall; the coverage test alone would stay green even if a policy
 * were written to match every row.
 *
 * Two connections, two roles, by design:
 *   - OWNER (DATABASE_URL): seeds/cleans fixtures — bypasses RLS so it can write
 *     rows for BOTH orgs regardless of any GUC.
 *   - APP (RLS_APP_DATABASE_URL): the SELECT-under-test — RLS is ENFORCED here.
 *
 * AppConfig is included even though it is a GLOBAL table (no orgId, no RLS): a
 * SELECT of the seeded global row through rls_app proves the role's table GRANT
 * is present. A missing GRANT on a new table is an audit gap the org-filtered
 * tables would not surface (they'd just return 0 rows and look "isolated").
 *
 * Skips cleanly when RLS_APP_DATABASE_URL is unset (mirrors rls-coverage's
 * skipIf) so a DB-less or owner-only pipeline is never blocked. CI's unit-test
 * job bootstraps rls_app and sets this URL so it runs there for real.
 *
 * The Needs Attention Phase 1 tables (NeedsAttentionItem, AttentionCommand,
 * AgentRun) are proved the same way in the sibling file
 * `rls-behavior-attention.test.ts` — split out only for the 600-LOC ceiling,
 * same two-role convention, same skipIf. Add new tenant tables to whichever
 * file has room; do not let either drift past the budget.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);

// Unique per-run suffix so a crashed prior run's leftover rows can't collide with
// this run's fixtures (and so parallel runs don't clobber each other).
const RUN = `rlsbehav_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const DRIVER_A = `${RUN}_drv_a`;
const DRIVER_B = `${RUN}_drv_b`;
const LOAD_A = `${RUN}_load_a`;
const LOAD_B = `${RUN}_load_b`;
const ORDER_A = `${RUN}_order_a`;
const ORDER_B = `${RUN}_order_b`;
const VEHICLE_A = `${RUN}_vehicle_a`;
const VEHICLE_B = `${RUN}_vehicle_b`;
const ORDER_FIN_A = `${RUN}_order_fin_a`;
const ORDER_FIN_B = `${RUN}_order_fin_b`;
const COMP_A = `${RUN}_comp_a`;
const COMP_B = `${RUN}_comp_b`;
const INSP_A = `${RUN}_insp_a`;
const INSP_B = `${RUN}_insp_b`;
const CHECKIN_A = `${RUN}_chk_a`;
const CHECKIN_B = `${RUN}_chk_b`;
const CUSTOMER_A = `${RUN}_customer_a`;
const CUSTOMER_B = `${RUN}_customer_b`;
const PAYER_ALIAS_A = `${RUN}_payer_alias_a`;
const PAYER_ALIAS_B = `${RUN}_payer_alias_b`;
const PAYER_KEY = `PAYER${RUN.replace(/[^a-zA-Z0-9]/g, "").toUpperCase()}`;
const CONFIG_KEY = `${RUN}_cfg`;

const GUC = "app.current_org"; // same key withOrg() sets via set_config

describe.skipIf(!APP_URL || !OWNER_URL)(
  "RLS behavior — rls_app sees only the GUC-scoped org's rows",
  () => {
    // Single connections (not pools): the GUC is per-connection, and we drive one
    // scoped SELECT at a time, so a stable single client keeps the session GUC
    // deterministic.
    const owner = new pg.Client({ connectionString: OWNER_URL });
    const app = new pg.Client({ connectionString: APP_URL });

    beforeAll(async () => {
      await owner.connect();
      await app.connect();

      // Seed two orgs with one row each in Driver + Load (org-filtered) via the
      // OWNER connection (bypasses RLS, so it can write both orgs). AppConfig is a
      // single global row (no orgId). updatedAt has no DB default (Prisma sets it),
      // so raw inserts supply it explicitly.
      for (const [org, drv, load, order, vehicle, orderFin, comp, insp, chk, customer, payerAlias] of [
        [ORG_A, DRIVER_A, LOAD_A, ORDER_A, VEHICLE_A, ORDER_FIN_A, COMP_A, INSP_A, CHECKIN_A, CUSTOMER_A, PAYER_ALIAS_A],
        [ORG_B, DRIVER_B, LOAD_B, ORDER_B, VEHICLE_B, ORDER_FIN_B, COMP_B, INSP_B, CHECKIN_B, CUSTOMER_B, PAYER_ALIAS_B],
      ]) {
        await owner.query(
          `INSERT INTO "Organization" (id, name, "updatedAt") VALUES ($1, $2, now())`,
          [org, `RLS behavior ${org}`]
        );
        await owner.query(
          `INSERT INTO "Driver" (id, name, "orgId", "updatedAt") VALUES ($1, $2, $3, now())`,
          [drv, `Driver ${org}`, org]
        );
        await owner.query(
          `INSERT INTO "Customer" (id, "orgId", name, "updatedAt") VALUES ($1, $2, $3, now())`,
          [customer, org, `Customer ${org}`]
        );
        await owner.query(
          `INSERT INTO "CustomerPayerAlias" (id, "orgId", "normalizedKey", "customerId", source)
           VALUES ($1, $2, $3, $4, 'seed')`,
          [payerAlias, org, PAYER_KEY, customer]
        );
        await owner.query(
          `INSERT INTO "Order"
             (id, "orgId", "externalOrderId", "customerName", origin, destination, "updatedAt")
           VALUES ($1, $2, $3, $4, 'LA', 'PHX', now())`,
          [order, org, `EXT-${org}`, `Cust ${org}`]
        );
        await owner.query(
          `INSERT INTO "Load"
             (id, "orderId", origin, destination, "customerName", "orgId", "updatedAt")
           VALUES ($1, $2, 'LA', 'PHX', $3, $4, now())`,
          [load, order, `Cust ${org}`, org]
        );
        await owner.query(
          `INSERT INTO "Vehicle"
             (id, "orgId", "orderId", "assignedLoadId", position, "rawVin", "normalizedVin", source, "updatedAt")
           VALUES ($1, $2, $3, $4, 1, '1HGCM82633A004352', '1HGCM82633A004352', 'manual', now())`,
          [vehicle, org, order, load]
        );
        await owner.query(
          `INSERT INTO "OrderFinancials"
             (id, "orgId", "orderId", "grossRate", "updatedAt")
           VALUES ($1, $2, $3, 10000, now())`,
          [orderFin, org, order]
        );
        await owner.query(
          `INSERT INTO "LoadCompensation"
             (id, "orgId", "orderId", "loadId", "allocatedGrossCents", "driverPayCents", "netProfitCents", "updatedAt")
           VALUES ($1, $2, $3, $4, 10000, 7000, 3000, now())`,
          [comp, org, order, load]
        );
        // eBOL v1: one inspection per org's load (status defaults to 'Draft').
        await owner.query(
          `INSERT INTO "LoadInspection" (id, "orgId", "loadId", "updatedAt") VALUES ($1, $2, $3, now())`,
          [insp, org, load]
        );
        // Driver TMA (S1): one GPS check-in per org's load (createdAt defaults now()).
        await owner.query(
          `INSERT INTO "LoadCheckin" (id, "orgId", "loadId", "driverId", lat, lng) VALUES ($1, $2, $3, $4, 34.05, -118.24)`,
          [chk, org, load, drv]
        );
      }
      await owner.query(
        `INSERT INTO "AppConfig" (id, key, value, "updatedAt") VALUES ($1, $2, 'v', now())`,
        [`${RUN}_appcfg`, CONFIG_KEY]
      );
    });

    afterAll(async () => {
      // Clean up via the OWNER connection (bypasses RLS → deletes both orgs' rows).
      // Load/Driver cascade from Organization, but delete children first to be
      // explicit and independent of cascade config; AppConfig is standalone.
      await owner.query(`DELETE FROM "LoadCheckin" WHERE id = ANY($1)`, [[CHECKIN_A, CHECKIN_B]]);
      await owner.query(`DELETE FROM "LoadInspection" WHERE id = ANY($1)`, [[INSP_A, INSP_B]]);
      await owner.query(`DELETE FROM "Vehicle" WHERE id = ANY($1)`, [[VEHICLE_A, VEHICLE_B]]);
      await owner.query(`DELETE FROM "OrderFinancials" WHERE id = ANY($1)`, [[ORDER_FIN_A, ORDER_FIN_B]]);
      await owner.query(`DELETE FROM "LoadCompensation" WHERE id = ANY($1)`, [[COMP_A, COMP_B]]);
      await owner.query(`DELETE FROM "Load" WHERE id = ANY($1)`, [[LOAD_A, LOAD_B]]);
      await owner.query(`DELETE FROM "Order" WHERE id = ANY($1)`, [[ORDER_A, ORDER_B]]);
      await owner.query(`DELETE FROM "Driver" WHERE id = ANY($1)`, [[DRIVER_A, DRIVER_B]]);
      await owner.query(`DELETE FROM "CustomerPayerAlias" WHERE id = ANY($1)`, [[PAYER_ALIAS_A, PAYER_ALIAS_B]]);
      await owner.query(`DELETE FROM "Customer" WHERE id = ANY($1)`, [[CUSTOMER_A, CUSTOMER_B]]);
      await owner.query(`DELETE FROM "Organization" WHERE id = ANY($1)`, [[ORG_A, ORG_B]]);
      await owner.query(`DELETE FROM "AppConfig" WHERE key = $1`, [CONFIG_KEY]);
      await owner.end();
      await app.end();
    });

    /** Scope the app connection's session to one org, exactly as withOrg does. */
    async function scopeTo(orgId: string) {
      // set_config(name, value, is_local=false): session-scoped here (no explicit
      // tx wrapping each assert). Parameterized — value never concatenated.
      await app.query(`SELECT set_config($1, $2, false)`, [GUC, orgId]);
    }

    it("Driver: rls_app scoped to org-A sees only org-A's driver", async () => {
      await scopeTo(ORG_A);
      const seen = await app.query<{ id: string; orgId: string }>(
        `SELECT id, "orgId" FROM "Driver" WHERE id = ANY($1) ORDER BY id`,
        [[DRIVER_A, DRIVER_B]]
      );
      expect(seen.rows.map((r) => r.id)).toEqual([DRIVER_A]);

      await scopeTo(ORG_B);
      const seenB = await app.query<{ id: string }>(
        `SELECT id FROM "Driver" WHERE id = ANY($1) ORDER BY id`,
        [[DRIVER_A, DRIVER_B]]
      );
      expect(seenB.rows.map((r) => r.id)).toEqual([DRIVER_B]);
    });

    it("Load: rls_app scoped to org-A sees only org-A's load", async () => {
      await scopeTo(ORG_A);
      const seen = await app.query<{ id: string }>(
        `SELECT id FROM "Load" WHERE id = ANY($1) ORDER BY id`,
        [[LOAD_A, LOAD_B]]
      );
      expect(seen.rows.map((r) => r.id)).toEqual([LOAD_A]);

      await scopeTo(ORG_B);
      const seenB = await app.query<{ id: string }>(
        `SELECT id FROM "Load" WHERE id = ANY($1) ORDER BY id`,
        [[LOAD_A, LOAD_B]]
      );
      expect(seenB.rows.map((r) => r.id)).toEqual([LOAD_B]);
    });

    it("LoadInspection: rls_app scoped to org-A sees only org-A's inspection (eBOL v1)", async () => {
      await scopeTo(ORG_A);
      const seen = await app.query<{ id: string }>(
        `SELECT id FROM "LoadInspection" WHERE id = ANY($1) ORDER BY id`,
        [[INSP_A, INSP_B]]
      );
      expect(seen.rows.map((r) => r.id)).toEqual([INSP_A]);

      await scopeTo(ORG_B);
      const seenB = await app.query<{ id: string }>(
        `SELECT id FROM "LoadInspection" WHERE id = ANY($1) ORDER BY id`,
        [[INSP_A, INSP_B]]
      );
      expect(seenB.rows.map((r) => r.id)).toEqual([INSP_B]);
    });

    it("LoadCheckin: rls_app scoped to org-A sees only org-A's check-in (Driver TMA S1)", async () => {
      await scopeTo(ORG_A);
      const seen = await app.query<{ id: string }>(
        `SELECT id FROM "LoadCheckin" WHERE id = ANY($1) ORDER BY id`,
        [[CHECKIN_A, CHECKIN_B]]
      );
      expect(seen.rows.map((r) => r.id)).toEqual([CHECKIN_A]);

      await scopeTo(ORG_B);
      const seenB = await app.query<{ id: string }>(
        `SELECT id FROM "LoadCheckin" WHERE id = ANY($1) ORDER BY id`,
        [[CHECKIN_A, CHECKIN_B]]
      );
      expect(seenB.rows.map((r) => r.id)).toEqual([CHECKIN_B]);
    });

    it("CustomerPayerAlias: rls_app sees only the scoped org and has table grants", async () => {
      await scopeTo(ORG_A);
      const seenA = await app.query<{ id: string }>(
        `SELECT id FROM "CustomerPayerAlias" WHERE id = ANY($1) ORDER BY id`,
        [[PAYER_ALIAS_A, PAYER_ALIAS_B]]
      );
      expect(seenA.rows.map((row) => row.id)).toEqual([PAYER_ALIAS_A]);

      await scopeTo(ORG_B);
      const seenB = await app.query<{ id: string }>(
        `SELECT id FROM "CustomerPayerAlias" WHERE id = ANY($1) ORDER BY id`,
        [[PAYER_ALIAS_A, PAYER_ALIAS_B]]
      );
      expect(seenB.rows.map((row) => row.id)).toEqual([PAYER_ALIAS_B]);
    });

    it("CustomerPayerAlias rejects a cross-org write and a cross-org customer target", async () => {
      await scopeTo(ORG_A);
      await expect(
        app.query(
          `INSERT INTO "CustomerPayerAlias" (id, "orgId", "normalizedKey", "customerId", source)
           VALUES ($1, $2, $3, $4, 'human')`,
          [`${RUN}_blocked_alias_rls`, ORG_B, `${PAYER_KEY}RLS`, CUSTOMER_B]
        )
      ).rejects.toThrow();

      await expect(
        owner.query(
          `INSERT INTO "CustomerPayerAlias" (id, "orgId", "normalizedKey", "customerId", source)
           VALUES ($1, $2, $3, $4, 'human')`,
          [`${RUN}_blocked_alias_fk`, ORG_A, `${PAYER_KEY}FK`, CUSTOMER_B]
        )
      ).rejects.toThrow();
    });

    it("P6 tables: rls_app sees only the scoped org and has table grants", async () => {
      const cases = [
        ["Order", ORDER_A, ORDER_B],
        ["Vehicle", VEHICLE_A, VEHICLE_B],
        ["OrderFinancials", ORDER_FIN_A, ORDER_FIN_B],
        ["LoadCompensation", COMP_A, COMP_B],
      ] as const;

      for (const [table, idA, idB] of cases) {
        await scopeTo(ORG_A);
        const seenA = await app.query<{ id: string }>(
          `SELECT id FROM "${table}" WHERE id = ANY($1) ORDER BY id`,
          [[idA, idB]]
        );
        expect(seenA.rows.map((row) => row.id), table).toEqual([idA]);

        await scopeTo(ORG_B);
        const seenB = await app.query<{ id: string }>(
          `SELECT id FROM "${table}" WHERE id = ANY($1) ORDER BY id`,
          [[idA, idB]]
        );
        expect(seenB.rows.map((row) => row.id), table).toEqual([idB]);
      }
    });

    it("P6 RLS rejects a direct cross-org insert", async () => {
      await scopeTo(ORG_A);
      await expect(
        app.query(
          `INSERT INTO "Order" (id, "orgId", "customerName", origin, destination, "updatedAt")
           VALUES ($1, $2, 'blocked', 'A', 'B', now())`,
          [`${RUN}_blocked_order`, ORG_B]
        )
      ).rejects.toThrow();
    });

    it("P6 composite foreign keys reject cross-org and cross-Order links", async () => {
      await expect(
        owner.query(`UPDATE "Load" SET "orderId" = $1 WHERE id = $2`, [ORDER_A, LOAD_B])
      ).rejects.toThrow();

      await expect(
        owner.query(
          `INSERT INTO "Vehicle"
             (id, "orgId", "orderId", "assignedLoadId", position, source, "updatedAt")
           VALUES ($1, $2, $3, $4, 2, 'manual', now())`,
          [`${RUN}_blocked_vehicle`, ORG_A, ORDER_A, LOAD_B]
        )
      ).rejects.toThrow();
    });

    it("P6 database constraints reject duplicate identities, invalid VINs/states, and broken cents", async () => {
      await expect(
        owner.query(
          `INSERT INTO "Order"
             (id, "orgId", "externalOrderId", "customerName", origin, destination, "updatedAt")
           VALUES ($1, $2, $3, 'duplicate', 'A', 'B', now())`,
          [`${RUN}_duplicate_order`, ORG_A, `EXT-${ORG_A}`]
        )
      ).rejects.toThrow();

      await expect(
        owner.query(
          `INSERT INTO "Vehicle"
             (id, "orgId", "orderId", position, source, "updatedAt")
           VALUES ($1, $2, $3, 1, 'manual', now())`,
          [`${RUN}_duplicate_position`, ORG_A, ORDER_A]
        )
      ).rejects.toThrow();

      await expect(
        owner.query(
          `INSERT INTO "Vehicle"
             (id, "orgId", "orderId", position, "rawVin", "normalizedVin", source, "updatedAt")
           VALUES ($1, $2, $3, 2, 'NOT-A-VIN', 'NOT-A-VIN', 'manual', now())`,
          [`${RUN}_invalid_vin`, ORG_A, ORDER_A]
        )
      ).rejects.toThrow();

      await expect(
        owner.query(
          `INSERT INTO "Vehicle"
             (id, "orgId", "orderId", position, "rawVin", "normalizedVin", source, "updatedAt")
           VALUES ($1, $2, $3, 2, '1HGCM82633A004352', '1HGCM82633A004352', 'manual', now())`,
          [`${RUN}_duplicate_vin`, ORG_A, ORDER_A]
        )
      ).rejects.toThrow();

      await expect(
        owner.query(`UPDATE "LoadCompensation" SET "netProfitCents" = 2999 WHERE id = $1`, [
          COMP_A,
        ])
      ).rejects.toThrow();

      await expect(
        owner.query(`UPDATE "OrderFinancials" SET "grossRate" = -1 WHERE id = $1`, [ORDER_FIN_A])
      ).rejects.toThrow();

      await expect(
        owner.query(`UPDATE "LoadCompensation" SET "allocationStatus" = 'Invalid' WHERE id = $1`, [
          COMP_A,
        ])
      ).rejects.toThrow();

      await expect(
        owner.query(
          `INSERT INTO "Vehicle"
             (id, "orgId", "orderId", position, "rawVin", "normalizedVin", source, "updatedAt")
           VALUES ($1, $2, $3, 2, '1HGCM82633A004352', '2C3KA53G76H123456', 'manual', now())`,
          [`${RUN}_mismatched_vin`, ORG_A, ORDER_A]
        )
      ).rejects.toThrow();
    });

    it("cross-org invisibility: an unset GUC (deny-by-default) sees zero tenant rows", async () => {
      // Reset the GUC to empty — the fail-closed floor: no scope → 0 rows, never
      // a leak. current_setting(..., true) returns '' which matches no orgId.
      await app.query(`SELECT set_config($1, '', false)`, [GUC]);
      const drivers = await app.query(
        `SELECT id FROM "Driver" WHERE id = ANY($1)`,
        [[DRIVER_A, DRIVER_B]]
      );
      const loads = await app.query(`SELECT id FROM "Load" WHERE id = ANY($1)`, [
        [LOAD_A, LOAD_B],
      ]);
      const orders = await app.query(`SELECT id FROM "Order" WHERE id = ANY($1)`, [
        [ORDER_A, ORDER_B],
      ]);
      const payerAliases = await app.query(
        `SELECT id FROM "CustomerPayerAlias" WHERE id = ANY($1)`,
        [[PAYER_ALIAS_A, PAYER_ALIAS_B]]
      );
      expect(drivers.rows).toEqual([]);
      expect(loads.rows).toEqual([]);
      expect(orders.rows).toEqual([]);
      expect(payerAliases.rows).toEqual([]);
    });

    it("AppConfig: rls_app can SELECT the global row (table GRANT present, not org-filtered)", async () => {
      // Global table (no orgId, no RLS). Visible under ANY GUC scope — this proves
      // rls_app's SELECT GRANT on the table, an audit gap the org-filtered tables
      // cannot surface (a missing GRANT there looks identical to "isolated").
      await scopeTo(ORG_A);
      const cfg = await app.query<{ key: string }>(
        `SELECT key FROM "AppConfig" WHERE key = $1`,
        [CONFIG_KEY]
      );
      expect(cfg.rows.map((r) => r.key)).toEqual([CONFIG_KEY]);
    });

    it("Gmail push bootstrap: exact resolver is executable but key/route tables are private", async () => {
      for (const table of ["GmailPushRoutingKey", "GmailPushRoute"]) {
        await expect(
          app.query(`SELECT * FROM "${table}" LIMIT 1`)
        ).rejects.toMatchObject({ code: "42501" });
      }

      const resolved = await app.query(
        `SELECT "orgId", "connectionId"
         FROM public.resolve_gmail_push_route($1)`,
        [`no-match-${RUN}@example.invalid`]
      );
      expect(resolved.rows).toEqual([]);
    });
  }
);
