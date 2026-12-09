import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { jsonRequest, seedDriver, seedOrg, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * FLT-2′ through the REAL routes on a seeded org: the DDL (RLS trio on both
 * tables, the column-list SET NULL on PtiDefect.workOrderId, the Restrict on
 * truckId), create with lines → stored total equals the derivation, add/
 * update/remove lines recompute the total under the lock, a dollar string
 * is 400, overflow is a typed 422 and the transaction survives, the DVIR
 * handoff (link → complete repairs the defect with the order's note), the
 * frozen order (409) after completion, reopen (admin) → editable again, void
 * keeps the number and drops out of the cost roll-up, the unit cost history,
 * and cross-org 404s.
 *
 * Falsified by (a) removing recomputeTotal from addLine → case (3) total
 * stays 0 → red; (b) removing the FOR UPDATE + mutable check from addLine →
 * case (6) 200s on a Completed order → red; (c) dropping
 * repairDefectsOnWorkOrder from `complete` → case (5) defect stays Open → red.
 */
const URL = process.env.DATABASE_URL;
const RUN = `wo-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const TAG = randomUUID().slice(0, 6);
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const TRUCK = `trk-${RUN}`;
const DRIVER = `drv-${RUN}`;
const TEMPLATE = `tpl-${RUN}`;
const INSPECTION = `pti-${RUN}`;
const DEFECT = `def-${RUN}`;
const { sessionRef } = vi.hoisted(() => ({ sessionRef: { current: { orgId: "", role: "admin", email: "admin@example.com", userId: "u1" } } }));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => sessionRef.current) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn((e: unknown) => { console.error("[captureError]", e); }) }));

import { GET as listOrders, POST as postOrder } from "@/app/api/maintenance/work-orders/route";
import { GET as getOrder, PATCH as patchOrder } from "@/app/api/maintenance/work-orders/[id]/route";
import { POST as postLine } from "@/app/api/maintenance/work-orders/[id]/lines/route";
import { DELETE as deleteLine, PATCH as patchLine } from "@/app/api/maintenance/work-orders/[id]/lines/[lineId]/route";
import { POST as postStatus } from "@/app/api/maintenance/work-orders/[id]/status/route";
import { POST as linkDefectRoute } from "@/app/api/maintenance/work-orders/[id]/defects/route";
import { GET as getCosts } from "@/app/api/maintenance/units/[kind]/[id]/costs/route";
import { GET as getOpenDefects } from "@/app/api/maintenance/units/[kind]/[id]/open-defects/route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const lctx = (id: string, lineId: string) => ({ params: Promise.resolve({ id, lineId }) });
const uctx = (kind: string, id: string) => ({ params: Promise.resolve({ kind, id }) });
const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };

describe.skipIf(!URL)("work orders (FLT-2′) against the live database", () => {
  let pool: pg.Pool;
  let orderId = "";
  let number = "";
  let lineId = "";

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `WO ${RUN}`);
    await seedOrg(pool, ORG2, `WO other ${RUN}`);
    await pool.query(`INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`, [`cfg-${RUN}`, ORG]);
    await seedTruck(pool, ORG, TRUCK, `101-${TAG}`);
    await seedDriver(pool, ORG, DRIVER, `Jane ${RUN}`);
    // A completed DVIR with one open defect against the truck (raw fixtures —
    // this proves the handoff, not the mobile submit path).
    await pool.query(
      `INSERT INTO "PtiChecklistTemplate" ("id","orgId","name","equipmentType","version","sections","isActive","createdAt")
       VALUES ($1,$2,'fixture','CarHaulTruck',1,'[]'::jsonb,true,now())`,
      [TEMPLATE, ORG]
    );
    await pool.query(
      `INSERT INTO "PtiInspection" ("id","orgId","driverId","templateId","truckId","type","shiftDate","startedAt","completedAt","durationSec","hasDefects","safeToOperate","status","clientMutationId","createdAt")
       VALUES ($1,$2,$3,$4,$5,'PreTrip','2026-09-01','2026-09-01T12:00:00Z','2026-09-01T12:10:00Z',600,true,true,'Completed',$6,now())`,
      [INSPECTION, ORG, DRIVER, TEMPLATE, TRUCK, `cm-${RUN}`]
    );
    await pool.query(
      `INSERT INTO "PtiDefect" ("id","orgId","inspectionId","sectionKey","itemKey","severity","note","status","reportedAt") VALUES ($1,$2,$3,'brakes','air-leak','NeedsRepair','Hiss at rear','Open',now())`,
      [DEFECT, ORG, INSPECTION]
    );
    asOrg(ORG);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "WorkOrderLine" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "WorkOrder" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "PtiDefect" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "PtiInspection" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "PtiChecklistTemplate" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "OrgConfig" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "AppConfig" WHERE key = $1`, [`workorder_seq:${ORG}`]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(0) DDL: both tables FORCE RLS with tenant_isolation; PtiDefect.workOrderId is a column-list SET NULL; truckId is RESTRICT", async () => {
    const rls = await pool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')::int AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('WorkOrder','WorkOrderLine')`
    );
    expect(rls.rows).toHaveLength(2);
    for (const r of rls.rows) expect([r.relrowsecurity, r.relforcerowsecurity, r.policies], r.relname).toEqual([true, true, 1]);
    const fk = await pool.query<{ conname: string; confdeltype: string; confdelsetcols: number[] }>(
      `SELECT conname, confdeltype, confdelsetcols FROM pg_constraint WHERE conname IN ('PtiDefect_orgId_workOrderId_fkey','WorkOrder_orgId_truckId_fkey') ORDER BY conname`
    );
    const byName = Object.fromEntries(fk.rows.map((r) => [r.conname, r]));
    expect(byName["PtiDefect_orgId_workOrderId_fkey"].confdeltype).toBe("n");
    expect(byName["PtiDefect_orgId_workOrderId_fkey"].confdelsetcols).toHaveLength(1);
    expect(byName["WorkOrder_orgId_truckId_fkey"].confdeltype).toBe("r");
  });

  it("(1) create with two lines mints WO-00001-style number and stores the derived total", async () => {
    const res = await postOrder(jsonRequest("/api/maintenance/work-orders", "POST", {
      truckId: TRUCK, openedOn: "2026-09-05", summary: "Front brakes", odometerAtOpen: 120000,
      lines: [
        { kind: "Part", description: "Pads", quantityHundredths: 200, unitCents: 4599 },
        { kind: "Labor", description: "Install", quantityHundredths: 150, unitCents: 12500 },
      ],
      defectIds: [DEFECT],
    }));
    expect(res.status).toBe(201);
    const { order } = await res.json();
    orderId = order.id; number = order.number;
    expect(number).toMatch(/^WO-\d{5,}$/);
    expect(order.totalCents).toBe(2 * 4599 + 18750);
    const defect = await pool.query(`SELECT "workOrderId", status FROM "PtiDefect" WHERE id = $1`, [DEFECT]);
    expect(defect.rows[0]).toEqual({ workOrderId: orderId, status: "Open" });
    const audit = await pool.query(`SELECT count(*)::int AS n FROM "AuditLog" WHERE "orgId" = $1 AND action = 'maintenance.workOrder.create'`, [ORG]);
    expect(audit.rows[0].n).toBe(1);
  });

  it("(2) a dollar string on a line is 400; totalCents in the body is 400 (C-2/C-5)", async () => {
    expect((await postLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines`, "POST", { kind: "Fee", description: "Shop", unitCents: "12.50" }), ctx(orderId))).status).toBe(400);
    expect((await patchOrder(jsonRequest(`/api/maintenance/work-orders/${orderId}`, "PATCH", { totalCents: 1 }), ctx(orderId))).status).toBe(400);
  });

  it("(3) add → update → remove a line recomputes the stored total each time", async () => {
    const add = await postLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines`, "POST", { kind: "Fee", description: "Shop supplies", unitCents: 1250 }), ctx(orderId));
    expect(add.status).toBe(201);
    const added = await add.json();
    lineId = added.line.id;
    expect(added.order.totalCents).toBe(2 * 4599 + 18750 + 1250);
    const upd = await patchLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines/${lineId}`, "PATCH", { unitCents: 2000 }), lctx(orderId, lineId));
    expect(upd.status).toBe(200);
    expect((await upd.json()).order.totalCents).toBe(2 * 4599 + 18750 + 2000);
    const del = await deleteLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines/${lineId}`, "DELETE"), lctx(orderId, lineId));
    expect(del.status).toBe(200);
    expect((await del.json()).order.totalCents).toBe(2 * 4599 + 18750);
    const stored = await pool.query(`SELECT "totalCents" FROM "WorkOrder" WHERE id = $1`, [orderId]);
    expect(stored.rows[0].totalCents).toBe(2 * 4599 + 18750);
  });

  it("(4) an overflowing line is a typed 422 and the order stays usable afterwards", async () => {
    // 100,000,000 hundredths × $1,000,000.00 = 1e14 cents ≫ INT32_MAX
    const res = await postLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines`, "POST", { kind: "Part", description: "Engine", quantityHundredths: 100_000_000, unitCents: 100_000_000 }), ctx(orderId));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("total-overflow");
    const again = await postLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines`, "POST", { kind: "Fee", description: "Tax", unitCents: 100 }), ctx(orderId));
    expect(again.status).toBe(201);
    lineId = (await again.json()).line.id;
  });

  it("(5) the DVIR handoff: the open-defect picker is empty once linked; complete repairs the defect with the order's note", async () => {
    const picker = await getOpenDefects(jsonRequest(`/api/maintenance/units/truck/${TRUCK}/open-defects`, "GET"), uctx("truck", TRUCK));
    expect((await picker.json()).items).toEqual([]);
    asOrg(ORG, "dispatcher");
    const done = await postStatus(jsonRequest(`/api/maintenance/work-orders/${orderId}/status`, "POST", { action: "complete", completedOn: "2026-09-06", odometerAtClose: 120150 }), ctx(orderId));
    expect(done.status).toBe(200);
    const body = await done.json();
    expect(body.repairedDefectIds).toEqual([DEFECT]);
    expect(body.order).toMatchObject({ status: "Completed", odometerAtClose: 120150 });
    const defect = await pool.query(`SELECT status, "resolutionNote", "resolvedByUserId" FROM "PtiDefect" WHERE id = $1`, [DEFECT]);
    expect(defect.rows[0]).toEqual({ status: "Repaired", resolutionNote: `Repaired on work order ${number}`, resolvedByUserId: "u-dispatcher" });
    asOrg(ORG);
  });

  it("(6) a completed order is frozen: lines, header and defect links 409; a dispatcher cannot reopen; an admin can", async () => {
    const line = await postLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines`, "POST", { kind: "Fee", description: "Late", unitCents: 1 }), ctx(orderId));
    expect(line.status).toBe(409);
    expect((await line.json()).error).toBe("frozen");
    expect((await patchOrder(jsonRequest(`/api/maintenance/work-orders/${orderId}`, "PATCH", { summary: "x" }), ctx(orderId))).status).toBe(409);
    expect((await linkDefectRoute(jsonRequest(`/api/maintenance/work-orders/${orderId}/defects`, "POST", { defectId: DEFECT }), ctx(orderId))).status).toBe(409);
    asOrg(ORG, "dispatcher");
    expect((await postStatus(jsonRequest(`/api/maintenance/work-orders/${orderId}/status`, "POST", { action: "reopen" }), ctx(orderId))).status).toBe(403);
    asOrg(ORG);
    const reopened = await postStatus(jsonRequest(`/api/maintenance/work-orders/${orderId}/status`, "POST", { action: "reopen" }), ctx(orderId));
    expect(reopened.status).toBe(200);
    expect((await reopened.json()).order).toMatchObject({ status: "InProgress", completedOn: null, odometerAtClose: 120150 });
    expect((await patchOrder(jsonRequest(`/api/maintenance/work-orders/${orderId}`, "PATCH", { summary: "Front brakes + pads" }), ctx(orderId))).status).toBe(200);
    const closed = await postStatus(jsonRequest(`/api/maintenance/work-orders/${orderId}/status`, "POST", { action: "complete" }), ctx(orderId));
    expect(closed.status).toBe(200);
  });

  it("(7) the unit cost history counts the completed order once, by month of completion; a voided order never counts and keeps its number", async () => {
    const second = await postOrder(jsonRequest("/api/maintenance/work-orders", "POST", { truckId: TRUCK, openedOn: "2026-09-06", summary: "Duplicate", lines: [{ kind: "Fee", description: "x", unitCents: 99999 }] }));
    const dup = (await second.json()).order;
    const voided = await postStatus(jsonRequest(`/api/maintenance/work-orders/${dup.id}/status`, "POST", { action: "void", voidReason: "Entered twice" }), ctx(dup.id));
    expect(voided.status).toBe(200);
    expect((await voided.json()).order).toMatchObject({ status: "Voided", number: dup.number, voidReason: "Entered twice" });
    const costs = await (await getCosts(jsonRequest(`/api/maintenance/units/truck/${TRUCK}/costs?months=12`, "GET"), uctx("truck", TRUCK))).json();
    expect(costs).toMatchObject({ lifetimeCount: 1, lifetimeCents: 2 * 4599 + 18750 + 100, openCount: 0 });
    expect(costs.months.map((m: { month: string }) => m.month)).toEqual([new Date().toISOString().slice(0, 7)]);
    const list = await (await listOrders(jsonRequest("/api/maintenance/work-orders", "GET"))).json();
    expect(list.items.map((o: { id: string }) => o.id)).toEqual([orderId]);
    const all = await (await listOrders(jsonRequest("/api/maintenance/work-orders?includeVoided=1", "GET"))).json();
    expect(all.items).toHaveLength(2);
    const third = await postOrder(jsonRequest("/api/maintenance/work-orders", "POST", { truckId: TRUCK, openedOn: "2026-09-07", summary: "Next" }));
    expect((await third.json()).order.number).not.toBe(dup.number);
  });

  it("(8) another org sees nothing: 404 on read and on every write, byte-identical to an unknown id (C-6)", async () => {
    asOrg(ORG2);
    await pool.query(`INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`, [`cfg2-${RUN}`, ORG2]);
    expect((await getOrder(jsonRequest(`/api/maintenance/work-orders/${orderId}`, "GET"), ctx(orderId))).status).toBe(404);
    const write = await postLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines`, "POST", { kind: "Fee", description: "steal", unitCents: 1 }), ctx(orderId));
    const unknown = await postLine(jsonRequest(`/api/maintenance/work-orders/nope/lines`, "POST", { kind: "Fee", description: "steal", unitCents: 1 }), ctx("nope"));
    expect(write.status).toBe(404);
    expect(await write.json()).toEqual(await unknown.json());
    const create = await postOrder(jsonRequest("/api/maintenance/work-orders", "POST", { truckId: TRUCK, openedOn: "2026-09-07", summary: "steal" }));
    expect(create.status).toBe(404);
    await pool.query(`DELETE FROM "OrgConfig" WHERE "orgId" = $1`, [ORG2]);
    asOrg(ORG);
  });
});
