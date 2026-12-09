import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { jsonRequest, seedOrg, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * The IFTA worksheet through the REAL routes: DDL (RLS trio, the
 * (org, truck, quarter, jurisdiction) key, Restrict FK), enter → correct in
 * place (same row, audited before), the worksheet folding ledger gallons
 * (voided and DEF purchases excluded), role and cross-org refusals, delete.
 */
const URL = process.env.DATABASE_URL;
const RUN = `ifta-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const TAG = randomUUID().slice(0, 6);
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const T1 = `trk1-${RUN}`;
const T2 = `trk2-${RUN}`;
const Q = "2026-Q3";
const { sessionRef } = vi.hoisted(() => ({ sessionRef: { current: { orgId: "", role: "admin", email: "admin@example.com", userId: "u1" } } }));
vi.mock("@/lib/require-role", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireRole: vi.fn(async (roles: string[]) =>
      sessionRef.current.role === "owner" || roles.includes(sessionRef.current.role)
        ? sessionRef.current
        : NextResponse.json({ error: "Forbidden" }, { status: 403 })
    ),
  };
});
vi.mock("@/lib/observe", () => ({ captureError: vi.fn((e: unknown) => { console.error("[captureError]", e); }) }));

import { DELETE as deleteEntry, GET as listEntries, PUT as putEntry } from "@/app/api/fleet/ifta/entries/route";
import { GET as getWorksheet } from "@/app/api/fleet/ifta/worksheet/route";

const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };
const put = (body: unknown) => putEntry(jsonRequest("/api/fleet/ifta/entries", "PUT", body));
const worksheet = async () => (await getWorksheet(jsonRequest(`/api/fleet/ifta/worksheet?quarter=${Q}`, "GET"))).json();

describe.skipIf(!URL)("ifta worksheet against the live database", () => {
  let pool: pg.Pool;
  let entryId = "";
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `IFTA ${RUN}`);
    await seedOrg(pool, ORG2, `IFTA other ${RUN}`);
    await seedTruck(pool, ORG, T1, `301-${TAG}`);
    await seedTruck(pool, ORG, T2, `302-${TAG}`);
    // Ledger fixture (raw, outside src/ — the single-writer scan ignores tests): 100 gal TX diesel on T1,
    // 20 gal OK diesel on T2, a voided 500 gal TX row, a DEF row, and one purchase outside the quarter.
    const fuel = (id: string, truckId: string, on: string, j: string, product: string, gal: number, voided = false) => pool.query(
      `INSERT INTO "FuelTransaction" ("id","orgId","truckId","purchasedOn","jurisdiction","productType","gallonsThousandths","totalCents","voidedAt","voidReason","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`,
      [`${id}-${RUN}`, ORG, truckId, on, j, product, gal, 1000, voided ? new Date() : null, voided ? "fixture" : null]);
    await fuel("f1", T1, "2026-07-15", "TX", "Diesel", 100_000);
    await fuel("f2", T2, "2026-08-01", "OK", "Diesel", 20_000);
    await fuel("f3", T1, "2026-08-02", "TX", "Diesel", 500_000, true);
    await fuel("f4", T1, "2026-08-03", "TX", "DEF", 10_000);
    await fuel("f5", T1, "2026-10-01", "TX", "Diesel", 999_000);
    asOrg(ORG);
  });
  afterAll(async () => {
    for (const t of ["IftaMileageEntry", "FuelTransaction", "AuditLog"]) await pool.query(`DELETE FROM "${t}" WHERE "orgId" = $1`, [ORG]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(0) DDL: FORCE RLS + policy; the quarter key is unique; the truck FK is RESTRICT", async () => {
    const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')::int AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'IftaMileageEntry'`);
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, policies: 1 });
    const idx = await pool.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'IftaMileageEntry_orgId_truckId_quarter_jurisdiction_key'`);
    expect(idx.rows[0].indexdef).toMatch(/UNIQUE/);
    const fk = await pool.query<{ confdeltype: string }>(`SELECT confdeltype FROM pg_constraint WHERE conname = 'IftaMileageEntry_orgId_truckId_fkey'`);
    expect(fk.rows[0].confdeltype).toBe("r");
  });

  it("(1) enter miles, then correct the same (truck, quarter, jurisdiction) in place — one row, audited before", async () => {
    const first = await put({ truckId: T1, quarter: Q, jurisdiction: "tx", totalMiles: 1000, source: "ELD Q3" });
    expect(first.status).toBe(200);
    entryId = (await first.json()).entry.id;
    const second = await put({ truckId: T1, quarter: Q, jurisdiction: "TX", totalMiles: 1100 });
    expect(second.status).toBe(200);
    expect((await second.json()).entry).toMatchObject({ id: entryId, totalMiles: 1100, source: null });
    const rows = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "IftaMileageEntry" WHERE "orgId" = $1`, [ORG]);
    expect(rows.rows[0].n).toBe(1);
    // AuditLog.changes is a JSON STRING (audit.ts stringifies the masked blob).
    const audit = await pool.query<{ changes: string }>(`SELECT changes FROM "AuditLog" WHERE "orgId" = $1 AND action = 'ifta.miles.upsert' ORDER BY "createdAt"`, [ORG]);
    expect(audit.rows.map((r) => (JSON.parse(r.changes) as { before: { totalMiles: number | null } }).before.totalMiles)).toEqual([null, 1000]);
    expect((await put({ truckId: T1, quarter: Q, jurisdiction: "OK", totalMiles: 100 })).status).toBe(200);
    expect((await put({ truckId: T2, quarter: Q, jurisdiction: "OK", totalMiles: 200 })).status).toBe(200);
  });

  it("(2) GET lists the quarter with unit numbers, ordered by unit then jurisdiction", async () => {
    const res = await listEntries(jsonRequest(`/api/fleet/ifta/entries?quarter=${Q}`, "GET"));
    expect(res.status).toBe(200);
    const { items } = await res.json();
    expect(items.map((i: { truck: { unitNumber: string }; jurisdiction: string; totalMiles: number }) => [i.truck.unitNumber, i.jurisdiction, i.totalMiles])).toEqual([
      [`301-${TAG}`, "OK", 100], [`301-${TAG}`, "TX", 1100], [`302-${TAG}`, "OK", 200],
    ]);
    expect((await listEntries(jsonRequest("/api/fleet/ifta/entries?quarter=2026-Q4", "GET"))).status).toBe(200);
    expect((await (await listEntries(jsonRequest("/api/fleet/ifta/entries?quarter=2026-Q4", "GET"))).json()).items).toEqual([]);
  });

  it("(3) the worksheet folds live motor-fuel gallons from the ledger — voided, DEF and out-of-quarter rows excluded", async () => {
    const w = await worksheet();
    // miles 1400, motor fuel 120.000 gal → 11.67 MPG
    expect(w).toMatchObject({ quarter: Q, totalMiles: 1400, totalGallonsThousandths: 120_000, fleetMpgHundredths: 1167, trucksWithoutMiles: [], trucksWithoutFuel: [] });
    const by = Object.fromEntries(w.rows.map((r: { jurisdiction: string }) => [r.jurisdiction, r]));
    expect(by.TX).toMatchObject({ totalMiles: 1100, purchasedGallonsThousandths: 100_000, taxableGallonsThousandths: Math.round((1100 * 100_000) / 1167) });
    expect(by.TX.netGallonsThousandths).toBe(by.TX.taxableGallonsThousandths - 100_000);
    expect(by.OK).toMatchObject({ totalMiles: 300, purchasedGallonsThousandths: 20_000 });
    expect(w.trucks.map((t: { unitNumber: string }) => t.unitNumber)).toEqual([`301-${TAG}`, `302-${TAG}`]);
  });

  it("(4) C-2: readonly may read but not write; a truck from another org is 404; the other org sees nothing", async () => {
    asOrg(ORG, "readonly");
    expect((await listEntries(jsonRequest(`/api/fleet/ifta/entries?quarter=${Q}`, "GET"))).status).toBe(200);
    expect((await put({ truckId: T1, quarter: Q, jurisdiction: "NM", totalMiles: 5 })).status).toBe(403);
    expect((await deleteEntry(jsonRequest("/api/fleet/ifta/entries", "DELETE", { id: entryId }))).status).toBe(403);
    asOrg(ORG2);
    expect((await put({ truckId: T1, quarter: Q, jurisdiction: "NM", totalMiles: 5 })).status).toBe(404);
    expect((await deleteEntry(jsonRequest("/api/fleet/ifta/entries", "DELETE", { id: entryId }))).status).toBe(404);
    expect((await worksheet()).rows).toEqual([]);
    asOrg(ORG);
  });

  it("(5) delete removes the row and the worksheet reports the truck as missing miles", async () => {
    expect((await deleteEntry(jsonRequest("/api/fleet/ifta/entries", "DELETE", { id: entryId }))).status).toBe(200);
    await deleteEntry(jsonRequest("/api/fleet/ifta/entries", "DELETE", { id: (await (await listEntries(jsonRequest(`/api/fleet/ifta/entries?quarter=${Q}`, "GET"))).json()).items.find((i: { truckId: string }) => i.truckId === T1).id }));
    const w = await worksheet();
    expect(w.trucksWithoutMiles).toEqual([T1]);
    expect(w.totalMiles).toBe(200);
    expect((await deleteEntry(jsonRequest("/api/fleet/ifta/entries", "DELETE", { id: entryId }))).status).toBe(404);
  });
});
