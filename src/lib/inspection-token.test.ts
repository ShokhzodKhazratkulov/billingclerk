import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "./inspection";

const tokenFindUnique = vi.fn();
const withOrg = vi.fn();

vi.mock("@/lib/db", () => ({
  default: {
    inspectionToken: {
      findUnique: (...args: unknown[]) => tokenFindUnique(...args),
    },
  },
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));

import {
  INSPECTION_TOKEN_TTL_MS,
  resolveInspectionToken,
  rotateInspectionToken,
} from "./inspection-token";

const ORG = "org_a";
const INSP = "insp_1";
const DIRECT_SCOPE = {
  kind: "Direct" as const,
  driverId: "driver_1",
  loadId: "load_1",
  vehicleId: "veh_1",
};

function inspection(status = "Draft") {
  return {
    id: INSP,
    orgId: ORG,
    loadId: "load_1",
    vehicleId: "veh_1",
    status,
  };
}

beforeEach(() => {
  tokenFindUnique.mockReset();
  withOrg.mockReset();
});

describe("resolveInspectionToken — token states", () => {
  const validRow = {
    id: "tok_1",
    token: "tokvalue",
    orgId: ORG,
    inspectionId: INSP,
    phase: "Pickup",
    executionScope: DIRECT_SCOPE,
    expiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
  };

  it("empty/missing token → invalid without touching the DB", async () => {
    expect(await resolveInspectionToken("")).toEqual({ state: "invalid" });
    expect(await resolveInspectionToken(null)).toEqual({ state: "invalid" });
    expect(tokenFindUnique).not.toHaveBeenCalled();
  });

  it("unknown token → invalid", async () => {
    tokenFindUnique.mockResolvedValue(null);
    expect(await resolveInspectionToken("nope")).toEqual({ state: "invalid" });
  });

  it("revoked token → revoked (checked before expiry)", async () => {
    tokenFindUnique.mockResolvedValue({ ...validRow, revokedAt: new Date() });
    expect(await resolveInspectionToken("tokvalue")).toEqual({
      state: "revoked",
    });
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("expired token → expired", async () => {
    tokenFindUnique.mockResolvedValue({
      ...validRow,
      expiresAt: new Date(Date.now() - 1_000),
    });
    expect(await resolveInspectionToken("tokvalue")).toEqual({
      state: "expired",
    });
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("valid token → ok, with the inspection read inside withOrg", async () => {
    tokenFindUnique.mockResolvedValue(validRow);
    const row = inspection();
    withOrg.mockImplementation(
      (_org: string, callback: (tx: unknown) => unknown) =>
        callback({
          loadInspection: { findFirst: vi.fn(async () => row) },
        })
    );

    expect(await resolveInspectionToken("tokvalue")).toEqual({
      state: "ok",
      tokenId: "tok_1",
      orgId: ORG,
      inspectionId: INSP,
      phase: "Pickup",
      executionScope: DIRECT_SCOPE,
      inspection: row,
    });
    expect(withOrg).toHaveBeenCalledWith(ORG, expect.any(Function));
  });

  it("token whose inspection is Voided → invalid", async () => {
    tokenFindUnique.mockResolvedValue(validRow);
    withOrg.mockImplementation(
      (_org: string, callback: (tx: unknown) => unknown) =>
        callback({
          loadInspection: {
            findFirst: vi.fn(async () => inspection("Voided")),
          },
        })
    );
    expect(await resolveInspectionToken("tokvalue")).toEqual({
      state: "invalid",
    });
  });

  it("token whose inspection row is gone → invalid", async () => {
    tokenFindUnique.mockResolvedValue(validRow);
    withOrg.mockImplementation(
      (_org: string, callback: (tx: unknown) => unknown) =>
        callback({
          loadInspection: { findFirst: vi.fn(async () => null) },
        })
    );
    expect(await resolveInspectionToken("tokvalue")).toEqual({
      state: "invalid",
    });
  });

  it("fails closed for a pre-scope or malformed token", async () => {
    tokenFindUnique.mockResolvedValue({ ...validRow, executionScope: null });
    expect(await resolveInspectionToken("tokvalue")).toEqual({ state: "invalid" });
    expect(withOrg).not.toHaveBeenCalled();

    tokenFindUnique.mockResolvedValue({
      ...validRow,
      executionScope: { kind: "Trip", tripId: "trip_1" },
    });
    expect(await resolveInspectionToken("tokvalue")).toEqual({ state: "invalid" });
    expect(withOrg).not.toHaveBeenCalled();
  });
});

describe("rotateInspectionToken — revoke-then-mint", () => {
  it("revokes the prior token and mints a 32-byte token with +7d expiry", async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const create = vi.fn(
      async ({ data }: { data: Record<string, unknown> }) => data
    );
    const db = { inspectionToken: { updateMany, create } } as unknown as Db;

    const before = Date.now();
    const created = (await rotateInspectionToken(
      ORG,
      INSP,
      "Pickup",
      DIRECT_SCOPE,
      db
    )) as unknown as {
      token: string;
      expiresAt: Date;
      phase: string;
    };

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        orgId: ORG,
        inspectionId: INSP,
        phase: "Pickup",
        revokedAt: null,
      },
      data: { revokedAt: expect.any(Date) },
    });
    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.phase).toBe("Pickup");
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ executionScope: DIRECT_SCOPE }),
    });
    const ttl = created.expiresAt.getTime() - before;
    expect(ttl).toBeGreaterThanOrEqual(INSPECTION_TOKEN_TTL_MS - 5_000);
    expect(ttl).toBeLessThanOrEqual(INSPECTION_TOKEN_TTL_MS + 5_000);
  });
});
