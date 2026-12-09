import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { addDaysUTC, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import { jsonRequest, seedOrg, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * The insurance register through the REAL routes: DDL (RLS trio, the money
 * cap, the term and cancel CHECKs, holders must be an array), five policies
 * across every state, the strip counts, the attention feed (the same rows
 * the compliance Expiring tab shows), the org's own lead days moving the
 * boundary, update / cancel refusals, role refusals, cross-org 404s.
 */
const URL = process.env.DATABASE_URL;
const RUN = `ins-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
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

import { GET as list, POST as create } from "@/app/api/safety/insurance/route";
import { GET as read, PATCH as patch } from "@/app/api/safety/insurance/[id]/route";
import { POST as cancel } from "@/app/api/safety/insurance/[id]/cancel/route";
import { GET as attention } from "@/app/api/safety/insurance/attention/route";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };
const today = startOfDayUTC(new Date());
const day = (offset: number) => toDayStringUTC(addDaysUTC(today, offset));
const base = { insurerName: "Progressive", policyNumber: "CA-1", limitCents: 100000000, premiumCents: 1200000 };

describe.skipIf(!URL)("insurance register against the live database", () => {
  let pool: pg.Pool;
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `Ins ${RUN}`);
    await seedOrg(pool, ORG2, `Ins other ${RUN}`);
    asOrg(ORG);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "InsurancePolicy" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "AuditLog" WHERE "orgId" = $1`, [ORG]);
    await pool.query(`DELETE FROM "OrgConfig" WHERE "orgId" = $1`, [ORG]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(0) DDL: FORCE RLS + policy; money cap; term/cancel/holders CHECKs", async () => {
    const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')::int AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'InsurancePolicy'`);
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, policies: 1 });
    const insert = (extraCols: string, values: string) => pool.query(
      `INSERT INTO "InsurancePolicy" ("id","orgId","coverageKind","insurerName","policyNumber","updatedAt","limitCents","effectiveOn","expiresOn"${extraCols}) VALUES ($1,$2,'Cargo','X','N',now(),${values})`,
      [`bad-${RUN}`, ORG]
    );
    await expect(insert("", "2000000001,'2026-01-01','2027-01-01'")).rejects.toThrow(/InsurancePolicy_money_check/);
    await expect(insert("", "100,'2027-01-01','2026-01-01'")).rejects.toThrow(/InsurancePolicy_term_check/);
    await expect(insert(',"cancelledOn"', "100,'2026-01-01','2027-01-01','2026-06-01'")).rejects.toThrow(/InsurancePolicy_cancel_check/);
    await expect(insert(',"certificateHolders"', "100,'2026-01-01','2027-01-01','{}'")).rejects.toThrow(/InsurancePolicy_holders_check/);
  });

  it("(1) five policies land in five states; the strip counts them from one derivation", async () => {
    const mk = async (key: string, body: Record<string, unknown>) => {
      const res = await create(jsonRequest("/api/safety/insurance", "POST", { ...base, ...body }));
      expect(res.status, key).toBe(201);
      ids[key] = (await res.json()).policy.id;
    };
    await mk("active", { coverageKind: "AutoLiability", effectiveOn: day(-100), expiresOn: day(200), certificateHolders: [{ name: "Acme Auto Auction", issuedOn: day(-90) }] });
    await mk("soon", { coverageKind: "Cargo", policyNumber: "MTC-2", effectiveOn: day(-350), expiresOn: day(10), premiumCents: 300000 });
    await mk("expired", { coverageKind: "PhysicalDamage", policyNumber: "PD-3", effectiveOn: day(-400), expiresOn: day(-5), premiumCents: null });
    await mk("future", { coverageKind: "Umbrella", policyNumber: "UMB-4", effectiveOn: day(5), expiresOn: day(370) });
    await mk("cancelled", { coverageKind: "GeneralLiability", policyNumber: "GL-5", effectiveOn: day(-200), expiresOn: day(165), premiumCents: 50000 });
    expect((await cancel(jsonRequest(`/api/safety/insurance/${ids.cancelled}/cancel`, "POST", { cancelledOn: day(-30), cancellationReason: "Replaced" }), ctx(ids.cancelled))).status).toBe(200);
    const body = await (await list(jsonRequest("/api/safety/insurance?includeEnded=1", "GET"))).json();
    const states = Object.fromEntries(body.items.map((p: { id: string; status: { state: string } }) => [p.id, p.status.state]));
    expect(states).toEqual({ [ids.active]: "active", [ids.soon]: "expiring-soon", [ids.expired]: "expired", [ids.future]: "future", [ids.cancelled]: "cancelled" });
    expect(body.counts).toEqual({ active: 1, expiringSoon: 1, expired: 1, cancelled: 1, future: 1, annualPremiumCents: 1200000 + 300000 });
    expect(body.leadDays).toBe(30);
    const live = await (await list(jsonRequest("/api/safety/insurance", "GET"))).json();
    expect(live.items.map((p: { id: string }) => p.id).sort()).toEqual([ids.active, ids.soon, ids.future].sort());
    expect(live.items.find((p: { id: string }) => p.id === ids.active).certificateHolders).toEqual([{ name: "Acme Auto Auction", address: null, issuedOn: day(-90) }]);
  });

  it("(2) the attention feed = expired + expiring soon; the org's own lead days move the boundary", async () => {
    const a1 = await (await attention()).json();
    expect(a1.items.map((p: { id: string }) => p.id).sort()).toEqual([ids.expired, ids.soon].sort());
    await pool.query(`INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'compliance.leadDaysByCategory',$3,false,now())`, [`cfg-${RUN}`, ORG, JSON.stringify({ "Org:InsuranceCertificate": 5 })]);
    const a2 = await (await attention()).json();
    expect(a2.leadDays).toBe(5);
    expect(a2.items.map((p: { id: string }) => p.id)).toEqual([ids.expired]);
    await pool.query(`DELETE FROM "OrgConfig" WHERE "orgId" = $1`, [ORG]);
  });

  it("(3) update on the merged row; a cancelled policy is frozen; a dispatcher reads but cannot write", async () => {
    expect((await patch(jsonRequest(`/api/safety/insurance/${ids.active}`, "PATCH", { effectiveOn: day(250) }), ctx(ids.active))).status).toBe(422);
    expect((await patch(jsonRequest(`/api/safety/insurance/${ids.active}`, "PATCH", { deductibleCents: 250000, certificateHolders: [] }), ctx(ids.active))).status).toBe(200);
    const row = await (await read(jsonRequest(`/api/safety/insurance/${ids.active}`, "GET"), ctx(ids.active))).json();
    expect(row.policy).toMatchObject({ deductibleCents: 250000, certificateHolders: [] });
    expect((await patch(jsonRequest(`/api/safety/insurance/${ids.cancelled}`, "PATCH", { notes: "x" }), ctx(ids.cancelled))).status).toBe(409);
    expect((await cancel(jsonRequest(`/api/safety/insurance/${ids.cancelled}/cancel`, "POST", { cancelledOn: day(0), cancellationReason: "again" }), ctx(ids.cancelled))).status).toBe(409);
    asOrg(ORG, "dispatcher");
    expect((await list(jsonRequest("/api/safety/insurance", "GET"))).status).toBe(200);
    expect((await create(jsonRequest("/api/safety/insurance", "POST", { ...base, coverageKind: "Other", effectiveOn: day(0), expiresOn: day(10) }))).status).toBe(403);
    asOrg(ORG);
  });

  it("(4) another org sees nothing and 404s (C-6); the audit trail names every mutation", async () => {
    asOrg(ORG2);
    expect((await (await list(jsonRequest("/api/safety/insurance?includeEnded=1", "GET"))).json()).items).toEqual([]);
    expect((await read(jsonRequest(`/api/safety/insurance/${ids.active}`, "GET"), ctx(ids.active))).status).toBe(404);
    expect((await patch(jsonRequest(`/api/safety/insurance/${ids.active}`, "PATCH", { notes: "x" }), ctx(ids.active))).status).toBe(404);
    asOrg(ORG);
    const audit = await pool.query<{ action: string; n: number }>(`SELECT action, count(*)::int AS n FROM "AuditLog" WHERE "orgId" = $1 AND action LIKE 'insurance.%' GROUP BY action ORDER BY action`, [ORG]);
    expect(Object.fromEntries(audit.rows.map((r) => [r.action, r.n]))).toEqual({ "insurance.policy.cancel": 1, "insurance.policy.create": 5, "insurance.policy.update": 1 });
  });
});
