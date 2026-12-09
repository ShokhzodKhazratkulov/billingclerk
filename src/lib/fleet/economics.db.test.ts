import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { randomUUID } from "node:crypto";
import { deleteLoadsWithP6Mirrors } from "../../../tests/helpers/p6-cleanup";
import { jsonRequest, seedDriver, seedOrg, seedTrailer, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * Per-unit economics through the REAL routes (FLT-5): delivered loads with
 * Financials credited to the truck stamped on them, a load with no truck in
 * the Unattributed bucket, Pending / out-of-window / rate-less loads handled
 * as documented, fuel and a completed work order as cost, MPG from the
 * odometer span, a trailer's work order as cost-only, and cross-org 404s.
 */
const URL = process.env.DATABASE_URL;
const RUN = `econ-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const TAG = randomUUID().slice(0, 6);
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const TRUCK = `trk-${RUN}`;
const TRAILER = `trl-${RUN}`;
const DRIVER = `drv-${RUN}`;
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

import { GET as fleetEconomics } from "@/app/api/fleet/economics/route";
import { GET as unitEconomics } from "@/app/api/fleet/[kind]/[id]/economics/route";
import { POST as postFuel } from "@/app/api/fuel/route";
import { POST as postOrder } from "@/app/api/maintenance/work-orders/route";
import { POST as postLine } from "@/app/api/maintenance/work-orders/[id]/lines/route";
import { POST as postStatus } from "@/app/api/maintenance/work-orders/[id]/status/route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const uctx = (kind: string, id: string) => ({ params: Promise.resolve({ kind, id }) });
const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };
const FROM = "2026-03-01";
const TO = "2026-03-31";
const day = (d: number) => `2026-03-${String(d).padStart(2, "0")}`;
const window = `from=${FROM}&to=${TO}`;

describe.skipIf(!URL)("per-unit economics against the live database", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  const loadIds: string[] = [];

  async function seedLoad(n: number, opts: { truckId?: string | null; status?: string; deliveryDate?: string | null; miles?: number | null; fin?: { gross: number; acc?: number; pay: number } | null }) {
    const id = `load-${n}-${RUN}`;
    loadIds.push(id);
    await pool.query(
      `INSERT INTO "Load" ("id","orgId","origin","destination","customerName","status","deliveryDate","distanceMiles","truckId","updatedAt")
       VALUES ($1,$2,'Dallas, TX','Phoenix, AZ','Broker','${opts.status ?? "Delivered"}',$3,$4,$5,now())`,
      [id, ORG, opts.deliveryDate === undefined ? day(5) : opts.deliveryDate, opts.miles ?? null, opts.truckId === undefined ? TRUCK : opts.truckId]
    );
    if (opts.fin !== null) {
      const f = opts.fin ?? { gross: 100000, pay: 70000 };
      await pool.query(
        `INSERT INTO "Financials" ("id","loadId","grossRate","invoiceAccessorialCents","driverPay","netProfit","orgId") VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [`fin-${n}-${RUN}`, id, f.gross, f.acc ?? 0, f.pay, f.gross - f.pay, ORG]
      );
    }
    return id;
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await seedOrg(pool, ORG, `Econ ${RUN}`);
    await seedOrg(pool, ORG2, `Econ other ${RUN}`);
    await pool.query(`INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`, [`cfg-${RUN}`, ORG]);
    await seedTruck(pool, ORG, TRUCK, `201-${TAG}`);
    await seedTrailer(pool, ORG, TRAILER, `901-${TAG}`);
    await seedDriver(pool, ORG, DRIVER, `Econ ${TAG}`);
    asOrg(ORG);
    await seedLoad(1, { miles: 1000, fin: { gross: 300000, acc: 5000, pay: 200000 } });
    await seedLoad(2, { deliveryDate: day(6), miles: null, fin: { gross: 100000, pay: 70000 } });
    await seedLoad(3, { truckId: null, deliveryDate: day(7), miles: 500, fin: { gross: 150000, pay: 90000 } });
    await seedLoad(4, { status: "Pending", deliveryDate: day(8), miles: 100, fin: { gross: 999999, pay: 1 } });
    await seedLoad(5, { deliveryDate: "2026-02-28", miles: 100, fin: { gross: 888888, pay: 1 } });
    await seedLoad(6, { deliveryDate: day(9), miles: 200, fin: null });
    await seedLoad(7, { status: "Cancelled", deliveryDate: day(9), miles: 50, fin: { gross: 777777, pay: 1 } });
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "FuelTransaction" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "WorkOrderLine" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "WorkOrder" WHERE "orgId" = $1`, [ORG]);
    // Loads + Financials carry P6 mirrors (legacy Order, OrderFinancials,
    // LoadCompensation): only the governed cleanup may remove them.
    await prisma.$transaction((tx) => deleteLoadsWithP6Mirrors(tx, ORG, loadIds));
    await pool.query(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "OrgConfig" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "AppConfig" WHERE key = $1`, [`workorder_seq:${ORG}`]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await prisma.$disconnect();
    await pool.end();
  });

  it("(1) cost streams through the real writers: two diesel fills + DEF, a truck work order, a trailer work order", async () => {
    for (const body of [
      { truckId: TRUCK, driverId: DRIVER, purchasedOn: day(2), jurisdiction: "TX", gallonsThousandths: 100000, totalCents: 35000, odometer: 100000 },
      { truckId: TRUCK, purchasedOn: day(20), jurisdiction: "NM", gallonsThousandths: 50000, totalCents: 17500, odometer: 101000 },
      { truckId: TRUCK, purchasedOn: day(20), jurisdiction: "NM", productType: "DEF", gallonsThousandths: 5000, totalCents: 2500 },
      { truckId: TRUCK, purchasedOn: "2026-04-01", jurisdiction: "NM", gallonsThousandths: 1000, totalCents: 500 }, // outside the window
    ]) expect((await postFuel(jsonRequest("/api/fuel", "POST", body))).status).toBe(201);
    for (const [unit, cents, closeOn] of [[{ truckId: TRUCK }, 5000, day(15)], [{ trailerId: TRAILER }, 12000, day(16)]] as const) {
      const created = await postOrder(jsonRequest("/api/maintenance/work-orders", "POST", { ...unit, openedOn: day(14), summary: "Service" }));
      expect(created.status).toBe(201);
      const orderId = (await created.json()).order.id;
      expect((await postLine(jsonRequest(`/api/maintenance/work-orders/${orderId}/lines`, "POST", { kind: "Fee", description: "Shop", unitCents: cents }), ctx(orderId))).status).toBe(201);
      expect((await postStatus(jsonRequest(`/api/maintenance/work-orders/${orderId}/status`, "POST", { action: "complete", completedOn: closeOn }), ctx(orderId))).status).toBe(200);
    }
    // an OPEN order never counts as cost
    expect((await postOrder(jsonRequest("/api/maintenance/work-orders", "POST", { truckId: TRUCK, openedOn: day(30), summary: "Pending" }))).status).toBe(201);
  });

  it("(2) the fleet fold: truck row, trailer row, Unattributed, totals — every excluded load stays excluded", async () => {
    const res = await fleetEconomics(jsonRequest(`/api/fleet/economics?${window}`, "GET"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const truck = body.units.find((u: { id: string }) => u.id === TRUCK);
    const trailer = body.units.find((u: { id: string }) => u.id === TRAILER);
    expect(truck).toMatchObject({
      kind: "truck", unitNumber: `201-${TAG}`, loads: 3, loadsWithMiles: 2, loadsWithoutRate: 1, miles: 1200,
      revenueCents: 405000, driverPayCents: 270000, fuelCents: 55000, gallonsThousandths: 150000, maintenanceCents: 5000,
      marginCents: 405000 - 270000 - 55000 - 5000, rpmCents: 338, cpmCents: 275, milesSpan: 1000, readingsCount: 2, mpgHundredths: 667,
    });
    expect(trailer).toMatchObject({ kind: "trailer", loads: 0, revenueCents: 0, maintenanceCents: 12000, marginCents: -12000, rpmCents: null, mpgHundredths: null });
    expect(body.unattributed).toMatchObject({ loads: 1, miles: 500, revenueCents: 150000, driverPayCents: 90000, rpmCents: 300 });
    expect(body.totals).toMatchObject({ loads: 4, miles: 1700, revenueCents: 555000, driverPayCents: 360000, fuelCents: 55000, maintenanceCents: 17000, marginCents: 555000 - 360000 - 55000 - 17000 });
    expect(body.range).toEqual({ from: FROM, to: TO });
  });

  it("(3) the unit route returns the same row; a trailer is cost-only; readonly may read, driver may not", async () => {
    const truck = await (await unitEconomics(jsonRequest(`/api/fleet/truck/${TRUCK}/economics?${window}`, "GET"), uctx("truck", TRUCK))).json();
    expect(truck.row).toMatchObject({ revenueCents: 405000, fuelCents: 55000, maintenanceCents: 5000, mpgHundredths: 667 });
    const trailer = await (await unitEconomics(jsonRequest(`/api/fleet/trailer/${TRAILER}/economics?${window}`, "GET"), uctx("trailer", TRAILER))).json();
    expect(trailer.row).toMatchObject({ kind: "trailer", maintenanceCents: 12000, revenueCents: 0 });
    asOrg(ORG, "readonly");
    expect((await fleetEconomics(jsonRequest(`/api/fleet/economics?${window}`, "GET"))).status).toBe(200);
    asOrg(ORG, "driver");
    expect((await fleetEconomics(jsonRequest(`/api/fleet/economics?${window}`, "GET"))).status).toBe(403);
    asOrg(ORG);
  });

  it("(4) another org sees an empty fleet and 404s this truck (RLS + explicit predicate)", async () => {
    asOrg(ORG2);
    const body = await (await fleetEconomics(jsonRequest(`/api/fleet/economics?${window}`, "GET"))).json();
    expect(body.units).toEqual([]);
    expect(body.totals.revenueCents).toBe(0);
    expect((await unitEconomics(jsonRequest(`/api/fleet/truck/${TRUCK}/economics?${window}`, "GET"), uctx("truck", TRUCK))).status).toBe(404);
    asOrg(ORG);
  });
});
