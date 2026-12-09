import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClaim: vi.fn(),
  linkDamages: vi.fn(),
  findLiveClaim: vi.fn(),
  lockInspectionOrder: vi.fn(),
  bumpAccidentVersion: vi.fn(),
  logAction: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/claims/claim", () => ({ createClaim: mocks.createClaim }));
vi.mock("@/lib/claims/claim-evidence", () => ({
  linkDamages: mocks.linkDamages,
}));
vi.mock("@/lib/claims/claim-evidence-guard", () => ({
  findLiveClaimCitingInspection: mocks.findLiveClaim,
}));
vi.mock("@/lib/inspection-core", () => ({
  lockInspectionOrder: mocks.lockInspectionOrder,
}));
vi.mock("@/lib/audit", () => ({ logAction: mocks.logAction }));
vi.mock("./write", () => ({
  bumpAccidentVersion: mocks.bumpAccidentVersion,
}));

import { seedCargoClaims } from "./seed-cargo-claim";

const actor = {
  session: {
    orgId: "org_1",
    role: "dispatcher",
    email: "dispatcher@example.com",
    userId: "user_1",
  },
  route: "test.seed",
};

function inspection(id: string, vehicleId: string, damageId: string) {
  return {
    id,
    vehicleId,
    deliverySignedAt: new Date("2026-08-30T18:00:00Z"),
    damages: [{ id: damageId }],
  };
}

function makeTx(
  snapshot: Array<{ vehicleId: string; vin: string; label: null; position: number }>,
  inspections: ReturnType<typeof inspection>[]
) {
  const findMany = vi.fn(async (args: unknown) => {
    void args;
    return inspections;
  });
  const executeRaw = vi.fn(async () => 0);
  return {
    tx: {
      $queryRaw: vi.fn(async () => [
        {
          id: "acc_1",
          accidentNumber: "ACC-2026-0001",
          loadId: "load_1",
          occurredOn: new Date("2026-08-30T00:00:00Z"),
          archivedAt: null,
          version: 0,
          cargoVinSnapshot: snapshot,
        },
      ]),
      $executeRaw: executeRaw,
      loadInspection: { findMany },
    },
    findMany,
    executeRaw,
  };
}

function sqlCalls(executeRaw: ReturnType<typeof vi.fn>): string[] {
  return executeRaw.mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findLiveClaim.mockResolvedValue(null);
  mocks.lockInspectionOrder.mockResolvedValue(undefined);
  mocks.bumpAccidentVersion.mockResolvedValue(1);
  mocks.logAction.mockResolvedValue(undefined);
});

describe("seedCargoClaims", () => {
  it("enumerates candidates only from the accident snapshot", async () => {
    const { tx, findMany, executeRaw } = makeTx(
      [{ vehicleId: "vehicle_1", vin: "VIN1", label: null, position: 0 }],
      [
        inspection("inspection_1", "vehicle_1", "damage_1"),
        inspection("inspection_added_later", "vehicle_2", "damage_2"),
      ]
    );
    mocks.createClaim.mockResolvedValue({
      ok: true,
      claim: { id: "claim_1", claimNumber: "CLM-202608-0001", version: 0 },
      replayed: false,
    });
    mocks.linkDamages.mockResolvedValue({ ok: true, links: [], version: 1 });

    const result = await seedCargoClaims(
      tx as never,
      "org_1",
      "acc_1",
      0,
      actor as never,
      new Date("2026-08-30T20:00:00Z")
    );

    const query = findMany.mock.calls[0]?.[0] as {
      where: { vehicleId: { in: string[] }; status: { in: string[] } };
    };
    expect(query.where.vehicleId.in).toEqual(["vehicle_1"]);
    expect(query.where.status.in).toEqual(["Draft", "PickupSigned", "Completed"]);
    expect(mocks.createClaim).toHaveBeenCalledTimes(1);
    expect(mocks.lockInspectionOrder).toHaveBeenCalledWith(
      "org_1",
      "inspection_1",
      tx
    );
    expect(
      mocks.lockInspectionOrder.mock.invocationCallOrder[0]
    ).toBeLessThan(mocks.findLiveClaim.mock.invocationCallOrder[0]);
    expect(result).toMatchObject({
      ok: true,
      created: [
        {
          claimId: "claim_1",
          vehicleId: "vehicle_1",
          linkedDamageIds: ["damage_1"],
        },
      ],
      accident: { version: 1 },
    });
    expect(sqlCalls(executeRaw)).toEqual([
      "SAVEPOINT accident_seed_claims",
      "RELEASE SAVEPOINT accident_seed_claims",
    ]);
  });

  it("rolls back earlier mints when a later tree-1 writer returns a typed refusal", async () => {
    const { tx, executeRaw } = makeTx(
      [
        { vehicleId: "vehicle_1", vin: "VIN1", label: null, position: 0 },
        { vehicleId: "vehicle_2", vin: "VIN2", label: null, position: 1 },
      ],
      [
        inspection("inspection_1", "vehicle_1", "damage_1"),
        inspection("inspection_2", "vehicle_2", "damage_2"),
      ]
    );
    mocks.createClaim
      .mockResolvedValueOnce({
        ok: true,
        claim: { id: "claim_1", claimNumber: "CLM-202608-0001", version: 0 },
        replayed: false,
      })
      .mockResolvedValueOnce({
        ok: false,
        refusal: { code: "load-not-found", status: 404 },
      });
    mocks.linkDamages.mockResolvedValue({ ok: true, links: [], version: 1 });

    await expect(
      seedCargoClaims(tx as never, "org_1", "acc_1", 0, actor as never)
    ).resolves.toEqual({
      ok: false,
      refusal: { code: "load-not-found", status: 404 },
    });
    expect(mocks.createClaim).toHaveBeenCalledTimes(2);
    expect(mocks.lockInspectionOrder).toHaveBeenCalledTimes(2);
    expect(mocks.linkDamages).toHaveBeenCalledTimes(1);
    expect(mocks.bumpAccidentVersion).not.toHaveBeenCalled();
    expect(mocks.logAction).not.toHaveBeenCalled();
    expect(sqlCalls(executeRaw)).toEqual([
      "SAVEPOINT accident_seed_claims",
      "ROLLBACK TO SAVEPOINT accident_seed_claims",
      "RELEASE SAVEPOINT accident_seed_claims",
    ]);
  });
});
