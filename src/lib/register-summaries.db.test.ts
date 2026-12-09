import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { addDaysUTC, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import { seedDriver, seedInspection, seedOrg, seedTruck, seedViolation, teardownOrg } from "../../tests/helpers/roadside-db";

/**
 * The KPI-strip readers against the live database, through their routes:
 * counts follow the same status vocabularies the lists filter on; archived
 * rows and other orgs never count.
 */
const URL = process.env.DATABASE_URL;
const RUN = `kpi-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const DRIVER = `drv-${RUN}`;
const TRUCK = `trk-${RUN}`;
const { sessionRef } = vi.hoisted(() => ({ sessionRef: { current: { orgId: "", role: "admin", email: "a@x", userId: "u1" } } }));
vi.mock("@/lib/require-role", async () => {
  const { NextResponse } = await import("next/server");
  return { requireRole: vi.fn(async (roles: string[]) => (sessionRef.current.role === "owner" || roles.includes(sessionRef.current.role) ? sessionRef.current : NextResponse.json({ error: "Forbidden" }, { status: 403 }))) };
});
vi.mock("@/lib/observe", () => ({ captureError: vi.fn((e: unknown) => { console.error("[captureError]", e); }) }));

import { GET as claims } from "@/app/api/claims/summary/route";
import { GET as roadside } from "@/app/api/safety/roadside/summary/route";
import { GET as accidents } from "@/app/api/safety/accidents/summary/route";
import { GET as compliance } from "@/app/api/compliance/summary/route";

const today = startOfDayUTC(new Date());
const day = (offset: number) => toDayStringUTC(addDaysUTC(today, offset));

describe.skipIf(!URL)("register KPI summaries against the live database", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `KPI ${RUN}`);
    await seedOrg(pool, ORG2, `KPI other ${RUN}`);
    await seedDriver(pool, ORG, DRIVER, `KPI Driver ${RUN.slice(-5)}`);
    await seedTruck(pool, ORG, TRUCK, `501-${RUN.slice(-5)}`);
    // roadside: two inspections in the window (one OOS with a violation, one clean), one old, one archived
    await seedInspection(pool, { id: `ri1-${RUN}`, orgId: ORG, reportNumber: `R1-${RUN}`, driverId: DRIVER, inspectionDate: day(-10) });
    await seedViolation(pool, { id: `rv1-${RUN}`, orgId: ORG, inspectionId: `ri1-${RUN}`, fineCents: 50_000, outOfService: true });
    await pool.query(`UPDATE "RoadsideInspection" SET "outOfService" = true, "totalFineCents" = 50000 WHERE id = $1`, [`ri1-${RUN}`]);
    await seedInspection(pool, { id: `ri2-${RUN}`, orgId: ORG, reportNumber: `R2-${RUN}`, driverId: DRIVER, inspectionDate: day(-20), status: "Closed" });
    await seedInspection(pool, { id: `ri3-${RUN}`, orgId: ORG, reportNumber: `R3-${RUN}`, driverId: DRIVER, inspectionDate: day(-200), status: "Closed" });
    await seedInspection(pool, { id: `ri4-${RUN}`, orgId: ORG, reportNumber: `R4-${RUN}`, driverId: DRIVER, inspectionDate: day(-5) });
    await pool.query(`UPDATE "RoadsideInspection" SET "archivedAt" = now() WHERE id = $1`, [`ri4-${RUN}`]);
    // claims
    for (const [i, status, claimed, approved] of [[1, "Open", 120_000, null], [2, "Submitted", 80_000, null], [3, "Approved", 50_000, 45_000], [4, "Voided", 999_999, null]] as const) {
      await pool.query(
        `INSERT INTO "Claim" ("id","orgId","claimNumber","claimType","status","reportedDate","claimedAmountCents","approvedAmountCents","voidedAt","voidReason","updatedAt")
         VALUES ($1,$2,$3,'CargoDamage',$4,now(),$5,$6,$7,$8,now())`,
        [`cl${i}-${RUN}`, ORG, `C-${i}-${RUN}`, status, claimed, approved, status === "Voided" ? new Date() : null, status === "Voided" ? "fixture" : null]
      );
    }
    // accidents: a tow-away (recordable) and a minor one, plus an old one
    // Accident CHECKs: a 67-char fingerprint, a driver-name snapshot plus city/state on every
    // recordable row, and the §382.303 rule (citation + injury/tow => test required).
    const acc = (i: number, on: string, tow: boolean, injuries: number, drugRequired: boolean) => pool.query(
      `INSERT INTO "Accident" ("id","orgId","accidentNumber","createRequestId","createFingerprint","occurredOn","state","city","driverId","driverNameSnapshot",
         "towAway","injuries","driverReceivedMovingTrafficCitationWithin32Hours","operatedOnPublicRoadInCommerce","part382CoveredAndSafetySensitive","excludedActivityOnly","drugTestRequired","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,'OK','Tulsa',$7,$8,$9,$10,$11,true,true,false,$12,now())`,
      [`ac${i}-${RUN}`, ORG, `A-${i}-${RUN}`, `req-${i}-${RUN}`, `v1:${String(i).repeat(64)}`, on, DRIVER, `KPI Driver ${RUN.slice(-5)}`, tow, injuries, drugRequired, drugRequired]);
    await acc(1, day(-30), true, 1, true);
    await acc(2, day(-60), false, 0, false);
    await acc(3, day(-400), true, 0, false);
    sessionRef.current = { orgId: ORG, role: "admin", email: "a@x", userId: "u1" };
  });
  afterAll(async () => {
    for (const t of ["Accident", "Claim", "AuditLog"]) await pool.query(`DELETE FROM "${t}" WHERE "orgId" = $1`, [ORG]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("claims: open = Open + Submitted, claimed sums those, approved sums Approved, voided never counts", async () => {
    expect(await (await claims()).json()).toEqual({ open: 1, submitted: 1, approved: 1, claimedOpenCents: 200_000, approvedCents: 45_000, closedLast90: 0 });
  });
  it("roadside: the 90-day window, OOS, awaiting correction, violations, fines and the clean rate; archived and old rows excluded", async () => {
    expect(await (await roadside()).json()).toEqual({ inspectionsLast90: 2, outOfServiceLast90: 1, openInspections: 1, violationsLast90: 1, finesLast12MonthsCents: 50_000, cleanRateLast90: 50 });
  });
  it("accidents: 12-month count, DOT-recordable via the register's own rule, injuries, outstanding post-accident tests", async () => {
    expect(await (await accidents()).json()).toEqual({ last12Months: 2, dotRecordableLast12Months: 1, injuries: 1, fatalities: 0, drugTestsOutstanding: 1, last90: 2 });
  });
  it("compliance: the strip composes the three attention readers and the active counts", async () => {
    const body = await (await compliance()).json();
    expect(body).toMatchObject({ maintenanceOverdue: 0, maintenanceDueSoon: 0, insuranceExpired: 0, insuranceExpiringSoon: 0, activeDrivers: 1, activeUnits: 1, docsTruncated: false });
    expect(typeof body.docsDue).toBe("number");
  });
  it("another org sees zeros; a driver session is refused", async () => {
    sessionRef.current = { orgId: ORG2, role: "admin", email: "b@x", userId: "u2" };
    expect(await (await claims()).json()).toMatchObject({ open: 0, claimedOpenCents: 0 });
    expect(await (await roadside()).json()).toMatchObject({ inspectionsLast90: 0, cleanRateLast90: null });
    sessionRef.current = { orgId: ORG, role: "driver", email: "d@x", userId: "u3" };
    for (const route of [claims, roadside, accidents, compliance]) expect((await route()).status).toBe(403);
    sessionRef.current = { orgId: ORG, role: "admin", email: "a@x", userId: "u1" };
  });
});
