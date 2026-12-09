import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, createClaim, listClaims } = vi.hoisted(() => {
  const session = { orgId: "org_1", role: "admin", email: "admin@example.com", userId: "user_1" };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
    createClaim: vi.fn(),
    listClaims: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/claims/claim", () => ({ createClaim }));
vi.mock("@/lib/claims/claim-read", () => ({ listClaims }));

import { NextRequest, NextResponse } from "next/server";
import { MoneyError } from "@/lib/money";
import { GET, POST } from "./route";

const REQUEST_ID = "7c9f3d2e-1a4b-4c8d-9e0f-123456789abc";
const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never;

function get(query = "") {
  return new NextRequest(`http://local/api/claims${query}`);
}
function post(body: unknown) {
  return new NextRequest("http://local/api/claims", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({}));
});

describe("GET /api/claims", () => {
  it("lists with the exact read-role list (driver excluded, C-40) and threads the query", async () => {
    listClaims.mockResolvedValue({ status: "ok", page: { items: [], nextCursor: null } });
    const res = await GET(get("?loadId=load_1&accidentId=acc_1&status=Open&limit=10"));
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant", "readonly"]);
    expect(listClaims).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining({ loadId: "load_1", accidentId: "acc_1", status: "Open", limit: 10 })
    );
  });

  it("400s a bad query before touching tenant data; 400s an invalid cursor", async () => {
    expect((await GET(get("?status=Bogus"))).status).toBe(400);
    expect(listClaims).not.toHaveBeenCalled();
    listClaims.mockResolvedValue({ status: "invalid_cursor" });
    expect((await GET(get("?cursor=x"))).status).toBe(400);
  });

  it("a driver-role session is 403 and never reaches the reader", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await GET(get())).status).toBe(403);
    expect(listClaims).not.toHaveBeenCalled();
  });
});

describe("POST /api/claims", () => {
  const body = {
    requestId: REQUEST_ID,
    claimType: "CargoDamage",
    loadId: "load_1",
    accidentId: "acc_1",
    claimedAmountCents: "1,500.00",
  };

  it("201 on create with money converted ONCE at the edge; 200 + replayed on a requestId replay", async () => {
    createClaim.mockResolvedValue({ ok: true, claim: { id: "c1" }, replayed: false });
    const res = await POST(post(body));
    expect(res.status).toBe(201);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(createClaim).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining({
        requestId: REQUEST_ID,
        claimType: "CargoDamage",
        loadId: "load_1",
        accidentId: "acc_1",
        claimedAmountCents: 150000,
        reserveAmountCents: null,
      }),
      expect.objectContaining({ session, route: "POST /api/claims" })
    );
    createClaim.mockResolvedValue({ ok: true, claim: { id: "c1" }, replayed: true });
    const replay = await POST(post(body));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ replayed: true });
  });

  it("readonly / driver → 403 and the writer is NOT called", async () => {
    requireRole.mockResolvedValue(forbidden());
    expect((await POST(post(body))).status).toBe(403);
    expect(createClaim).not.toHaveBeenCalled();
  });

  it("malformed body → 400, writer not called (missing requestId; unknown key under .strict; comma-decimal money)", async () => {
    expect((await POST(post({ claimType: "CargoDamage", claimedAmountCents: 1 }))).status).toBe(400);
    expect((await POST(post({ ...body, approvedAmountCents: 5 }))).status).toBe(400);
    const comma = await POST(post({ ...body, claimedAmountCents: "1500,00" }));
    expect(comma.status).toBe(400);
    expect(JSON.stringify(await comma.json())).toMatch(/period/);
    expect(createClaim).not.toHaveBeenCalled();
  });

  it("a required money field that is absent → 400 MoneyError, never a $0 claim (C-5)", async () => {
    const res = await POST(post({ requestId: REQUEST_ID, claimType: "Other", claimedAmountCents: "" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/claimedAmountCents is required/) });
    expect(createClaim).not.toHaveBeenCalled();
  });

  it("maps every refusal code to its REFUSAL_STATUS", async () => {
    for (const [code, status] of [
      ["load-not-found", 404],
      ["inspection-not-found", 404],
      ["customer-not-found", 404],
      ["accident-not-found", 404],
      ["inspection-not-on-load", 422],
      ["vehicle-mismatch", 422],
      ["inspection-voided", 409],
    ] as const) {
      createClaim.mockResolvedValue({ ok: false, refusal: { code, status } });
      const res = await POST(post(body));
      expect(res.status, code).toBe(status);
      expect(await res.json()).toMatchObject({ error: code });
    }
  });

  it("MoneyError → 400; unique/FK/check/deadlock → 409/409/422/503, never 500", async () => {
    createClaim.mockRejectedValue(new MoneyError("bad money"));
    expect((await POST(post(body))).status).toBe(400);
    createClaim.mockRejectedValue({ code: "P2002" });
    expect((await POST(post(body))).status).toBe(409);
    createClaim.mockRejectedValue({ code: "P2003" });
    expect((await POST(post(body))).status).toBe(409);
    createClaim.mockRejectedValue({ code: "23514" });
    expect((await POST(post(body))).status).toBe(422);
    createClaim.mockRejectedValue({ code: "40P01" });
    expect((await POST(post(body))).status).toBe(503);
    createClaim.mockRejectedValue(new Error("boom"));
    expect((await POST(post(body))).status).toBe(500);
  });
});
