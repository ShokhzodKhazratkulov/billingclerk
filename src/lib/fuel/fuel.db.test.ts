import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { jsonRequest, seedDriver, seedOrg, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * The fuel ledger through the REAL routes: DDL (RLS trio, partial unique on
 * the fingerprint, Restrict FKs), a manual purchase, the import (unit
 * resolution by number, fingerprint dedupe on re-import, unresolved rows
 * reported, nothing guessed), the per-unit summary (gallons, cents, average
 * price, MPG from the odometer span across receipts + a work order),
 * update/void refusals, and cross-org 404s.
 */
const URL = process.env.DATABASE_URL;
const RUN = `fuel-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const TAG = randomUUID().slice(0, 6);
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const TRUCK = `trk-${RUN}`;
const DRIVER = `drv-${RUN}`;
const { sessionRef } = vi.hoisted(() => ({ sessionRef: { current: { orgId: "", role: "admin", email: "admin@example.com", userId: "u1" } } }));
vi.mock("@/lib/require-role", async () => {
  const { NextResponse } = await import("next/server");
  // Mirrors the real requireRole: owner bypasses, anyone else must be in the list (C-2).
  return {
    requireRole: vi.fn(async (roles: string[]) =>
      sessionRef.current.role === "owner" || roles.includes(sessionRef.current.role)
        ? sessionRef.current
        : NextResponse.json({ error: "Forbidden" }, { status: 403 })
    ),
  };
});
vi.mock("@/lib/observe", () => ({ captureError: vi.fn((e: unknown) => { console.error("[captureError]", e); }) }));

import { GET as listFuel, POST as postFuel } from "@/app/api/fuel/route";
import { DELETE as voidFuel, PATCH as patchFuel } from "@/app/api/fuel/[id]/route";
import { POST as importFuel } from "@/app/api/fuel/import/route";
import { GET as unitSummary } from "@/app/api/fuel/units/[id]/summary/route";
import { POST as postOrder } from "@/app/api/maintenance/work-orders/route";
import { POST as postStatus } from "@/app/api/maintenance/work-orders/[id]/status/route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };
const month = new Date().toISOString().slice(0, 7);
const day = (d: number) => `${month}-${String(d).padStart(2, "0")}`;

describe.skipIf(!URL)("fuel ledger against the live database", () => {
  let pool: pg.Pool;
  let manualId = "";
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `Fuel ${RUN}`);
    await seedOrg(pool, ORG2, `Fuel other ${RUN}`);
    await pool.query(`INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`, [`cfg-${RUN}`, ORG]);
    await seedTruck(pool, ORG, TRUCK, `101-${TAG}`);
    await seedDriver(pool, ORG, DRIVER, `Jane ${TAG}`);
    asOrg(ORG);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "FuelTransaction" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "WorkOrderLine" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "WorkOrder" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "OrgConfig" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "AppConfig" WHERE key = $1`, [`workorder_seq:${ORG}`]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(0) DDL: FORCE RLS + policy; partial unique on the fingerprint; truck/driver FKs RESTRICT", async () => {
    const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')::int AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'FuelTransaction'`);
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, policies: 1 });
    const idx = await pool.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'FuelTransaction_orgId_importFingerprint_key'`);
    expect(idx.rows[0].indexdef).toMatch(/UNIQUE.*WHERE \("importFingerprint" IS NOT NULL\)/);
    const fk = await pool.query<{ conname: string; confdeltype: string }>(`SELECT conname, confdeltype FROM pg_constraint WHERE conname IN ('FuelTransaction_orgId_truckId_fkey','FuelTransaction_orgId_driverId_fkey')`);
    expect(fk.rows.every((r) => r.confdeltype === "r")).toBe(true);
  });

  it("(1) a manual purchase lands with integer thousandths/cents, source=manual, no fingerprint", async () => {
    const res = await postFuel(jsonRequest("/api/fuel", "POST", { truckId: TRUCK, driverId: DRIVER, purchasedOn: day(1), jurisdiction: "tx", gallonsThousandths: 100000, totalCents: 35000, odometer: 100000, vendorName: "Love's" }));
    expect(res.status).toBe(201);
    const { row } = await res.json();
    manualId = row.id;
    expect(row).toMatchObject({ jurisdiction: "TX", productType: "Diesel", source: "manual", importFingerprint: null, gallonsThousandths: 100000, totalCents: 35000 });
  });

  it("(2) import resolves units by number, skips duplicates on re-import, reports unresolved rows", async () => {
    const rows = [
      { rowNumber: 2, purchasedOn: day(3), gallonsThousandths: 120000, totalCents: 42000, jurisdiction: "NM", unitNumber: `101-${TAG}`, productType: "Diesel", odometer: 100800, receiptRef: "R-1" },
      { rowNumber: 3, purchasedOn: day(5), gallonsThousandths: 5000, totalCents: 2500, jurisdiction: "NM", unitNumber: `101-${TAG}`, productType: "DEF", receiptRef: "R-2" },
      { rowNumber: 4, purchasedOn: day(5), gallonsThousandths: 90000, totalCents: 31500, jurisdiction: "OK", unitNumber: "999-nope", productType: "Diesel" },
      { rowNumber: 5, purchasedOn: day(6), gallonsThousandths: 10000, totalCents: 3500, jurisdiction: "OK", unitNumber: `101-${TAG}`, productType: "Diesel", driverName: "Nobody Here" },
    ];
    const first = await importFuel(jsonRequest("/api/fuel/import", "POST", { fileName: "wex.csv", dateFormat: "MM/DD/YYYY", rows }));
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ inserted: 2, duplicates: 0, unresolved: [{ rowNumber: 4, unitNumber: "999-nope", reason: "unit-not-found" }, { rowNumber: 5, unitNumber: `101-${TAG}`, reason: "driver-not-found" }] });
    const again = await importFuel(jsonRequest("/api/fuel/import", "POST", { fileName: "wex.csv", dateFormat: "MM/DD/YYYY", rows: rows.slice(0, 2) }));
    expect(await again.json()).toEqual({ inserted: 0, duplicates: 2, unresolved: [] });
    const count = await pool.query(`SELECT count(*)::int AS n, count("importFingerprint")::int AS fp FROM "FuelTransaction" WHERE "orgId" = $1 AND "voidedAt" IS NULL`, [ORG]);
    expect(count.rows[0]).toEqual({ n: 3, fp: 2 });
  });

  it("(3) the unit summary: diesel gallons/cents only (DEF excluded), average price half-up, MPG from the odometer span incl. a work-order close", async () => {
    const created = await postOrder(jsonRequest("/api/maintenance/work-orders", "POST", { truckId: TRUCK, openedOn: day(7), summary: "PM" }));
    const orderId = (await created.json()).order.id;
    await postStatus(jsonRequest(`/api/maintenance/work-orders/${orderId}/status`, "POST", { action: "complete", completedOn: day(8), odometerAtClose: 101900 }), ctx(orderId));
    const res = await unitSummary(jsonRequest(`/api/fuel/units/${TRUCK}/summary?months=12`, "GET"), ctx(TRUCK));
    expect(res.status).toBe(200);
    const s = await res.json();
    expect(s).toMatchObject({ purchases: 2, gallonsThousandths: 220000, totalCents: 77000, milesSpan: 1900, readingsCount: 3 });
    expect(s.avgPricePerGallonCents).toBe(350); // 77000 cents / 220 gal = 350.0
    expect(s.mpgHundredths).toBe(864); // 1900 mi / 220 gal = 8.636 → 8.64
    expect(s.byMonth).toEqual([{ month, purchases: 2, gallonsThousandths: 220000, totalCents: 77000 }]);
  });

  it("(4) update, then void as accountant; a voided row refuses edits and leaves the summary", async () => {
    asOrg(ORG, "accountant");
    expect((await patchFuel(jsonRequest(`/api/fuel/${manualId}`, "PATCH", { vendorName: "Pilot", chargeback: true }), ctx(manualId))).status).toBe(200);
    const voided = await voidFuel(jsonRequest(`/api/fuel/${manualId}`, "DELETE", { reason: "Duplicate receipt" }), ctx(manualId));
    expect(voided.status).toBe(200);
    expect((await voided.json()).row.voidReason).toBe("Duplicate receipt");
    expect((await patchFuel(jsonRequest(`/api/fuel/${manualId}`, "PATCH", { vendorName: "x" }), ctx(manualId))).status).toBe(409);
    const live = await (await listFuel(jsonRequest("/api/fuel", "GET"))).json();
    expect(live.items.map((r: { id: string }) => r.id)).not.toContain(manualId);
    const all = await (await listFuel(jsonRequest("/api/fuel?includeVoided=1", "GET"))).json();
    expect(all.items).toHaveLength(3);
    const s = await (await unitSummary(jsonRequest(`/api/fuel/units/${TRUCK}/summary?months=12`, "GET"), ctx(TRUCK))).json();
    expect(s.purchases).toBe(1);
    asOrg(ORG);
  });

  it("(5) a dispatcher cannot void; another org sees nothing and cannot buy fuel for this truck (C-6)", async () => {
    asOrg(ORG, "dispatcher");
    const list = await (await listFuel(jsonRequest("/api/fuel?includeVoided=1", "GET"))).json();
    const target = list.items.find((r: { voidedAt: string | null }) => !r.voidedAt);
    expect((await voidFuel(jsonRequest(`/api/fuel/${target.id}`, "DELETE"), ctx(target.id))).status).toBe(403);
    asOrg(ORG2);
    expect((await (await listFuel(jsonRequest("/api/fuel", "GET"))).json()).items).toEqual([]);
    expect((await postFuel(jsonRequest("/api/fuel", "POST", { truckId: TRUCK, purchasedOn: day(1), jurisdiction: "TX", gallonsThousandths: 1000, totalCents: 350 }))).status).toBe(404);
    expect((await patchFuel(jsonRequest(`/api/fuel/${target.id}`, "PATCH", { vendorName: "x" }), ctx(target.id))).status).toBe(404);
    asOrg(ORG);
  });
});
