import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { insertClaimLinkRow, insertClaimRow, seedClaimEvidenceFixture, teardownClaimEvidenceFixture, type ClaimEvidenceFixtureIds } from "./claim-db-fixtures";

const RUN = `rs_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const session = { orgId: `${RUN}_org`, role: "admin", email: "a@example.test", userId: `u_${RUN}` };
const guard = vi.hoisted(() => ({ loadCountOverride: null as number | null }));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ ok: true })), rateLimitedResponse: vi.fn() }));
// (iii)/(iv) "with the blocker's claim count mocked to 0" — override ONLY countClaimsOnLoad; the void guard keeps the real read.
vi.mock("@/lib/claims/claim-evidence-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/claims/claim-evidence-guard")>();
  return {
    ...actual,
    countClaimsOnLoad: async (...args: Parameters<typeof actual.countClaimsOnLoad>) =>
      guard.loadCountOverride ?? actual.countClaimsOnLoad(...args),
  };
});
// (ii) the forced FK path: the public damage DELETE with the token resolved
// and the sign guard mocked off, so its deleteMany reaches the RESTRICT FK.
const forced = vi.hoisted(() => ({ inspectionId: "", orgId: "" }));
vi.mock("@/lib/inspection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inspection")>();
  return {
    ...actual,
    resolveInspectionToken: vi.fn(async () => ({ state: "ok", tokenId: "tok", orgId: forced.orgId, inspectionId: forced.inspectionId, phase: "Delivery" })),
  };
});
vi.mock("@/lib/inspection-condition-reconcile", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inspection-condition-reconcile")>();
  return { ...actual, damageDeleteOutcome: () => "delete" as const };
});

import { NextRequest } from "next/server";
import { PATCH as voidRoute } from "@/app/api/loads/inspections/route";
import { DELETE as loadDelete } from "@/lib/loads/route-handlers";
import { DELETE as damageDelete } from "@/app/api/inspect/damage/route";
import { PATCH as claimPatch } from "@/app/api/claims/[id]/route";

/**
 * §8.3 — F-6 / C-28, the real refusals on the paths that can actually pull
 * a claim's evidence or subject from under it:
 *  (i)   raw DELETE of a linked InspectionDamage / the cited LoadInspection → a RESTRICT refusal
 *        (SQLSTATE 23503 on PostgreSQL 16, 23001 restrict_violation on PostgreSQL 18 = production);
 *  (ii)  PATCH void on the cited inspection → 409 inspection_cited_by_claim, row still non-void;
 *        the public damage DELETE with the sign guard mocked off → 409 damage_cited_by_claim, never 500;
 *  (iii) a VOIDED claim on a Pending load: DELETE /api/loads → 409 naming "1 claim", Load present;
 *        with countClaimsOnLoad mocked to 0 the FK fires → STILL 409 (the catch mapping), never 500;
 *  (iv)  a claim citing a VEHICLE on a load with NO inspection: raw DELETE of the Vehicle → 23503
 *        (the FK the vehicles route would meet; the writer's refusal and the route's mapping are
 *        pinned in vehicle-writer.test.ts and orders/[id]/vehicles/route.test.ts);
 *  (v)   void the claim → the inspection void now SUCCEEDS (LIVE-only guard) while the load delete
 *        still refuses (ANY-status guard) — the R-8 asymmetry.
 * Falsify: delete the guard call from the void route → (ii) returns 200; filter countClaimsOnLoad
 * by LIVE statuses → (iii) returns 200 then 500; drop the claim count from hasProtectedEvidence →
 * the vehicle-writer unit case is red.
 */
const URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");

describe.skipIf(!URL)("claim evidence RESTRICT surfacing (F-6, C-28)", () => {
  let owner: pg.Client;
  let ids: ClaimEvidenceFixtureIds;
  let bare: ClaimEvidenceFixtureIds; // a second load with NO inspection, for (iv)
  const claimId = `${RUN}_claim`;
  const json = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedClaimEvidenceFixture(owner, RUN);
    session.orgId = ids.org;
    forced.orgId = ids.org;
    forced.inspectionId = ids.inspection;
    await insertClaimRow(owner, ids, { id: claimId, claimNumber: "CLM-202608-0001" });
    await insertClaimLinkRow(owner, ids.org, { id: `${RUN}_link`, claimId, damageId: ids.deliveryMark, vehicleId: ids.vehicle, phase: "Delivery", damageCodeSnapshot: "MD" });
    // (iv): a second org-A load/vehicle with NO inspection, claim cites the vehicle.
    bare = await seedClaimEvidenceFixture(owner, `${RUN}_bare`);
    await owner.query(`DELETE FROM "InspectionDamage" WHERE "inspectionId" = $1`, [bare.inspection]);
    await owner.query(`DELETE FROM "LoadInspection" WHERE id = $1`, [bare.inspection]);
  });
  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [ids.org, bare.org]);
    await owner.end();
  });

  it("(i) raw DELETE of a linked mark → 23503 ClaimDamageLink_orgId_damageId_fkey; of the cited inspection → 23503", async () => {
    await expect(owner.query(`DELETE FROM "InspectionDamage" WHERE id = $1`, [ids.deliveryMark])).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|23001)$/), constraint: "ClaimDamageLink_orgId_damageId_fkey" });
    await expect(owner.query(`DELETE FROM "LoadInspection" WHERE id = $1`, [ids.inspection])).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|23001)$/) });
  });

  it("(ii) PATCH void on the cited inspection → 409 inspection_cited_by_claim; the row stays non-void", async () => {
    const res = await voidRoute(new NextRequest("http://local/api/loads/inspections", json("PATCH", { id: ids.inspection, action: "void", voidReason: "redo" })));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "inspection_cited_by_claim" });
    const row = await owner.query<{ status: string }>(`SELECT status FROM "LoadInspection" WHERE id = $1`, [ids.inspection]);
    expect(row.rows[0].status).toBe("Completed");
  });

  it("(ii) the public damage DELETE with the sign guard mocked off meets the FK → 409 damage_cited_by_claim, never 500; the mark survives", async () => {
    const res = await damageDelete(new NextRequest(`http://local/api/inspect/damage?token=t&id=${ids.deliveryMark}`, { method: "DELETE" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "damage_cited_by_claim" });
    expect((await owner.query(`SELECT id FROM "InspectionDamage" WHERE id = $1`, [ids.deliveryMark])).rowCount).toBe(1);
  });

  it("(iii) a VOIDED claim on a Pending load: DELETE /api/loads → 409 naming 1 claim, Load present; with the count mocked to 0 the FK fires → still 409", async () => {
    const voided = `${RUN}_voided_claim`;
    // The delete route only touches LEGACY-shaped loads (orderId = p6o_<loadId>),
    // so this fixture lets the P6 mirror trigger mint the order + placeholder vehicle.
    const load2 = await seedClaimEvidenceFixture(owner, `${RUN}_l2`, { legacyMirror: true });
    try {
      await insertClaimRow(owner, load2, { id: voided, claimNumber: "CLM-202608-0007", status: "Voided", voidedAt: new Date(), voidReason: "x", cite: false });
      await owner.query(`UPDATE "Claim" SET "loadId" = $1, "vehicleId" = $2, "orderId" = $3 WHERE id = $4`, [load2.load, load2.vehicle, load2.order, voided]);
      session.orgId = load2.org;

      const res = await loadDelete(new NextRequest(`http://local/api/loads?id=${load2.load}`, { method: "DELETE" }));
      expect(res.status).toBe(409);
      // The BLOCKER refused (no `code`): the ANY-status count saw the voided claim before any FK could fire.
      expect(await res.json()).toEqual({ error: expect.stringMatching(/1 claim/) });
      expect((await owner.query(`SELECT id FROM "Load" WHERE id = $1`, [load2.load])).rowCount).toBe(1);

      guard.loadCountOverride = 0;
      const forcedRes = await loadDelete(new NextRequest(`http://local/api/loads?id=${load2.load}`, { method: "DELETE" }));
      guard.loadCountOverride = null;
      expect(forcedRes.status).toBe(409);
      // The FK backstop refused (`code` present) — never a 500.
      expect(await forcedRes.json()).toEqual({
        error: expect.stringMatching(/claim or accident history/),
        code: "retained_history_restrict_fk",
      });
      expect((await owner.query(`SELECT id FROM "Load" WHERE id = $1`, [load2.load])).rowCount).toBe(1);
    } finally {
      session.orgId = ids.org;
      await teardownClaimEvidenceFixture(owner, [load2.org]);
    }
  });

  it("(iv) a claim citing a vehicle on a load with NO inspection: raw DELETE of the Vehicle → 23503 Claim_orgId_vehicleId_fkey (the FK the vehicles route fronts)", async () => {
    await insertClaimRow(owner, bare, { id: `${RUN}_bare_claim`, claimNumber: "CLM-202608-0003", cite: false });
    await owner.query(`UPDATE "Claim" SET "loadId" = $1, "vehicleId" = $2 WHERE id = $3`, [bare.load, bare.vehicle, `${RUN}_bare_claim`]);
    await expect(owner.query(`DELETE FROM "Vehicle" WHERE id = $1`, [bare.vehicle])).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|23001)$/), constraint: "Claim_orgId_vehicleId_fkey" });
    // Voiding the claim does NOT free the vehicle — the FK is status-blind.
    await owner.query(`UPDATE "Claim" SET status = 'Voided', "voidedAt" = now(), "voidReason" = 'x' WHERE id = $1`, [`${RUN}_bare_claim`]);
    await expect(owner.query(`DELETE FROM "Vehicle" WHERE id = $1`, [bare.vehicle])).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|23001)$/), constraint: "Claim_orgId_vehicleId_fkey" });
  });

  it("(v) void the claim through the real PATCH → the inspection void now SUCCEEDS (LIVE-only guard, R-8 asymmetry)", async () => {
    const res = await claimPatch(new NextRequest(`http://local/api/claims/${claimId}`, json("PATCH", { action: "transition", expectedVersion: 0, to: "Voided", reason: "filed in error" })), { params: Promise.resolve({ id: claimId }) });
    expect(res.status).toBe(200);
    const voidRes = await voidRoute(new NextRequest("http://local/api/loads/inspections", json("PATCH", { id: ids.inspection, action: "void", voidReason: "redo" })));
    expect(voidRes.status).toBe(200);
    const row = await owner.query<{ status: string }>(`SELECT status FROM "LoadInspection" WHERE id = $1`, [ids.inspection]);
    expect(row.rows[0].status).toBe("Voided");
    // …while the link row (history) still binds the mark: the FK is status-blind.
    await expect(owner.query(`DELETE FROM "InspectionDamage" WHERE id = $1`, [ids.deliveryMark])).rejects.toMatchObject({ code: expect.stringMatching(/^(23503|23001)$/) });
  });
});
