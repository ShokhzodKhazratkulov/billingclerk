import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { addDaysUTC, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import { jsonRequest, seedOrg, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * The dispatcher against the live database: three feeds (a compliance doc
 * version 5 days out, an overdue maintenance schedule, a policy 3 days out),
 * default rules → six events claimed once (30 + 7 for each), NONE on the
 * second run (the unique is the arbiter), the email fact recorded from the
 * readiness probe (not configured → skipped, configured → sent to the
 * owner/admin addresses), a rule switched off changes the status of the
 * NEXT event only, the recent feed for the bell, and cross-org isolation.
 */
const URL = process.env.DATABASE_URL;
const RUN = `ntf-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const TRUCK = `trk-${RUN}`;
const USER = `usr-${RUN}`;
const email = vi.hoisted(() => ({ ready: false, off: false, sent: [] as string[] }));
vi.mock("@/lib/email", () => ({
  emailDeliveryReadiness: vi.fn(() => (email.off ? { ready: false, code: "EMAIL_DISABLED_FOR_ORG", message: "off" } : email.ready ? { ready: true } : { ready: false, code: "EMAIL_API_KEY_MISSING", message: "not configured" })),
  sendEmail: vi.fn(async (to: string) => { email.sent.push(to); return { ok: true, messageId: "m1", attempted: true, ambiguous: false }; }),
}));
const { sessionRef } = vi.hoisted(() => ({ sessionRef: { current: { orgId: "", role: "admin", email: "admin@example.com", userId: "u1" } } }));
vi.mock("@/lib/require-role", async () => {
  const { NextResponse } = await import("next/server");
  return { requireRole: vi.fn(async (roles: string[]) => (sessionRef.current.role === "owner" || roles.includes(sessionRef.current.role) ? sessionRef.current : NextResponse.json({ error: "Forbidden" }, { status: 403 }))) };
});
vi.mock("@/lib/observe", () => ({ captureError: vi.fn((e: unknown) => { console.error("[captureError]", e); }) }));

import { dispatchForOrg } from "./dispatch";
import { emailDeliveryReadiness, sendEmail } from "@/lib/email";
import { GET as recent } from "@/app/api/notifications/recent/route";
import { PATCH as patchRules } from "@/app/api/notifications/rules/route";
import { POST as createPolicy } from "@/app/api/safety/insurance/route";
import { POST as createSchedule } from "@/app/api/maintenance/schedules/route";

const today = startOfDayUTC(new Date());
const day = (offset: number) => toDayStringUTC(addDaysUTC(today, offset));

describe.skipIf(!URL)("notification dispatch against the live database", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `Ntf ${RUN}`);
    await seedOrg(pool, ORG2, `Ntf other ${RUN}`);
    await pool.query(`INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`, [`cfg-${RUN}`, ORG]);
    await pool.query(`INSERT INTO "User" ("id","email","name","updatedAt") VALUES ($1,$2,'Owner',now())`, [USER, `owner-${RUN}@example.com`]);
    await pool.query(`INSERT INTO "UserOrganization" ("id","userId","orgId","role","status") VALUES ($1,$2,$3,'owner','active')`, [`m-${RUN}`, USER, ORG]);
    await seedTruck(pool, ORG, TRUCK, `301-${RUN.slice(-5)}`);
    // A compliance document version 5 days from expiry (the expiring reader's own rules decide it is due).
    await pool.query(`INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","truckId","docClass","category","updatedAt") VALUES ($1,$2,'Truck',$3,'Document','Registration',now())`, [`doc-${RUN}`, ORG, TRUCK]);
    await pool.query(`INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn") VALUES ($1,$2,$3,'Document',$4)`, [`ver-${RUN}`, ORG, `doc-${RUN}`, day(5)]);
    sessionRef.current = { orgId: ORG, role: "admin", email: "admin@example.com", userId: "u1" };
    expect((await createSchedule(jsonRequest("/api/maintenance/schedules", "POST", { truckId: TRUCK, serviceKey: "pm.oil-change", intervalDays: 30, lastServiceOn: day(-40) }))).status).toBe(201);
    expect((await createPolicy(jsonRequest("/api/safety/insurance", "POST", { coverageKind: "Cargo", insurerName: "X", policyNumber: "MTC-1", limitCents: 10000000, effectiveOn: day(-360), expiresOn: day(3) }))).status).toBe(201);
  });
  afterAll(async () => {
    for (const t of ["NotificationDelivery", "NotificationRule", "InsurancePolicy", "MaintenanceSchedule", "ComplianceDocVersion", "ComplianceDoc", "AuditLog", "OrgConfig"]) await pool.query(`DELETE FROM "${t}" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "UserOrganization" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "User" WHERE id = $1`, [USER]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(1) first run: 30 + 7 for each of the three subjects, email skipped with the reason recorded; second run claims nothing", async () => {
    const first = await dispatchForOrg(ORG);
    expect(first).toMatchObject({ events: 6, claimed: 6, emailStatus: "skipped-not-configured", recipients: 1 });
    const rows = await pool.query<{ kind: string; leadDays: number; emailStatus: string; inApp: boolean }>(`SELECT kind, "leadDays", "emailStatus", "inApp" FROM "NotificationDelivery" WHERE "orgId" = $1 ORDER BY kind, "leadDays"`, [ORG]);
    expect(rows.rows).toEqual([
      { kind: "compliance-expiring", leadDays: 7, emailStatus: "skipped-not-configured", inApp: true },
      { kind: "compliance-expiring", leadDays: 30, emailStatus: "skipped-not-configured", inApp: true },
      { kind: "insurance-expiring", leadDays: 7, emailStatus: "skipped-not-configured", inApp: true },
      { kind: "insurance-expiring", leadDays: 30, emailStatus: "skipped-not-configured", inApp: true },
      { kind: "maintenance-due", leadDays: 7, emailStatus: "skipped-not-configured", inApp: true },
      { kind: "maintenance-due", leadDays: 30, emailStatus: "skipped-not-configured", inApp: true },
    ]);
    const second = await dispatchForOrg(ORG);
    expect(second).toMatchObject({ events: 6, claimed: 0, emailStatus: "none" });
    expect(email.sent).toEqual([]);
  });

  it("(2) with email configured, a newly crossed threshold (rule 0 turned on) goes out as one digest to the owner and is recorded 'sent'", async () => {
    email.ready = true;
    expect((await patchRules(jsonRequest("/api/notifications/rules", "PATCH", { rules: [{ kind: "insurance-expiring", channel: "email", leadDays: 60, enabled: true }, { kind: "insurance-expiring", channel: "in-app", leadDays: 60, enabled: false }] }))).status).toBe(200);
    const run = await dispatchForOrg(ORG);
    expect(run).toMatchObject({ claimed: 1, emailStatus: "sent", recipients: 1 });
    expect(email.sent).toEqual([`owner-${RUN}@example.com`]);
    expect(sendEmail).toHaveBeenCalledWith(`owner-${RUN}@example.com`, expect.any(String), expect.any(String), expect.objectContaining({ orgId: ORG }));
    const row = await pool.query<{ emailStatus: string; inApp: boolean; recipients: number }>(`SELECT "emailStatus", "inApp", recipients FROM "NotificationDelivery" WHERE "orgId" = $1 AND kind = 'insurance-expiring' AND "leadDays" = 60`, [ORG]);
    expect(row.rows[0]).toEqual({ emailStatus: "sent", inApp: false, recipients: 1 });
    email.ready = false;
  });

  it("(3) the bell sees only in-app deliveries of this org; the other org sees nothing", async () => {
    const mine = await (await recent()).json();
    expect(mine.items).toHaveLength(6);
    expect(mine.items.every((i: { inApp: boolean }) => i.inApp)).toBe(true);
    expect(mine.items[0]).toMatchObject({ title: expect.any(String), href: expect.any(String) });
    sessionRef.current = { orgId: ORG2, role: "admin", email: "a@x", userId: "u2" };
    expect((await (await recent()).json()).items).toEqual([]);
    expect(await dispatchForOrg(ORG2)).toMatchObject({ events: 0, claimed: 0 });
    sessionRef.current = { orgId: ORG, role: "driver", email: "d@x", userId: "u3" };
    expect((await recent()).status).toBe(403);
    sessionRef.current = { orgId: ORG, role: "admin", email: "admin@example.com", userId: "u1" };
  });

  it("(4) company suppression records email off while preserving in-app alerts", async () => {
    email.off = true;
    try {
      expect((await patchRules(jsonRequest("/api/notifications/rules", "PATCH", { rules: [
        { kind: "compliance-expiring", channel: "email", leadDays: 14, enabled: true },
        { kind: "compliance-expiring", channel: "in-app", leadDays: 14, enabled: true },
      ] }))).status).toBe(200);
      const sentBefore = email.sent.length;
      expect(await dispatchForOrg(ORG)).toMatchObject({ claimed: 1, emailStatus: "off" });
      expect(emailDeliveryReadiness).toHaveBeenCalledWith(ORG);
      expect(email.sent).toHaveLength(sentBefore);
      const row = await pool.query(`SELECT "emailStatus", "inApp", recipients FROM "NotificationDelivery" WHERE "orgId"=$1 AND kind='compliance-expiring' AND "leadDays"=14`, [ORG]);
      expect(row.rows).toEqual([{ emailStatus: "off", inApp: true, recipients: 0 }]);
    } finally {
      email.off = false;
    }
  });
});
