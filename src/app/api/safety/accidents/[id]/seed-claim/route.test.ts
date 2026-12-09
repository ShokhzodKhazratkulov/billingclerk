import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, requireRole, withOrg, seedCargoClaims } = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "dispatcher",
    email: "dispatcher@example.com",
    userId: "user_1",
  };
  return {
    session,
    requireRole: vi.fn(async () => session),
    withOrg: vi.fn(
      async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})
    ),
    seedCargoClaims: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/accidents/seed-cargo-claim", () => ({ seedCargoClaims }));

import { NextRequest, NextResponse } from "next/server";
import { POST } from "./route";

const ctx = { params: Promise.resolve({ id: "acc_1" }) };

function post(body: unknown) {
  return new NextRequest(
    "http://local/api/safety/accidents/acc_1/seed-claim",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireRole.mockResolvedValue(session);
  withOrg.mockImplementation(
    async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})
  );
});

describe("POST /api/safety/accidents/[id]/seed-claim", () => {
  it("pins write roles and returns the complete idempotent seed result", async () => {
    seedCargoClaims.mockResolvedValue({
      ok: true,
      created: [
        {
          claimId: "claim_1",
          claimNumber: "CLM-202608-0001",
          vehicleId: "vehicle_1",
          linkedDamageIds: ["damage_1"],
        },
      ],
      existing: [
        {
          claimId: "claim_2",
          claimNumber: "CLM-202608-0002",
          vehicleId: "vehicle_2",
        },
      ],
      skipped: [
        {
          vehicleId: "vehicle_3",
          inspectionId: null,
          reason: "no-inspection",
        },
      ],
      accident: { version: 8 },
    });

    const response = await POST(post({ expectedVersion: 7 }), ctx);

    expect(response.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher"]);
    expect(withOrg).toHaveBeenCalledTimes(1);
    expect(seedCargoClaims).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "acc_1",
      7,
      expect.objectContaining({
        session,
        route: "POST /api/safety/accidents/[id]/seed-claim",
      })
    );
    expect(await response.json()).toEqual({
      created: [
        {
          claimId: "claim_1",
          claimNumber: "CLM-202608-0001",
          vehicleId: "vehicle_1",
          linkedDamageIds: ["damage_1"],
        },
      ],
      existing: [
        {
          claimId: "claim_2",
          claimNumber: "CLM-202608-0002",
          vehicleId: "vehicle_2",
        },
      ],
      skipped: [
        {
          vehicleId: "vehicle_3",
          inspectionId: null,
          reason: "no-inspection",
        },
      ],
      accident: { version: 8 },
    });
  });

  it("returns 200 when an idempotent replay creates nothing but finds an existing claim", async () => {
    seedCargoClaims.mockResolvedValue({
      ok: true,
      created: [],
      existing: [
        {
          claimId: "claim_1",
          claimNumber: "CLM-202608-0001",
          vehicleId: "vehicle_1",
        },
      ],
      skipped: [],
      accident: { version: 5 },
    });
    const response = await POST(post({ expectedVersion: 4 }), ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      created: [],
      existing: [{ claimId: "claim_1" }],
      accident: { version: 5 },
    });
  });

  it("400s missing, non-integer, negative and unknown fields before tenant work", async () => {
    for (const body of [
      {},
      { expectedVersion: "1" },
      { expectedVersion: 1.5 },
      { expectedVersion: -1 },
      { expectedVersion: 1, claimType: "CargoDamage" },
    ]) {
      expect((await POST(post(body), ctx)).status).toBe(400);
    }
    expect(withOrg).not.toHaveBeenCalled();
    expect(seedCargoClaims).not.toHaveBeenCalled();
  });

  it("preserves accident and downstream claim refusal status/detail", async () => {
    for (const refusal of [
      {
        code: "stale-version",
        status: 409,
        detail: { currentVersion: 9 },
      },
      {
        code: "no-delivery-damages",
        status: 409,
        detail: { skipped: [{ vehicleId: "vehicle_1" }] },
      },
      { code: "accident-not-found", status: 404 },
      { code: "phase-unsigned", status: 409 },
    ]) {
      seedCargoClaims.mockResolvedValue({ ok: false, refusal });
      const response = await POST(post({ expectedVersion: 4 }), ctx);
      expect(response.status, refusal.code).toBe(refusal.status);
      expect(await response.json()).toMatchObject({
        error: refusal.code,
        ...refusal.detail,
      });
    }
  });

  it("refuses a driver before reading the body or opening tenant work", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    const response = await POST(post({ expectedVersion: 1 }), ctx);
    expect(response.status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
    expect(seedCargoClaims).not.toHaveBeenCalled();
  });
});
