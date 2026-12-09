import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, transitionClaim, updateClaimFields, readClaimWithEvidence } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    transitionClaim: vi.fn(),
    updateClaimFields: vi.fn(),
    readClaimWithEvidence: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/claims/claim", () => ({ transitionClaim, updateClaimFields }));
vi.mock("@/lib/claims/claim-read", () => ({ readClaimWithEvidence }));

import { NextRequest, NextResponse } from "next/server";
import { GET, PATCH } from "./route";

const params = { params: Promise.resolve({ id: "claim_1" }) };
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

function patch(body: unknown) {
  return new NextRequest("http://local/api/claims/claim_1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  session.role = "admin";
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("GET /api/claims/[id]", () => {
  it("returns the detail with the read-role list; 404 when absent/cross-org", async () => {
    readClaimWithEvidence.mockResolvedValue({ claim: { id: "claim_1" }, links: [], costs: [], evidence: null, netCostCents: 0 });
    const res = await GET(new NextRequest("http://local/api/claims/claim_1"), params);
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    readClaimWithEvidence.mockResolvedValue(null);
    expect((await GET(new NextRequest("http://local/api/claims/claim_1"), params)).status).toBe(404);
  });
});

describe("PATCH /api/claims/[id]", () => {
  it("transition: the coarse gate is write ∪ adjudicate roles, then the BODY-dependent gate — a dispatcher may Submit but never Approve (C-2)", async () => {
    transitionClaim.mockResolvedValue({ ok: true, claim: { id: "claim_1", status: "Submitted" } });
    session.role = "dispatcher";
    const ok = await PATCH(patch({ action: "transition", expectedVersion: 0, to: "Submitted" }), params);
    expect(ok.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "admin", "accountant"]);
    expect(transitionClaim).toHaveBeenCalledWith(expect.anything(), "org_1", "claim_1", 0, "Submitted", { approvedAmountCents: null, reason: null }, expect.objectContaining({ route: "PATCH /api/claims/[id]" }));

    transitionClaim.mockClear();
    const denied = await PATCH(patch({ action: "transition", expectedVersion: 1, to: "Approved", approvedAmountCents: "1,500.00" }), params);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ need: ["admin", "accountant"], have: "dispatcher" });
    expect(transitionClaim).not.toHaveBeenCalled();
    expect(withOrg).toHaveBeenCalledTimes(1); // nothing written for the refused one
  });

  it("transition: an accountant approves with money converted once at the edge", async () => {
    session.role = "accountant";
    transitionClaim.mockResolvedValue({ ok: true, claim: { id: "claim_1", status: "Approved", approvedAmountCents: 150000 } });
    const res = await PATCH(patch({ action: "transition", expectedVersion: 1, to: "Approved", approvedAmountCents: "1,500.00" }), params);
    expect(res.status).toBe(200);
    expect(transitionClaim).toHaveBeenCalledWith(expect.anything(), "org_1", "claim_1", 1, "Approved", { approvedAmountCents: 150000, reason: null }, expect.anything());
  });

  it("transition refusals map to REFUSAL_STATUS with their detail", async () => {
    for (const [code, status, detail] of [
      ["illegal-transition", 409, { from: "Closed", to: "Submitted", allowed: [] }],
      ["stale-version", 409, { currentVersion: 4 }],
      ["approved-amount-required", 422, undefined],
      ["reason-required", 422, undefined],
      ["accident-not-found", 404, undefined],
      ["not-found", 404, undefined],
    ] as const) {
      transitionClaim.mockResolvedValue({ ok: false, refusal: { code, status, detail } });
      const res = await PATCH(patch({ action: "transition", expectedVersion: 0, to: "Submitted" }), params);
      expect(res.status, code).toBe(status);
      expect(await res.json()).toMatchObject({ error: code, ...(detail ?? {}) });
    }
  });

  it("update: fields only, .strict — approvedAmountCents/status/a subject id in the body is 400 and nothing is written", async () => {
    for (const bad of [
      { action: "update", expectedVersion: 0, approvedAmountCents: 100 },
      { action: "update", expectedVersion: 0, status: "Approved" },
      { action: "update", expectedVersion: 0, loadId: "other" },
      { action: "update", expectedVersion: 0, repairInvoiceFileKey: "documents/x" },
      { action: "bogus", expectedVersion: 0 },
    ]) {
      expect((await PATCH(patch(bad), params)).status).toBe(400);
    }
    expect(updateClaimFields).not.toHaveBeenCalled();
    expect(transitionClaim).not.toHaveBeenCalled();
  });

  it("update: converts money once, threads customerId/accidentId, and an accountant may not re-key fields", async () => {
    updateClaimFields.mockResolvedValue({ ok: true, claim: { id: "claim_1" } });
    const res = await PATCH(
      patch({
        action: "update",
        expectedVersion: 2,
        claimedAmountCents: "$500.00",
        reserveAmountCents: "",
        customerId: "cus_1",
        accidentId: "acc_1",
        description: "Scratch on hood",
      }),
      params
    );
    expect(res.status).toBe(200);
    expect(updateClaimFields).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "claim_1",
      2,
      {
        claimedAmountCents: 50000,
        reserveAmountCents: null,
        customerId: "cus_1",
        accidentId: "acc_1",
        description: "Scratch on hood",
      },
      expect.anything()
    );
    session.role = "accountant";
    updateClaimFields.mockClear();
    expect((await PATCH(patch({ action: "update", expectedVersion: 2, description: "x" }), params)).status).toBe(403);
    expect(updateClaimFields).not.toHaveBeenCalled();
  });

  it("driver / readonly → 403 from the coarse gate, nothing written", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await PATCH(patch({ action: "transition", expectedVersion: 0, to: "Submitted" }), params)).status).toBe(403);
    expect(transitionClaim).not.toHaveBeenCalled();
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("a CHECK violation surfaces as 422, a unique violation as 409, never 500", async () => {
    transitionClaim.mockRejectedValue({ code: "23514", message: "violates check constraint Claim_adjudication_check" });
    expect((await PATCH(patch({ action: "transition", expectedVersion: 0, to: "Submitted" }), params)).status).toBe(422);
    transitionClaim.mockRejectedValue({ code: "P2002" });
    expect((await PATCH(patch({ action: "transition", expectedVersion: 0, to: "Submitted" }), params)).status).toBe(409);
  });
});
