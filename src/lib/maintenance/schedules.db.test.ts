import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { jsonRequest, seedOrg, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * FLT-4′ through the REAL routes: the RLS trio + column-list SET NULL on
 * lastWorkOrderId, create → derived status from the typed odometer, the
 * partial unique (one ACTIVE schedule per unit+service → 409; retire frees
 * it), a completed work order naming the service advances the baseline and
 * its reading becomes the newest, mark serviced by hand, the fleet strip /
 * list folds, and cross-org 404s.
 *
 * Falsified by (a) removing advanceSchedulesForWorkOrder from `complete` →
 * case (4) baseline stays at the typed date → red; (b) dropping the WHERE
 * from the partial unique → case (2)'s retire-then-recreate 409s → red.
 */
const URL = process.env.DATABASE_URL;
const RUN = `pm-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const TAG = randomUUID().slice(0, 6);
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const TRUCK = `trk-${RUN}`;
const { sessionRef } = vi.hoisted(() => ({ sessionRef: { current: { orgId: "", role: "admin", email: "admin@example.com", userId: "u1" } } }));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => sessionRef.current) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn((e: unknown) => { console.error("[captureError]", e); }) }));

import { GET as listSchedules, POST as postSchedule } from "@/app/api/maintenance/schedules/route";
import { PATCH as patchSchedule } from "@/app/api/maintenance/schedules/[id]/route";
import { POST as postService } from "@/app/api/maintenance/schedules/[id]/service/route";
import { POST as postOrder } from "@/app/api/maintenance/work-orders/route";
import { POST as postStatus } from "@/app/api/maintenance/work-orders/[id]/status/route";
import { GET as getSummary } from "@/app/api/fleet/summary/route";
import { GET as getUnits } from "@/app/api/fleet/units/route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };
const today = () => new Date().toISOString().slice(0, 10);

describe.skipIf(!URL)("preventive maintenance (FLT-4′) against the live database", () => {
  let pool: pg.Pool;
  let scheduleId = "";

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `PM ${RUN}`);
    await seedOrg(pool, ORG2, `PM other ${RUN}`);
    for (const [cfg, org] of [[`cfg-${RUN}`, ORG], [`cfg2-${RUN}`, ORG2]]) {
      await pool.query(`INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`, [cfg, org]);
    }
    await seedTruck(pool, ORG, TRUCK, `101-${TAG}`);
    await pool.query(`UPDATE "Truck" SET odometer = 100000 WHERE id = $1`, [TRUCK]);
    asOrg(ORG);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "MaintenanceSchedule" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "WorkOrderLine" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "WorkOrder" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "AuditLog" WHERE "orgId" IN ($1, $2)`, [ORG, ORG2]);
    await pool.query(`DELETE FROM "OrgConfig" WHERE "orgId" IN ($1, $2)`, [ORG, ORG2]);
    await pool.query(`DELETE FROM "AppConfig" WHERE key = $1`, [`workorder_seq:${ORG}`]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(0) DDL: FORCE RLS + tenant_isolation; lastWorkOrderId is column-list SET NULL; the unit FKs RESTRICT", async () => {
    const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')::int AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'MaintenanceSchedule'`
    );
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, policies: 1 });
    const fk = await pool.query<{ conname: string; confdeltype: string; confdelsetcols: number[] }>(
      `SELECT conname, confdeltype, confdelsetcols FROM pg_constraint WHERE conname IN ('MaintenanceSchedule_orgId_lastWorkOrderId_fkey','MaintenanceSchedule_orgId_truckId_fkey') ORDER BY conname`
    );
    expect(fk.rows[0]).toMatchObject({ conname: "MaintenanceSchedule_orgId_lastWorkOrderId_fkey", confdeltype: "n" });
    expect(fk.rows[0].confdelsetcols).toHaveLength(1);
    expect(fk.rows[1]).toMatchObject({ conname: "MaintenanceSchedule_orgId_truckId_fkey", confdeltype: "r" });
  });

  it("(1) create an oil-change schedule with a baseline → derived status from the truck's typed odometer (unknown → ok)", async () => {
    const res = await postSchedule(jsonRequest("/api/maintenance/schedules", "POST", { truckId: TRUCK, serviceKey: "pm.oil-change", intervalMiles: 25000, intervalDays: 180, lastServiceOn: "2026-08-01", lastServiceOdometer: 90000 }));
    expect(res.status).toBe(201);
    scheduleId = (await res.json()).schedule.id;
    const list = await (await listSchedules(jsonRequest(`/api/maintenance/schedules?truckId=${TRUCK}`, "GET"))).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0].status).toMatchObject({ state: "ok", dueAtMiles: 115000, milesRemaining: 15000, reading: { miles: 100000, source: "typed" } });
    expect(list.items[0].status.dueOn).toBe("2027-01-28");
    const noBaseline = await postSchedule(jsonRequest("/api/maintenance/schedules", "POST", { truckId: TRUCK, serviceKey: "pm.dot-annual", intervalDays: 365 }));
    expect(noBaseline.status).toBe(201);
    const all = await (await listSchedules(jsonRequest(`/api/maintenance/schedules?truckId=${TRUCK}`, "GET"))).json();
    expect(all.items.find((s: { serviceKey: string }) => s.serviceKey === "pm.dot-annual").status.state).toBe("unknown");
  });

  it("(2) one ACTIVE schedule per unit+service: a duplicate is 409; retiring frees the slot (partial unique, C-1)", async () => {
    const dup = await postSchedule(jsonRequest("/api/maintenance/schedules", "POST", { truckId: TRUCK, serviceKey: "pm.oil-change", intervalMiles: 10000 }));
    expect(dup.status).toBe(409);
    expect((await dup.json()).error).toBe("schedule-exists");
    const other = await postSchedule(jsonRequest("/api/maintenance/schedules", "POST", { truckId: TRUCK, serviceKey: "tires.rotate", intervalMiles: 25000, lastServiceOdometer: 99500 }));
    const otherId = (await other.json()).schedule.id;
    expect((await patchSchedule(jsonRequest(`/api/maintenance/schedules/${otherId}`, "PATCH", { active: false }), ctx(otherId))).status).toBe(200);
    const again = await postSchedule(jsonRequest("/api/maintenance/schedules", "POST", { truckId: TRUCK, serviceKey: "tires.rotate", intervalMiles: 25000, lastServiceOdometer: 99500 }));
    expect(again.status).toBe(201);
  });

  it("(3) the /fleet strip and list fold the same derivation: tires.rotate at 99,500 + 25,000 vs 100,000 typed is ok; make it due soon", async () => {
    await pool.query(`UPDATE "Truck" SET odometer = 124000 WHERE id = $1`, [TRUCK]);
    const summary = await (await getSummary()).json();
    // oil-change due at 115,000 → overdue by 9,000; tires.rotate due at 124,500 → due soon (500 left)
    expect(summary).toMatchObject({ maintenanceOverdue: 1, maintenanceDueSoon: 1 });
    const units = await (await getUnits(jsonRequest("/api/fleet/units", "GET"))).json();
    expect(units.trucks.find((t: { id: string }) => t.id === TRUCK).maintenance).toEqual({ overdue: 1, dueSoon: 1 });
  });

  it("(4) completing a work order whose line names the service advances the baseline and its close odometer becomes the newest reading", async () => {
    const created = await postOrder(jsonRequest("/api/maintenance/work-orders", "POST", { truckId: TRUCK, openedOn: today(), summary: "PM service", lines: [{ kind: "Labor", description: "Oil & filter", serviceKey: "pm.oil-change", quantityHundredths: 100, unitCents: 25000 }] }));
    expect(created.status).toBe(201);
    const orderId = (await created.json()).order.id;
    const done = await postStatus(jsonRequest(`/api/maintenance/work-orders/${orderId}/status`, "POST", { action: "complete", completedOn: today(), odometerAtClose: 124800 }), ctx(orderId));
    expect(done.status).toBe(200);
    expect((await done.json()).advancedScheduleIds).toEqual([scheduleId]);
    const list = await (await listSchedules(jsonRequest(`/api/maintenance/schedules?truckId=${TRUCK}`, "GET"))).json();
    const oil = list.items.find((s: { id: string }) => s.id === scheduleId);
    expect(oil.lastServiceOn.slice(0, 10)).toBe(today());
    expect(oil.lastServiceOdometer).toBe(124800);
    expect(oil.lastWorkOrder.id).toBe(orderId);
    expect(oil.status).toMatchObject({ state: "ok", dueAtMiles: 149800, reading: { miles: 124800, source: "work-order" } });
    // The DOT annual (no service line) was not touched.
    expect(list.items.find((s: { serviceKey: string }) => s.serviceKey === "pm.dot-annual").status.state).toBe("unknown");
  });

  it("(5) mark serviced by hand sets the baseline with no work order; an inactive schedule refuses", async () => {
    const list = await (await listSchedules(jsonRequest(`/api/maintenance/schedules?truckId=${TRUCK}`, "GET"))).json();
    const dot = list.items.find((s: { serviceKey: string }) => s.serviceKey === "pm.dot-annual");
    const res = await postService(jsonRequest(`/api/maintenance/schedules/${dot.id}/service`, "POST", { servicedOn: "2026-09-01" }), ctx(dot.id));
    expect(res.status).toBe(200);
    expect((await res.json()).schedule).toMatchObject({ lastServiceOn: "2026-09-01T00:00:00.000Z", lastWorkOrderId: null });
    const after = await (await listSchedules(jsonRequest(`/api/maintenance/schedules?truckId=${TRUCK}&state=ok`, "GET"))).json();
    expect(after.items.map((s: { serviceKey: string }) => s.serviceKey).sort()).toEqual(["pm.dot-annual", "pm.oil-change"]);
    const inactive = await (await listSchedules(jsonRequest(`/api/maintenance/schedules?truckId=${TRUCK}&includeInactive=1`, "GET"))).json();
    const retired = inactive.items.find((s: { active: boolean }) => !s.active);
    const refused = await postService(jsonRequest(`/api/maintenance/schedules/${retired.id}/service`, "POST", { servicedOn: "2026-09-01" }), ctx(retired.id));
    expect(refused.status).toBe(409);
  });

  it("(6) another org sees no schedules and cannot write one against this org's truck (C-6)", async () => {
    asOrg(ORG2);
    expect((await (await listSchedules(jsonRequest("/api/maintenance/schedules", "GET"))).json()).items).toEqual([]);
    expect((await postSchedule(jsonRequest("/api/maintenance/schedules", "POST", { truckId: TRUCK, serviceKey: "pm.lube", intervalMiles: 15000 }))).status).toBe(404);
    expect((await patchSchedule(jsonRequest(`/api/maintenance/schedules/${scheduleId}`, "PATCH", { active: false }), ctx(scheduleId))).status).toBe(404);
    asOrg(ORG);
  });
});
