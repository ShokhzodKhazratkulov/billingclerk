import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { jsonRequest, seedDriver, seedOrg, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * The drug & alcohol register through the REAL routes: DDL (RLS trio, the
 * partial unique on open memberships, RESTRICT on Driver, the Pending ⇔
 * resultOn CHECK), enrol / double-enrol / remove, record → result → void,
 * the per-driver status (verdict, reasons, counts), read audit rows, role
 * refusals, and cross-org 404s.
 */
const URL = process.env.DATABASE_URL;
const RUN = `da-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const D1 = `drv1-${RUN}`;
const D2 = `drv2-${RUN}`;
const { sessionRef } = vi.hoisted(() => ({ sessionRef: { current: { orgId: "", role: "admin", email: "admin@example.com", userId: "u1" } } }));
vi.mock("@/lib/require-role", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireRole: vi.fn(async (roles: string[]) =>
      sessionRef.current.role === "owner" || roles.includes(sessionRef.current.role) ? sessionRef.current : NextResponse.json({ error: "Forbidden" }, { status: 403 })
    ),
  };
});
vi.mock("@/lib/observe", () => ({ captureError: vi.fn((e: unknown) => { console.error("[captureError]", e); }) }));

import { GET as listTests, POST as postTest } from "@/app/api/safety/drug-alcohol/tests/route";
import { DELETE as voidTest, GET as getTest, PATCH as patchTest } from "@/app/api/safety/drug-alcohol/tests/[id]/route";
import { GET as listPool, POST as enroll } from "@/app/api/safety/drug-alcohol/pool/route";
import { PATCH as patchPool } from "@/app/api/safety/drug-alcohol/pool/[id]/route";
import { GET as status } from "@/app/api/safety/drug-alcohol/status/route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };

describe.skipIf(!URL)("drug & alcohol register against the live database", () => {
  let pool: pg.Pool;
  let membershipId = "";
  let testId = "";
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `DA ${RUN}`);
    await seedOrg(pool, ORG2, `DA other ${RUN}`);
    await seedDriver(pool, ORG, D1, `Ann ${RUN.slice(-6)}`);
    await seedDriver(pool, ORG, D2, `Bob ${RUN.slice(-6)}`);
    asOrg(ORG);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "DrugAlcoholTest" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "DrugAlcoholPoolMembership" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, [ORG]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(0) DDL: FORCE RLS + policy on both tables; one OPEN membership per driver; Driver FK RESTRICT; Pending ⇔ resultOn", async () => {
    for (const table of ["DrugAlcoholTest", "DrugAlcoholPoolMembership"]) {
      const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')::int AS policies
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = $1`, [table]);
      expect(rls.rows[0], table).toEqual({ relrowsecurity: true, relforcerowsecurity: true, policies: 1 });
    }
    const idx = await pool.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'DrugAlcoholPoolMembership_open_key'`);
    expect(idx.rows[0].indexdef).toMatch(/UNIQUE.*WHERE \("removedOn" IS NULL\)/);
    const fk = await pool.query<{ confdeltype: string }>(`SELECT confdeltype FROM pg_constraint WHERE conname IN ('DrugAlcoholTest_orgId_driverId_fkey','DrugAlcoholPoolMembership_orgId_driverId_fkey')`);
    expect(fk.rows.map((r) => r.confdeltype)).toEqual(["r", "r"]);
    await expect(pool.query(`INSERT INTO "DrugAlcoholTest" ("id","orgId","driverId","testType","orderedOn","result","updatedAt") VALUES ($1,$2,$3,'Random',now(),'Negative',now())`, [`bad-${RUN}`, ORG, D1])).rejects.toThrow(/DrugAlcoholTest_result_date_check/);
  });

  it("(1) enrol Ann; enrolling her again is 409; Bob stays out; removal frees the slot", async () => {
    const res = await enroll(jsonRequest("/api/safety/drug-alcohol/pool", "POST", { driverId: D1, consortiumName: "DISA", enrolledOn: "2026-01-15" }));
    expect(res.status).toBe(201);
    membershipId = (await res.json()).membership.id;
    const again = await enroll(jsonRequest("/api/safety/drug-alcohol/pool", "POST", { driverId: D1, consortiumName: "Other", enrolledOn: "2026-02-01" }));
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("already-enrolled");
    expect((await enroll(jsonRequest("/api/safety/drug-alcohol/pool", "POST", { driverId: `nope-${RUN}`, consortiumName: "DISA", enrolledOn: "2026-01-15" }))).status).toBe(404);
    const list = await (await listPool(jsonRequest("/api/safety/drug-alcohol/pool", "GET"))).json();
    expect(list.items.map((m: { driverId: string }) => m.driverId)).toEqual([D1]);
  });

  it("(2) record a pre-employment test (Pending), post the result, then a random positive; a void tombstones it", async () => {
    const created = await postTest(jsonRequest("/api/safety/drug-alcohol/tests", "POST", { driverId: D1, testType: "PreEmployment", orderedOn: "2026-01-16", collectedOn: "2026-01-16", ccfNumber: "CCF-1" }));
    expect(created.status).toBe(201);
    testId = (await created.json()).test.id;
    // Pending → Negative needs a date: the writer refuses on the MERGED row, not the DB.
    expect((await patchTest(jsonRequest(`/api/safety/drug-alcohol/tests/${testId}`, "PATCH", { result: "Negative" }), ctx(testId))).status).toBe(422);
    expect((await patchTest(jsonRequest(`/api/safety/drug-alcohol/tests/${testId}`, "PATCH", { result: "Negative", resultOn: "2026-01-19" }), ctx(testId))).status).toBe(200);
    const read = await (await getTest(jsonRequest(`/api/safety/drug-alcohol/tests/${testId}`, "GET"), ctx(testId))).json();
    expect(read.test).toMatchObject({ result: "Negative", resultOn: "2026-01-19T00:00:00.000Z", driver: { id: D1 }, accident: null });
    const positive = await postTest(jsonRequest("/api/safety/drug-alcohol/tests", "POST", { driverId: D1, testType: "Random", substance: "Drug", orderedOn: "2026-05-02", result: "Positive", resultOn: "2026-05-06" }));
    expect(positive.status).toBe(201);
    const positiveId = (await positive.json()).test.id;
    const s1 = await (await status(jsonRequest("/api/safety/drug-alcohol/status", "GET"))).json();
    const ann = s1.drivers.find((d: { driverId: string }) => d.driverId === D1);
    expect(ann).toMatchObject({ verdict: "not-cleared", openViolation: true, enrolled: true, preEmployment: "on-file", lastRandomOn: "2026-05-06" });
    const voided = await voidTest(jsonRequest(`/api/safety/drug-alcohol/tests/${positiveId}`, "DELETE", { reason: "Lab mix-up, cancelled by MRO" }), ctx(positiveId));
    expect(voided.status).toBe(200);
    expect((await patchTest(jsonRequest(`/api/safety/drug-alcohol/tests/${positiveId}`, "PATCH", { notes: "x" }), ctx(positiveId))).status).toBe(409);
    const live = await (await listTests(jsonRequest("/api/safety/drug-alcohol/tests", "GET"))).json();
    expect(live.items.map((t: { id: string }) => t.id)).toEqual([testId]);
    const all = await (await listTests(jsonRequest("/api/safety/drug-alcohol/tests?includeVoided=1", "GET"))).json();
    expect(all.items).toHaveLength(2);
  });

  it("(3) status: Ann cleared apart from the Clearinghouse slot; Bob needs attention; counts add up", async () => {
    const s = await (await status(jsonRequest("/api/safety/drug-alcohol/status", "GET"))).json();
    const ann = s.drivers.find((d: { driverId: string }) => d.driverId === D1);
    const bob = s.drivers.find((d: { driverId: string }) => d.driverId === D2);
    expect(ann).toMatchObject({ verdict: "attention", openViolation: false, reasons: ["No Clearinghouse query on file"] });
    expect(bob).toMatchObject({ verdict: "attention", enrolled: false, preEmployment: "missing" });
    expect(bob.reasons).toEqual(["Not enrolled in a random testing pool", "No negative pre-employment test on record", "No Clearinghouse query on file"]);
    expect(s.counts).toEqual({ cleared: 0, attention: 2, notCleared: 0, enrolled: 1, pending: 0 });
  });

  it("(4) removal closes the membership, a second removal is 409, and every read left an audit row", async () => {
    expect((await patchPool(jsonRequest(`/api/safety/drug-alcohol/pool/${membershipId}`, "PATCH", { removedOn: "2026-06-30", removalReason: "Left the company" }), ctx(membershipId))).status).toBe(200);
    expect((await patchPool(jsonRequest(`/api/safety/drug-alcohol/pool/${membershipId}`, "PATCH", { removedOn: "2026-07-01" }), ctx(membershipId))).status).toBe(409);
    expect((await enroll(jsonRequest("/api/safety/drug-alcohol/pool", "POST", { driverId: D1, consortiumName: "DISA", enrolledOn: "2026-07-02" }))).status).toBe(201);
    const audit = await pool.query<{ action: string; n: number }>(`SELECT action, count(*)::int AS n FROM "AuditLog" WHERE "orgId" = $1 AND action LIKE 'drugAlcohol.%' GROUP BY action ORDER BY action`, [ORG]);
    const byAction = Object.fromEntries(audit.rows.map((r) => [r.action, r.n]));
    expect(byAction["drugAlcohol.tests.read"]).toBe(2);
    expect(byAction["drugAlcohol.status.read"]).toBe(2);
    expect(byAction["drugAlcohol.test.read"]).toBe(1);
    expect(byAction["drugAlcohol.pool.read"]).toBe(1);
    expect(byAction["drugAlcohol.test.create"]).toBe(2);
    expect(byAction["drugAlcohol.test.void"]).toBe(1);
    expect(byAction["drugAlcohol.pool.remove"]).toBe(1);
  });

  it("(5) a dispatcher is refused on every verb; another org sees nothing and 404s Ann's test (C-6)", async () => {
    asOrg(ORG, "dispatcher");
    expect((await listTests(jsonRequest("/api/safety/drug-alcohol/tests", "GET"))).status).toBe(403);
    expect((await status(jsonRequest("/api/safety/drug-alcohol/status", "GET"))).status).toBe(403);
    expect((await postTest(jsonRequest("/api/safety/drug-alcohol/tests", "POST", { driverId: D1, testType: "Random", orderedOn: "2026-08-01" }))).status).toBe(403);
    asOrg(ORG2);
    expect((await (await listTests(jsonRequest("/api/safety/drug-alcohol/tests", "GET"))).json()).items).toEqual([]);
    expect((await getTest(jsonRequest(`/api/safety/drug-alcohol/tests/${testId}`, "GET"), ctx(testId))).status).toBe(404);
    expect((await patchTest(jsonRequest(`/api/safety/drug-alcohol/tests/${testId}`, "PATCH", { notes: "x" }), ctx(testId))).status).toBe(404);
    expect((await postTest(jsonRequest("/api/safety/drug-alcohol/tests", "POST", { driverId: D1, testType: "Random", orderedOn: "2026-08-01" }))).status).toBe(404);
    asOrg(ORG);
  });
});
