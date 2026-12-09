import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, addClaimCost, voidClaimCost } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "dispatcher", email: "d@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    addClaimCost: vi.fn(),
    voidClaimCost: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/claims/claim-costs", () => ({ addClaimCost, voidClaimCost }));

import { NextRequest, NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { PATCH, POST } from "./route";

const params = { params: Promise.resolve({ id: "claim_1" }) };
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;
const json = (method: string, body: unknown) =>
  new NextRequest("http://local/api/claims/claim_1/costs", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("POST /api/claims/[id]/costs", () => {
  const body = { expectedVersion: 1, category: "Repair", direction: "Cost", amountCents: "1,500.00", description: "Bumper repaint" };

  it("201 with the magnitude converted once and the direction passed through as the sign discriminator", async () => {
    addClaimCost.mockResolvedValue({ ok: true, cost: { id: "k1" }, version: 2 });
    const res = await POST(json("POST", body), params);
    expect(res.status).toBe(201);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(addClaimCost).toHaveBeenCalledWith(
      expect.anything(), "org_1", "claim_1", 1,
      { category: "Repair", direction: "Cost", amountCents: 150000, description: "Bumper repaint", vendor: null, incurredOn: null },
      expect.objectContaining({ route: "POST /api/claims/[id]/costs" })
    );
  });

  it("400 on an unknown direction/category, a comma-decimal amount, or a missing amount — writer not called", async () => {
    expect((await POST(json("POST", { ...body, direction: "Refund" }), params)).status).toBe(400);
    expect((await POST(json("POST", { ...body, category: "Bribe" }), params)).status).toBe(400);
    expect((await POST(json("POST", { ...body, amountCents: "1500,00" }), params)).status).toBe(400);
    expect((await POST(json("POST", { ...body, amountCents: "" }), params)).status).toBe(400);
    expect(addClaimCost).not.toHaveBeenCalled();
  });

  it("$0 is a legal magnitude (a 'no charge' record), −5 is not", async () => {
    addClaimCost.mockResolvedValue({ ok: true, cost: { id: "k1" }, version: 2 });
    expect((await POST(json("POST", { ...body, amountCents: 0 }), params)).status).toBe(201);
    expect(addClaimCost).toHaveBeenCalledWith(expect.anything(), "org_1", "claim_1", 1, expect.objectContaining({ amountCents: 0 }), expect.anything());
    expect((await POST(json("POST", { ...body, amountCents: -5 }), params)).status).toBe(400);
  });

  it("not-editable / stale-version → 409; readonly / driver → 403; MoneyError → 400", async () => {
    addClaimCost.mockResolvedValue({ ok: false, refusal: { code: "not-editable", status: 409, detail: { status: "Approved" } } });
    expect((await POST(json("POST", body), params)).status).toBe(409);
    addClaimCost.mockResolvedValue({ ok: false, refusal: { code: "stale-version", status: 409, detail: { currentVersion: 3 } } });
    expect((await POST(json("POST", body), params)).status).toBe(409);
    addClaimCost.mockRejectedValue(new MoneyError("bad"));
    expect((await POST(json("POST", body), params)).status).toBe(400);
    requireRole.mockResolvedValue(forbidden());
    expect((await POST(json("POST", body), params)).status).toBe(403);
  });
});

describe("PATCH /api/claims/[id]/costs", () => {
  it("voids with a reason; 404 cost-not-found; 409 cost-already-voided", async () => {
    voidClaimCost.mockResolvedValue({ ok: true, cost: { id: "k1", voidedAt: "2026-08-29T00:00:00.000Z" }, version: 3 });
    const res = await PATCH(json("PATCH", { action: "void", expectedVersion: 2, costId: "k1", reason: "duplicate entry" }), params);
    expect(res.status).toBe(200);
    expect(voidClaimCost).toHaveBeenCalledWith(expect.anything(), "org_1", "claim_1", 2, "k1", "duplicate entry", expect.anything());
    voidClaimCost.mockResolvedValue({ ok: false, refusal: { code: "cost-not-found", status: 404 } });
    expect((await PATCH(json("PATCH", { action: "void", expectedVersion: 2, costId: "k9", reason: "x" }), params)).status).toBe(404);
    voidClaimCost.mockResolvedValue({ ok: false, refusal: { code: "cost-already-voided", status: 409 } });
    expect((await PATCH(json("PATCH", { action: "void", expectedVersion: 2, costId: "k1", reason: "x" }), params)).status).toBe(409);
    expect((await PATCH(json("PATCH", { action: "void", expectedVersion: 2, costId: "k1" }), params)).status).toBe(400);
  });
});
