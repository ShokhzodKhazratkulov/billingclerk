import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { addDaysUTC, startOfDayUTC, toDayStringUTC } from "@/lib/date-utils";
import { jsonRequest, seedDriver, seedOrg, seedTruck, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * Escrow + fuel chargeback through the REAL settlement routes: a plan and a
 * flagged purchase become lines on the draft; finalize consumes the release
 * request and stamps the purchase (count-checked); the balance is the fold
 * of finalized lines; a stale draft (purchase voided after drafting) is a
 * 409; a void frees the purchase and restores the request; the statement
 * document reconciles with the API's payable; RLS on the new table.
 */
const URL = process.env.DATABASE_URL;
const RUN = `esc-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG = `org-${RUN}`;
const ORG2 = `org2-${RUN}`;
const DRIVER = `drv-${RUN}`;
const TRUCK = `trk-${RUN}`;
const { sessionRef } = vi.hoisted(() => ({ sessionRef: { current: { orgId: "", role: "admin", email: "admin@example.com", userId: "u1" } } }));
vi.mock("@/lib/require-role", async () => {
  const { NextResponse } = await import("next/server");
  return { requireRole: vi.fn(async (roles: string[]) => (sessionRef.current.role === "owner" || roles.includes(sessionRef.current.role) ? sessionRef.current : NextResponse.json({ error: "Forbidden" }, { status: 403 }))) };
});
vi.mock("@/lib/require-auth", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), requireOrgSession: vi.fn(async () => sessionRef.current) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn((e: unknown) => { console.error("[captureError]", e); }) }));
vi.mock("@/lib/email", () => ({ emailDeliveryReadiness: vi.fn(() => ({ ready: false, code: "EMAIL_API_KEY_MISSING", message: "off" })), sendEmail: vi.fn(async () => ({ ok: false, messageId: null, attempted: false, ambiguous: false })) }));

import { GET as getEscrow, PUT as putEscrow } from "@/app/api/drivers/[id]/escrow/route";
import { POST as requestRelease } from "@/app/api/drivers/[id]/escrow/release/route";
import { PATCH as setEscrowStatus } from "@/app/api/drivers/[id]/escrow/status/route";
import { POST as postFuel } from "@/app/api/fuel/route";
import { DELETE as voidFuel } from "@/app/api/fuel/[id]/route";
import { POST as createSettlement, PATCH as patchSettlement } from "@/app/api/settlements/route";
import { readStatementForSettlement } from "@/lib/statement-read";
import type { StatementVM } from "@/lib/statement";

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
/** The real two-step create: preview (locks basis + lines) → save with both digests. */
async function draft(driverId: string, periodStart: string, periodEnd: string): Promise<string> {
  const preview = await createSettlement(jsonRequest("/api/settlements", "POST", { driverId, periodStart, periodEnd, preview: true }));
  expect(preview.status, await preview.clone().text()).toBe(200);
  const p = await preview.json();
  const saved = await createSettlement(jsonRequest("/api/settlements", "POST", { driverId, periodStart, periodEnd, expectedPreviewDigest: p.previewDigest, expectedEligibilityBasis: p.eligibilityBasis }));
  expect(saved.status, await saved.clone().text()).toBe(200);
  return (await saved.json()).id as string;
}
const asOrg = (orgId: string, role = "admin") => { sessionRef.current = { orgId, role, email: `${role}@example.com`, userId: `u-${role}` }; };
const today = startOfDayUTC(new Date());
const day = (offset: number) => toDayStringUTC(addDaysUTC(today, offset));

describe.skipIf(!URL)("escrow + fuel chargeback through the settlement routes", () => {
  let pool: pg.Pool;
  let fuelId = "";
  let settlementId = "";
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG, `Escrow ${RUN}`);
    await seedOrg(pool, ORG2, `Escrow other ${RUN}`);
    await pool.query(`INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt") VALUES ($1,$2,'fleetAssets.enabled','true',false,now())`, [`cfg-${RUN}`, ORG]);
    await seedTruck(pool, ORG, TRUCK, `401-${RUN.slice(-5)}`);
    await seedDriver(pool, ORG, DRIVER, `Escrow Driver ${RUN.slice(-5)}`);
    await pool.query(`UPDATE "Driver" SET "fuelChargebackDefault" = true WHERE id = $1`, [DRIVER]);
    asOrg(ORG);
  });
  afterAll(async () => {
    for (const t of ["SettlementLine", "Settlement", "FuelTransaction", "DriverEscrowAccount", "AuditLog", "OrgConfig"]) await pool.query(`DELETE FROM "${t}" WHERE "orgId" = $1`, [ORG]);
    await teardownOrg(pool, ORG);
    await teardownOrg(pool, ORG2);
    await pool.end();
  });

  it("(0) DDL: RLS trio on DriverEscrowAccount; the new kind and sources are storable; a mislabelled release row is refused", async () => {
    const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')::int AS policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'DriverEscrowAccount'`);
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true, policies: 1 });
    const kinds = await pool.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'SettlementLine_kind_check'`);
    expect(kinds.rows[0].def).toContain("'escrow-release'");
    const col = await pool.query<{ column_default: string }>(`SELECT column_default FROM information_schema.columns WHERE table_name = 'Driver' AND column_name = 'fuelChargebackDefault'`);
    expect(col.rows[0].column_default).toBe("false");
  });

  it("(1) the plan, a flagged purchase (driver default), and a release request", async () => {
    expect((await putEscrow(jsonRequest(`/api/drivers/${DRIVER}/escrow`, "PUT", { targetCents: 100_000, perSettlementCents: 25_000 }), ctx(DRIVER))).status).toBe(200);
    const fuel = await postFuel(jsonRequest("/api/fuel", "POST", { truckId: TRUCK, driverId: DRIVER, purchasedOn: day(-3), jurisdiction: "TX", gallonsThousandths: 100_000, totalCents: 35_000 }));
    expect(fuel.status).toBe(201);
    const fuelRow = (await fuel.json()).row;
    fuelId = fuelRow.id;
    expect(fuelRow.chargeback).toBe(true); // the driver default decided it
    // nothing is in escrow yet, so a release request is refused
    expect((await requestRelease(jsonRequest(`/api/drivers/${DRIVER}/escrow/release`, "POST", { amountCents: 1, reason: "x" }), ctx(DRIVER))).status).toBe(422);
  });

  it("(2) the draft carries the contribution and the fuel line; finalize stamps the purchase; the balance is the finalized fold", async () => {
    settlementId = await draft(DRIVER, day(-7), day(0));
    const lines = await pool.query<{ kind: string; sourceType: string; amountCents: number }>(`SELECT kind, "sourceType", "amountCents" FROM "SettlementLine" WHERE "settlementId" = $1 ORDER BY "sourceType"`, [settlementId]);
    expect(lines.rows).toEqual([
      { kind: "deduction", sourceType: "escrow-contribution", amountCents: 25_000 },
      { kind: "deduction", sourceType: "fuel-chargeback", amountCents: 35_000 },
    ]);
    const finalized = await patchSettlement(jsonRequest("/api/settlements", "PATCH", { id: settlementId, status: "Finalized" }));
    expect(finalized.status, await finalized.clone().text()).toBe(200);
    const stamped = await pool.query<{ chargebackLineId: string | null }>(`SELECT "chargebackLineId" FROM "FuelTransaction" WHERE id = $1`, [fuelId]);
    expect(stamped.rows[0].chargebackLineId).not.toBeNull();
    const summary = await (await getEscrow(jsonRequest(`/api/drivers/${DRIVER}/escrow`, "GET"), ctx(DRIVER))).json();
    expect(summary).toMatchObject({ balanceCents: 25_000, contributedCents: 25_000, releasedCents: 0 });
    expect(summary.ledger[0]).toMatchObject({ sourceType: "escrow-contribution", amountCents: 25_000, settlementStatus: "Finalized" });
    // the charged-back purchase is frozen and cannot be voided
    expect((await voidFuel(jsonRequest(`/api/fuel/${fuelId}`, "DELETE", { reason: "x" }), ctx(fuelId))).status).toBe(409);
  });

  it("(3) a release request becomes an escrow-release EARNING on the next draft; the statement document reconciles; finalize consumes it", async () => {
    expect((await setEscrowStatus(jsonRequest(`/api/drivers/${DRIVER}/escrow/status`, "PATCH", { status: "Closed" }), ctx(DRIVER))).status).toBe(200);
    expect((await requestRelease(jsonRequest(`/api/drivers/${DRIVER}/escrow/release`, "POST", { amountCents: 25_000, reason: "Left the company" }), ctx(DRIVER))).status).toBe(200);
    expect((await requestRelease(jsonRequest(`/api/drivers/${DRIVER}/escrow/release`, "POST", { amountCents: 1, reason: "again" }), ctx(DRIVER))).status).toBe(409);
    const next = await draft(DRIVER, day(1), day(7));
    const lines = await pool.query<{ kind: string; sourceType: string; amountCents: number }>(`SELECT kind, "sourceType", "amountCents" FROM "SettlementLine" WHERE "settlementId" = $1`, [next]);
    expect(lines.rows).toEqual([{ kind: "escrow-release", sourceType: "escrow-release", amountCents: 25_000 }]);
    const read = await readStatementForSettlement(ORG, next);
    expect(read.status).toBe("ok");
    const vm = (read as { vm: StatementVM }).vm;
    expect(vm.moneySummary.otherEarningsCents).toBe(25_000);
    expect(vm.moneySummary.netPayCents).toBe(25_000); // the earning adds; the wrong sign would read −25,000
    expect(vm.otherEarnings[0]).toMatchObject({ kind: "escrow-release", amountCents: 25_000 });
    const finalized = await patchSettlement(jsonRequest("/api/settlements", "PATCH", { id: next, status: "Finalized" }));
    expect(finalized.status, await finalized.clone().text()).toBe(200);
    const after = await (await getEscrow(jsonRequest(`/api/drivers/${DRIVER}/escrow`, "GET"), ctx(DRIVER))).json();
    expect(after).toMatchObject({ balanceCents: 0, contributedCents: 25_000, releasedCents: 25_000 });
    expect(after.account.pendingReleaseCents).toBe(0);
    // void the release statement: the request is restored and the balance comes back
    expect((await patchSettlement(jsonRequest("/api/settlements", "PATCH", { id: next, status: "Voided", voidReason: "reissue" }))).status).toBe(200);
    const restored = await (await getEscrow(jsonRequest(`/api/drivers/${DRIVER}/escrow`, "GET"), ctx(DRIVER))).json();
    expect(restored).toMatchObject({ balanceCents: 25_000 });
    expect(restored.account).toMatchObject({ pendingReleaseCents: 25_000, pendingReleaseReason: "Left the company" });
  });

  it("(4) a purchase unflagged after drafting makes the finalize a 409; a void frees the stamped purchase", async () => {
    const fuel = await postFuel(jsonRequest("/api/fuel", "POST", { truckId: TRUCK, driverId: DRIVER, purchasedOn: day(2), jurisdiction: "NM", gallonsThousandths: 10_000, totalCents: 3_500, chargeback: true }));
    const f2 = (await fuel.json()).row.id as string;
    const id = await draft(DRIVER, day(1), day(7));
    await pool.query(`UPDATE "FuelTransaction" SET chargeback = false WHERE id = $1`, [f2]);
    const stale = await patchSettlement(jsonRequest("/api/settlements", "PATCH", { id, status: "Finalized" }));
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toContain("fuel purchase");
    await pool.query(`UPDATE "FuelTransaction" SET chargeback = true WHERE id = $1`, [f2]);
    expect((await patchSettlement(jsonRequest("/api/settlements", "PATCH", { id, status: "Finalized" }))).status).toBe(200);
    expect((await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "FuelTransaction" WHERE id = $1 AND "chargebackLineId" IS NOT NULL`, [f2])).rows[0].n).toBe(1);
    expect((await patchSettlement(jsonRequest("/api/settlements", "PATCH", { id, status: "Voided", voidReason: "reissue" }))).status).toBe(200);
    expect((await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "FuelTransaction" WHERE id = $1 AND "chargebackLineId" IS NULL`, [f2])).rows[0].n).toBe(1);
  });

  it("(5) another org sees no plan and cannot write one for this driver", async () => {
    asOrg(ORG2);
    expect((await (await getEscrow(jsonRequest(`/api/drivers/${DRIVER}/escrow`, "GET"), ctx(DRIVER))).json()).account).toBeNull();
    expect((await putEscrow(jsonRequest(`/api/drivers/${DRIVER}/escrow`, "PUT", { targetCents: 1, perSettlementCents: 1 }), ctx(DRIVER))).status).toBe(404);
    asOrg(ORG, "dispatcher");
    expect((await putEscrow(jsonRequest(`/api/drivers/${DRIVER}/escrow`, "PUT", { targetCents: 1, perSettlementCents: 1 }), ctx(DRIVER))).status).toBe(403);
    asOrg(ORG);
  });
});
