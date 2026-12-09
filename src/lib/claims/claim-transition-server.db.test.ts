import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { insertClaimRow, seedClaimEvidenceFixture, teardownClaimEvidenceFixture, type ClaimEvidenceFixtureIds } from "./claim-db-fixtures";

const RUN = `tr_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const session = { orgId: `${RUN}_org`, role: "admin", email: "a@example.test", userId: `u_${RUN}` };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { PATCH } from "@/app/api/claims/[id]/route";

/**
 * §8.6 DB half — C-2 through the REAL PATCH handler: Closed → Submitted is
 * 409 illegal-transition with the row and version unchanged; Submitted →
 * Approved without an amount is 422 unchanged; with "1,500.00" → 200,
 * approvedAmountCents 150000, adjudicatedAt set, an AuditLog row
 * claim.approved in the same tx; a stale expectedVersion → 409
 * { currentVersion }; a dispatcher attempting Approved → 403 unchanged.
 * Falsify: delete the canTransitionClaim check in transitionClaim → Closed
 * → Submitted returns 200.
 */
const URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");

describe.skipIf(!URL)("claim transitions through PATCH /api/claims/[id] (C-2)", () => {
  let owner: pg.Client;
  let ids: ClaimEvidenceFixtureIds;
  const open = `${RUN}_open`;
  const closed = `${RUN}_closed`;
  const patch = (id: string, body: unknown) =>
    PATCH(new NextRequest(`http://local/api/claims/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  const row = async (id: string) => (await owner.query<{ status: string; version: number; approvedAmountCents: number | null; adjudicatedAt: Date | null; submittedAt: Date | null }>(`SELECT status, version, "approvedAmountCents", "adjudicatedAt", "submittedAt" FROM "Claim" WHERE id = $1`, [id])).rows[0];

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedClaimEvidenceFixture(owner, RUN);
    await insertClaimRow(owner, ids, { id: open, claimNumber: "CLM-202608-0001", status: "Open" });
    await insertClaimRow(owner, ids, { id: closed, claimNumber: "CLM-202608-0002", status: "Closed", approvedAmountCents: 0 });
  });
  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [ids.org]);
    await owner.end();
    session.role = "admin";
  });

  it("Closed → Submitted is 409 illegal-transition; row + version unchanged", async () => {
    const before = await row(closed);
    const res = await patch(closed, { action: "transition", expectedVersion: before.version, to: "Submitted" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "illegal-transition", from: "Closed", to: "Submitted", allowed: [] });
    expect(await row(closed)).toEqual(before);
  });

  it("Open → Submitted stamps submittedAt; Submitted → Approved without an amount is 422 unchanged", async () => {
    const submit = await patch(open, { action: "transition", expectedVersion: 0, to: "Submitted" });
    expect(submit.status).toBe(200);
    const afterSubmit = await row(open);
    expect(afterSubmit.status).toBe("Submitted");
    expect(afterSubmit.version).toBe(1);
    expect(afterSubmit.submittedAt).not.toBeNull();
    const res = await patch(open, { action: "transition", expectedVersion: 1, to: "Approved" });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "approved-amount-required" });
    expect(await row(open)).toEqual(afterSubmit);
  });

  it("a dispatcher attempting Approved is 403 and nothing changes", async () => {
    session.role = "dispatcher";
    const before = await row(open);
    const res = await patch(open, { action: "transition", expectedVersion: 1, to: "Approved", approvedAmountCents: "1,500.00" });
    expect(res.status).toBe(403);
    expect(await row(open)).toEqual(before);
    session.role = "admin";
  });

  it("a stale expectedVersion is 409 { currentVersion } and nothing changes", async () => {
    const before = await row(open);
    const res = await patch(open, { action: "transition", expectedVersion: 0, to: "Approved", approvedAmountCents: "1,500.00" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "stale-version", currentVersion: 1 });
    expect(await row(open)).toEqual(before);
  });

  it('Submitted → Approved with "1,500.00" → 200, approvedAmountCents 150000, adjudicatedAt set, AuditLog claim.approved committed', async () => {
    const res = await patch(open, { action: "transition", expectedVersion: 1, to: "Approved", approvedAmountCents: "1,500.00" });
    expect(res.status).toBe(200);
    const after = await row(open);
    expect(after).toMatchObject({ status: "Approved", version: 2, approvedAmountCents: 150000 });
    expect(after.adjudicatedAt).not.toBeNull();
    const audit = await owner.query<{ changes: string }>(`SELECT changes FROM "AuditLog" WHERE "orgId" = $1 AND action = 'claim.approved' AND "entityId" = $2`, [ids.org, open]);
    expect(audit.rowCount).toBe(1);
    expect(JSON.parse(audit.rows[0].changes)).toMatchObject({ before: { status: "Submitted", approvedAmountCents: null }, after: { status: "Approved", approvedAmountCents: 150000 } });
  });
});
