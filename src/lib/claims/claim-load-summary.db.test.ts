import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { insertClaimRow, seedClaimEvidenceFixture, teardownClaimEvidenceFixture, type ClaimEvidenceFixtureIds } from "./claim-db-fixtures";

const RUN = `sum_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const session = { orgId: `${RUN}_org`, role: "dispatcher", email: "d@example.test", userId: `u_${RUN}` };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { GET } from "@/app/api/claims/route";

/**
 * §8.21 — R1-F6: the load summary reaches the wire through the REAL GET
 * handler and `JSON.parse(await res.text())` — a BigInt from a `$queryRaw`
 * count(*)/sum() would throw "Do not know how to serialize a BigInt" here.
 * C-5: `approvedCents` is null (never 0) when nothing is adjudicated.
 * Falsify: replace tx.claim.aggregate with a $queryRaw count(*)::bigint →
 * res.text() throws → red.
 */
const URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");

describe.skipIf(!URL)("claimLoadSummary through GET /api/claims?loadId= (R1-F6, C-5)", () => {
  let owner: pg.Client;
  let ids: ClaimEvidenceFixtureIds;
  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedClaimEvidenceFixture(owner, RUN);
    await insertClaimRow(owner, ids, { id: `${RUN}_open`, claimNumber: "CLM-202608-0001", status: "Open", claimedAmountCents: 100000 });
    await insertClaimRow(owner, ids, { id: `${RUN}_appr`, claimNumber: "CLM-202608-0002", status: "Approved", claimedAmountCents: 150000, approvedAmountCents: 150000 });
    await insertClaimRow(owner, ids, { id: `${RUN}_void`, claimNumber: "CLM-202608-0003", status: "Voided", claimedAmountCents: 999999, voidedAt: new Date(), voidReason: "x" });
  });
  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [ids.org]);
    await owner.end();
  });

  const get = (loadId: string) => GET(new NextRequest(`http://local/api/claims?loadId=${encodeURIComponent(loadId)}`));

  it("serializes (no BigInt) and excludes the voided claim: liveCount 2, adjudicatedCount 1, claimed 250000, approved 150000", async () => {
    const res = await get(ids.load);
    expect(res.status).toBe(200);
    const body = JSON.parse(await res.text());
    expect(body.loadSummary).toEqual({ liveCount: 2, adjudicatedCount: 1, claimedCents: 250000, approvedCents: 150000 });
    expect(body.items.map((i: { id: string }) => i.id).sort()).toEqual([`${RUN}_appr`, `${RUN}_open`, `${RUN}_void`].sort());
  });

  it("with the Approved claim voided too → approvedCents null, adjudicatedCount 0 (C-5: null, never 0)", async () => {
    await owner.query(`UPDATE "Claim" SET status = 'Voided', "voidedAt" = now(), "voidReason" = 'x' WHERE id = $1`, [`${RUN}_appr`]);
    const body = JSON.parse(await (await get(ids.load)).text());
    expect(body.loadSummary).toEqual({ liveCount: 1, adjudicatedCount: 0, claimedCents: 100000, approvedCents: null });
  });

  it("a load with zero claims → { liveCount: 0, adjudicatedCount: 0, claimedCents: 0, approvedCents: null }", async () => {
    const body = JSON.parse(await (await get(`${RUN}_no_such_load`)).text());
    expect(body.loadSummary).toEqual({ liveCount: 0, adjudicatedCount: 0, claimedCents: 0, approvedCents: null });
    expect(body.items).toEqual([]);
  });
});
