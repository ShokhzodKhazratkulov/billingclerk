import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { insertClaimRow, seedClaimEvidenceFixture, teardownClaimEvidenceFixture, type ClaimEvidenceFixtureIds } from "./claim-db-fixtures";

const RUN = `xorg_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const session = { orgId: `${RUN}_a_org`, role: "admin", email: "a@example.test", userId: `u_${RUN}` };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { POST as createRoute } from "@/app/api/claims/route";
import { PATCH as patchRoute } from "@/app/api/claims/[id]/route";
import { POST as linkRoute } from "@/app/api/claims/[id]/damages/route";
import { POST as costRoute } from "@/app/api/claims/[id]/costs/route";
import { withOrg } from "@/lib/with-org";
import { attachRepairInvoice } from "./claim-evidence";
import type { ClaimActor } from "./claim";

/**
 * §8.4 — C-6. Two orgs A/B with a signed inspection + damage each. Through
 * the REAL handlers as org A: create on B's loadId; create citing B's
 * inspectionId; link B's damageId to A's own claim; set customerId to B's
 * customer; add a cost to B's claim id. Each answers 404 with the SAME
 * body shape as a nonexistent id, and the row counts scoped to the RUN are
 * unchanged after every call. Also: repairInvoiceFileKey cannot ride a
 * PATCH body (400, .strict), and the writer refuses a key outside
 * documents/claims/<orgA>/ (the upload route compensates on that refusal —
 * route.test.ts).
 *
 * NOTE: this runs on the OWNER connection (BYPASSRLS), so what it proves is
 * the APP-LAYER wall (every lookup is { id, orgId }); RLS is the independent
 * second wall proven by rls-behavior-claims.test.ts. Falsify: remove orgId
 * from the inspectionDamage.findMany where-clause in linkDamages → the
 * cross-org link succeeds here.
 */
const URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");

describe.skipIf(!URL)("claims cross-org isolation through the real handlers (C-6)", () => {
  let owner: pg.Client;
  let A: ClaimEvidenceFixtureIds;
  let B: ClaimEvidenceFixtureIds;
  const aClaim = `${RUN}_a_claim`;
  const bClaim = `${RUN}_b_claim`;
  const json = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const counts = async () => {
    const q = async (t: string) => Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "${t}" WHERE "orgId" IN ($1, $2)`, [A.org, B.org])).rows[0].n);
    return { claim: await q("Claim"), link: await q("ClaimDamageLink"), cost: await q("ClaimCost") };
  };

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    A = await seedClaimEvidenceFixture(owner, `${RUN}_a`);
    B = await seedClaimEvidenceFixture(owner, `${RUN}_b`);
    await insertClaimRow(owner, A, { id: aClaim, claimNumber: "CLM-202608-0001" });
    await insertClaimRow(owner, B, { id: bClaim, claimNumber: "CLM-202608-0001" });
  });
  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [A.org, B.org]);
    await owner.end();
  });

  it("create on B's loadId → 404 load-not-found; nothing written", async () => {
    const before = await counts();
    const res = await createRoute(new NextRequest("http://local/api/claims", json("POST", { requestId: randomUUID(), claimType: "CargoDamage", loadId: B.load, claimedAmountCents: "100.00" })));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "load-not-found" });
    expect(await counts()).toEqual(before);
  });

  it("create citing B's inspectionId (on A's own load) → 404 inspection-not-found — the same shape as a nonexistent id; nothing written", async () => {
    const before = await counts();
    const res = await createRoute(new NextRequest("http://local/api/claims", json("POST", { requestId: randomUUID(), claimType: "CargoDamage", loadId: A.load, inspectionId: B.inspection, claimedAmountCents: "100.00" })));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "inspection-not-found" });
    const ghost = await createRoute(new NextRequest("http://local/api/claims", json("POST", { requestId: randomUUID(), claimType: "CargoDamage", loadId: A.load, inspectionId: `${RUN}_nope`, claimedAmountCents: "100.00" })));
    expect(ghost.status).toBe(404);
    expect(await ghost.json()).toEqual({ error: "inspection-not-found" });
    expect(await counts()).toEqual(before);
  });

  it("create with B's customerId → 404 customer-not-found; nothing written", async () => {
    const before = await counts();
    const res = await createRoute(new NextRequest("http://local/api/claims", json("POST", { requestId: randomUUID(), claimType: "Other", loadId: A.load, customerId: B.customer, claimedAmountCents: "100.00" })));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "customer-not-found" });
    expect(await counts()).toEqual(before);
  });

  it("link B's damageId to A's own claim → 404 damage-not-on-inspection { missing }; nothing written", async () => {
    const before = await counts();
    const res = await linkRoute(new NextRequest(`http://local/api/claims/${aClaim}/damages`, json("POST", { expectedVersion: 0, damageIds: [B.deliveryMark] })), { params: Promise.resolve({ id: aClaim }) });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "damage-not-on-inspection", missing: [B.deliveryMark] });
    expect(await counts()).toEqual(before);
  });

  it("add a cost to B's claim id → 404 not-found; PATCH B's claim → 404; nothing written", async () => {
    const before = await counts();
    const cost = await costRoute(new NextRequest(`http://local/api/claims/${bClaim}/costs`, json("POST", { expectedVersion: 0, category: "Repair", direction: "Cost", amountCents: "5.00", description: "x" })), { params: Promise.resolve({ id: bClaim }) });
    expect(cost.status).toBe(404);
    expect(await cost.json()).toEqual({ error: "not-found" });
    const patch = await patchRoute(new NextRequest(`http://local/api/claims/${bClaim}`, json("PATCH", { action: "transition", expectedVersion: 0, to: "Submitted" })), { params: Promise.resolve({ id: bClaim }) });
    expect(patch.status).toBe(404);
    expect(await counts()).toEqual(before);
  });

  it("repairInvoiceFileKey cannot ride a PATCH body (400, .strict); the writer refuses a key outside documents/claims/<orgA>/", async () => {
    const res = await patchRoute(new NextRequest(`http://local/api/claims/${aClaim}`, json("PATCH", { action: "update", expectedVersion: 0, repairInvoiceFileKey: "documents/claims/x/evil.pdf" })), { params: Promise.resolve({ id: aClaim }) });
    expect(res.status).toBe(400);
    const actor: ClaimActor = { session, route: "test" };
    const foreign = await withOrg(A.org, (tx) => attachRepairInvoice(tx, A.org, aClaim, 0, A.deliveryMark, `documents/claims/${B.org}/2026/08/evil.pdf`, actor));
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.refusal).toMatchObject({ code: "link-not-found", status: 404, detail: { reason: "file-key-outside-org-namespace" } });
    const bare = await withOrg(A.org, (tx) => attachRepairInvoice(tx, A.org, aClaim, 0, A.deliveryMark, `documents/${A.org}/2026/08/wrong-segment.pdf`, actor));
    expect(bare.ok).toBe(false);
  });
});
