import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { ctx as roadsideCtx, jsonRequest, seedDriver, seedOrg, seedTrailer, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * FLT-9 through the REAL routes on a seeded org: the org-level fleet-assets
 * switch (C-2, 403 before any write), an edit and its audit row, the strict
 * schema (archivedAt is 400), the LIVE unit-number conflict (the partial
 * unique index, C-1), retirement refused while a driver is still assigned
 * (C-18: the refusal names the driver), retire → archived edits refused →
 * restore, the list/summary/detail reads, and cross-org 404s.
 *
 * Falsified by (a) removing `requireFleetAssetWritesEnabledTx` from the PATCH
 * route → case (1) returns 200 → red; (b) dropping the drivers precondition
 * from retirementBlockers → case (5) archives → red; (c) replacing the
 * SAVEPOINT in updateUnit with a bare try/catch → case (4) 500s (aborted
 * transaction) → red.
 */
const URL = process.env.DATABASE_URL;
const RUN = `flt9-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
/** Unit numbers are capped at 32 chars (fleet-vocabulary unitNumberSchema), so
 *  the human handles carry a SHORT run tag; ids keep the full one. */
const TAG = randomUUID().slice(0, 6);
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const TRUCK = `trk-${RUN}`;
const TRUCK2 = `trk2-${RUN}`;
const TRAILER = `trl-${RUN}`;
const DRIVER = `drv-${RUN}`;
const { sessionRef } = vi.hoisted(() => ({
  sessionRef: { current: { orgId: "", role: "admin", email: "admin@example.com", userId: "u1" } },
}));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => sessionRef.current) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET as getUnit, PATCH as patchUnit } from "@/app/api/fleet/[kind]/[id]/route";
import { PATCH as patchArchive } from "@/app/api/fleet/[kind]/[id]/archive/route";
import { GET as getUnits } from "@/app/api/fleet/units/route";
import { GET as getSummary } from "@/app/api/fleet/summary/route";

const ctx = (kind: string, id: string) => ({ params: Promise.resolve({ kind, id }) });
const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };
void roadsideCtx;

describe.skipIf(!URL)("fleet workspace routes (FLT-9) against the live database", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `FLT9 ${RUN}`);
    await seedOrg(pool, ORG2, `FLT9 other ${RUN}`);
    await seedTruck(pool, ORG, TRUCK, `101-${TAG}`);
    await seedTruck(pool, ORG, TRUCK2, `102-${TAG}`);
    await seedTrailer(pool, ORG, TRAILER, `T1-${TAG}`);
    await seedDriver(pool, ORG, DRIVER, `Jane ${RUN}`);
    await pool.query(`UPDATE "Driver" SET "truckId" = $1 WHERE id = $2`, [TRUCK, DRIVER]);
    asOrg(ORG);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "OrgConfig" WHERE "orgId" = $1`, [ORG]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(1) with the org-level fleet-assets switch OFF (the default), an edit is 403 FLEET_ASSETS_DISABLED and nothing changes", async () => {
    const res = await patchUnit(jsonRequest(`/api/fleet/truck/${TRUCK}`, "PATCH", { make: "Peterbilt" }), ctx("truck", TRUCK));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("FLEET_ASSETS_DISABLED");
    const row = await pool.query(`SELECT make FROM "Truck" WHERE id = $1`, [TRUCK]);
    expect(row.rows[0].make).toBeNull();
    await pool.query(
      `INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`,
      [`cfg-${RUN}`, ORG]
    );
  });

  it("(2) an edit lands, returns the row, and writes an audit row with before/after", async () => {
    const res = await patchUnit(jsonRequest(`/api/fleet/truck/${TRUCK}`, "PATCH", { make: "Peterbilt", year: 2019, odometer: 120000 }), ctx("truck", TRUCK));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.unit).toMatchObject({ id: TRUCK, make: "Peterbilt", year: 2019, odometer: 120000 });
    const audit = await pool.query(`SELECT action, "entityId", changes FROM "AuditLog" WHERE "orgId" = $1 AND action = 'fleet.truck.update'`, [ORG]);
    expect(audit.rows).toHaveLength(1);
    expect(JSON.parse(audit.rows[0].changes)).toEqual({ before: { make: null, year: null, odometer: null }, after: { make: "Peterbilt", year: 2019, odometer: 120000 } });
  });

  it("(3) archivedAt is not a PATCH field — 400, never a silently dropped key", async () => {
    const res = await patchUnit(jsonRequest(`/api/fleet/truck/${TRUCK}`, "PATCH", { archivedAt: new Date().toISOString() }), ctx("truck", TRUCK));
    expect(res.status).toBe(400);
    const row = await pool.query(`SELECT "archivedAt" FROM "Truck" WHERE id = $1`, [TRUCK]);
    expect(row.rows[0].archivedAt).toBeNull();
  });

  it("(4) renaming to another LIVE unit's number is 409 unit-number-conflict and the transaction survives (SAVEPOINT, C-7)", async () => {
    const res = await patchUnit(jsonRequest(`/api/fleet/truck/${TRUCK2}`, "PATCH", { unitNumber: `101-${TAG}` }), ctx("truck", TRUCK2));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("unit-number-conflict");
    const row = await pool.query(`SELECT "unitNumber" FROM "Truck" WHERE id = $1`, [TRUCK2]);
    expect(row.rows[0].unitNumber).toBe(`102-${TAG}`);
  });

  it("(5) retirement is refused while a driver is assigned, and the refusal names them (C-18)", async () => {
    const res = await patchArchive(jsonRequest(`/api/fleet/truck/${TRUCK}/archive`, "PATCH", { archived: true }), ctx("truck", TRUCK));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "drivers-assigned", drivers: [{ id: DRIVER, name: `Jane ${RUN}` }] });
  });

  it("(6) retire → the archived unit is frozen (409 archived) and absent from the live list → restore", async () => {
    await pool.query(`UPDATE "Driver" SET "truckId" = NULL WHERE id = $1`, [DRIVER]);
    const retire = await patchArchive(jsonRequest(`/api/fleet/truck/${TRUCK}/archive`, "PATCH", { archived: true }), ctx("truck", TRUCK));
    expect(retire.status).toBe(200);
    expect((await retire.json()).unit.archivedAt).not.toBeNull();

    const edit = await patchUnit(jsonRequest(`/api/fleet/truck/${TRUCK}`, "PATCH", { make: "x" }), ctx("truck", TRUCK));
    expect(edit.status).toBe(409);
    expect((await edit.json()).error).toBe("archived");

    const live = await (await getUnits(jsonRequest("/api/fleet/units", "GET"))).json();
    expect(live.trucks.map((t: { id: string }) => t.id)).toEqual([TRUCK2]);
    const all = await (await getUnits(jsonRequest("/api/fleet/units?includeArchived=1", "GET"))).json();
    expect(all.trucks.map((t: { id: string }) => t.id).sort()).toEqual([TRUCK, TRUCK2].sort());

    const summary = await (await getSummary()).json();
    expect(summary).toMatchObject({ activeTrucks: 1, activeTrailers: 1, archived: 1, openDefects: 0 });

    const again = await patchArchive(jsonRequest(`/api/fleet/truck/${TRUCK}/archive`, "PATCH", { archived: true }), ctx("truck", TRUCK));
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("archived");

    const restore = await patchArchive(jsonRequest(`/api/fleet/truck/${TRUCK}/archive`, "PATCH", { archived: false }), ctx("truck", TRUCK));
    expect(restore.status).toBe(200);
    expect((await restore.json()).unit.archivedAt).toBeNull();
    const audits = await pool.query(`SELECT action FROM "AuditLog" WHERE "orgId" = $1 AND action IN ('fleet.truck.archive','fleet.truck.restore') ORDER BY action`, [ORG]);
    expect(audits.rows.map((r) => r.action)).toEqual(["fleet.truck.archive", "fleet.truck.restore"]);
  });

  it("(7) the detail read joins the assigned driver by NAME and reports zero defects/documents on a fresh unit", async () => {
    await pool.query(`UPDATE "Driver" SET "trailerId" = $1 WHERE id = $2`, [TRAILER, DRIVER]);
    const res = await getUnit(jsonRequest(`/api/fleet/trailer/${TRAILER}`, "GET"), ctx("trailer", TRAILER));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.kind).toBe("trailer");
    expect(body.unit).toMatchObject({ id: TRAILER, trailerType: "CarHauler", nominalVehicleCapacity: 9 });
    expect(body.derived).toEqual({ drivers: [{ id: DRIVER, name: `Jane ${RUN}` }], openDefects: 0 });
    expect(body.docs).toEqual({ due: 0, expired: 0 });
    expect(body.inspections).toEqual({ last30Days: 0, last: null, latestOdometer: null });
  });

  it("(8) a unit in another org is a 404 on read AND on write, byte-identical to an unknown id (C-6)", async () => {
    asOrg(ORG2);
    const read = await getUnit(jsonRequest(`/api/fleet/truck/${TRUCK}`, "GET"), ctx("truck", TRUCK));
    expect(read.status).toBe(404);
    await pool.query(
      `INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`,
      [`cfg2-${RUN}`, ORG2]
    );
    const write = await patchUnit(jsonRequest(`/api/fleet/truck/${TRUCK}`, "PATCH", { make: "steal" }), ctx("truck", TRUCK));
    expect(write.status).toBe(404);
    const unknown = await patchUnit(jsonRequest(`/api/fleet/truck/nope`, "PATCH", { make: "steal" }), ctx("truck", "nope"));
    expect(await write.json()).toEqual(await unknown.json());
    const row = await pool.query(`SELECT make FROM "Truck" WHERE id = $1`, [TRUCK]);
    expect(row.rows[0].make).toBe("Peterbilt");
    asOrg(ORG);
  });
});
