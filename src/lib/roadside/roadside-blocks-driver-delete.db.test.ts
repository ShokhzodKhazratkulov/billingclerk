import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { seedDriver, seedInspection, seedOrg, seedTrailer, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * C-28 / F-1 (ARCH-SPEC-tree2 §8.2): a roadside inspection is RETENTION. A
 * driver it names (as driver OR co-driver) cannot be deleted — through the
 * REAL DELETE /api/drivers handler, which maps the composite FK's RESTRICT
 * to the existing 409 whose text now NAMES roadside-inspection history
 * (§7.1). Truck/Trailer have no delete route, so their Restrict is asserted
 * at the DATABASE.
 *
 * Cases 3/4 are ORDER-INDEPENDENT by construction (coordinator fix round,
 * measured on a FRESH Neon prod fork, PostgreSQL 18.6: the first version
 * matched the constraint NAME inside the error MESSAGE, which is whichever
 * RI trigger fires first — creation-order dependent — and differed between
 * a docker DB built in one pass and prod's history). The unit under test is
 * referenced by NOTHING but one Level 5 (vehicle-only, no driver) roadside
 * row, so the roadside FK is the only trigger that CAN refuse; the
 * assertion reads pg's structured error fields (`constraint`, `table` —
 * measured on docker: table = the REFERENCING table "RoadsideInspection",
 * constraint = the roadside FK) rather than the message; and the
 * behavioural half proves the reference is the blocker: unlink the unit
 * from the inspection and the same DELETE succeeds.
 *
 * SQLSTATE BY POSTGRESQL MAJOR (C-66, D-2026-0830-1 — measured, both on
 * docker): a DELETE refused by an ON DELETE RESTRICT FK raises
 *   PG 16.15 → 23503 foreign_key_violation, message "violates foreign key
 *              constraint …", detail "… is still referenced from table …";
 *   PG 18.6  → 23001 restrict_violation, message "violates RESTRICT setting
 *              of foreign key constraint …", detail "… is referenced from
 *              table …".
 * Production is PG 18 (Neon); the gate container must be too. The code
 * assertion accepts BOTH so the receipt stays honest on either major; the
 * detail assertion uses the common substring.
 *
 * Falsified by (a) on the fork, re-creating the driver FK with ON DELETE
 * CASCADE → case 1 returns 200 and the inspection is gone → red; the same
 * on the truck FK → case 3's first DELETE succeeds → red; (b) reverting
 * drivers/route.ts:303 to the old text → the /roadside-inspection/i match
 * goes red.
 */
const URL = process.env.DATABASE_URL;
const RUN = `rbd-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const CODRIVER_ID = `drv2-${RUN}`;
const TRUCK_ID = `trk-${RUN}`;
const TRAILER_ID = `trl-${RUN}`;
const INSPECTION_ID = `insp-${RUN}`;
const INSPECTION2_ID = `insp2-${RUN}`;
/** Level 5, NO driver: its truck/trailer are referenced by this row ONLY. */
const UNIT_INSPECTION_ID = `insp-unit-${RUN}`;
const session = { orgId: ORG_ID, role: "admin", email: "admin@example.com", userId: `user-${RUN}` };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { DELETE } from "@/app/api/drivers/route";

const deleteRequest = (id: string) => new NextRequest(`http://local/api/drivers?id=${encodeURIComponent(id)}`, { method: "DELETE" });

describe.skipIf(!URL)("roadside inspection RESTRICTs driver/equipment deletion (C-28, §8.2)", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG_ID, `RBD ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER_ID, `Driver ${RUN}`);
    await seedDriver(pool, ORG_ID, CODRIVER_ID, `Co-driver ${RUN}`);
    await seedTruck(pool, ORG_ID, TRUCK_ID, `unit-${RUN}`);
    await seedTrailer(pool, ORG_ID, TRAILER_ID, `tr-${RUN}`);
    await seedInspection(pool, { id: INSPECTION_ID, orgId: ORG_ID, reportNumber: `R1-${RUN}`, driverId: DRIVER_ID });
    await seedInspection(pool, { id: INSPECTION2_ID, orgId: ORG_ID, reportNumber: `R2-${RUN}`, driverId: DRIVER_ID, coDriverId: CODRIVER_ID });
    // The fixture drivers carry NO truckId/trailerId (Driver.truck/trailer are
    // Restrict too, schema:1669) — the units below have exactly ONE referrer.
    await seedInspection(pool, { id: UNIT_INSPECTION_ID, orgId: ORG_ID, reportNumber: `R3-${RUN}`, level: 5, driverId: null, truckId: TRUCK_ID, trailerId: TRAILER_ID });
  });
  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await pool.end();
  });

  it("1. DELETE /api/drivers on the inspected driver → 409 naming roadside-inspection history; driver AND inspection still exist", async () => {
    const res = await DELETE(deleteRequest(DRIVER_ID));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/roadside-inspection/i);
    expect(body.error).toMatch(/set them Inactive instead/i);
    expect((await pool.query(`SELECT id FROM "Driver" WHERE id = $1`, [DRIVER_ID])).rowCount).toBe(1);
    expect((await pool.query(`SELECT id FROM "RoadsideInspection" WHERE id = $1`, [INSPECTION_ID])).rowCount).toBe(1);
  });

  it("2. a driver referenced ONLY as coDriverId gets the same 409", async () => {
    const res = await DELETE(deleteRequest(CODRIVER_ID));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/roadside-inspection/i);
    expect((await pool.query(`SELECT id FROM "Driver" WHERE id = $1`, [CODRIVER_ID])).rowCount).toBe(1);
  });

  /** 23503 foreign_key_violation (PG ≤ 16) or 23001 restrict_violation (PG 18) — see the header. */
  const RESTRICT_SQLSTATES = ["23503", "23001"];

  /** The refused delete's structured pg fields, or null when it succeeded. */
  async function refusedDelete(table: "Truck" | "Trailer", id: string): Promise<pg.DatabaseError | null> {
    return pool.query(`DELETE FROM "${table}" WHERE id = $1`, [id]).then(
      () => null,
      (e: unknown) => e as pg.DatabaseError
    );
  }

  it("3. raw DELETE FROM Truck: refused by the roadside FK (structured pg fields, not trigger order); unlink the inspection → the same DELETE succeeds", async () => {
    const referrers = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "RoadsideInspection" WHERE "truckId" = $1`, [TRUCK_ID]);
    expect(referrers.rows[0].n, "the truck must be referenced by exactly one roadside row and nothing else").toBe(1);
    const err = await refusedDelete("Truck", TRUCK_ID);
    expect(err, "the DELETE must be refused while the inspection references the truck").not.toBeNull();
    expect(RESTRICT_SQLSTATES, `code was ${err!.code}`).toContain(err!.code);
    expect(err!.constraint, `refusing constraint was ${err!.constraint} on table ${err!.table}`).toBe("RoadsideInspection_orgId_truckId_fkey");
    expect(err!.table).toBe("RoadsideInspection");
    expect(err!.detail).toMatch(/referenced from table "RoadsideInspection"/);
    expect((await pool.query(`SELECT id FROM "Truck" WHERE id = $1`, [TRUCK_ID])).rowCount).toBe(1);
    // Behavioural half: the roadside reference IS the blocker.
    await pool.query(`UPDATE "RoadsideInspection" SET "truckId" = NULL WHERE id = $1`, [UNIT_INSPECTION_ID]);
    await expect(pool.query(`DELETE FROM "Truck" WHERE id = $1`, [TRUCK_ID])).resolves.toMatchObject({ rowCount: 1 });
    expect((await pool.query(`SELECT id FROM "RoadsideInspection" WHERE id = $1`, [UNIT_INSPECTION_ID])).rowCount).toBe(1);
  });

  it("4. raw DELETE FROM Trailer: refused by the roadside FK; unlink → succeeds", async () => {
    const err = await refusedDelete("Trailer", TRAILER_ID);
    expect(err, "the DELETE must be refused while the inspection references the trailer").not.toBeNull();
    expect(RESTRICT_SQLSTATES, `code was ${err!.code}`).toContain(err!.code);
    expect(err!.constraint, `refusing constraint was ${err!.constraint} on table ${err!.table}`).toBe("RoadsideInspection_orgId_trailerId_fkey");
    expect(err!.table).toBe("RoadsideInspection");
    expect(err!.detail).toMatch(/referenced from table "RoadsideInspection"/);
    await pool.query(`UPDATE "RoadsideInspection" SET "trailerId" = NULL WHERE id = $1`, [UNIT_INSPECTION_ID]);
    await expect(pool.query(`DELETE FROM "Trailer" WHERE id = $1`, [TRAILER_ID])).resolves.toMatchObject({ rowCount: 1 });
  });
});
