import { beforeEach, describe, expect, it, vi } from "vitest";

const { lockInspectionOrder, lockClaimRow, bumpClaimVersion, logAction } =
  vi.hoisted(() => ({
    lockInspectionOrder: vi.fn(async () => undefined),
    lockClaimRow: vi.fn(async () => ({ status: "Open", version: 7 })),
    bumpClaimVersion: vi.fn(async () => 8),
    logAction: vi.fn(async () => undefined),
  }));

vi.mock("@/lib/inspection-core", () => ({ lockInspectionOrder }));
vi.mock("@/lib/audit", () => ({ logAction }));
vi.mock("./claim", () => ({ lockClaimRow, bumpClaimVersion }));

import { attachRepairInvoice, unlinkDamage } from "./claim-evidence";

const OLD_KEY = "documents/claims/org_1/2026/07/old.pdf";
const NEW_KEY = "documents/claims/org_1/2026/08/new.pdf";
const actor = {
  session: {
    orgId: "org_1",
    role: "dispatcher",
    email: "dispatcher@example.com",
    userId: "user_1",
  },
  route: "test",
};

function txFixture() {
  const claimFindFirst = vi.fn(async (args: { select?: { vehicleId?: boolean } }) =>
    args.select?.vehicleId
      ? { inspectionId: "inspection_1", vehicleId: "vehicle_1" }
      : { inspectionId: "inspection_1" }
  );
  const linkFindFirst = vi.fn(async (args: { select?: { repairInvoiceFileKey?: boolean } }) =>
    args.select?.repairInvoiceFileKey
      ? { repairInvoiceFileKey: OLD_KEY }
      : {
          id: "link_1",
          orgId: "org_1",
          claimId: "claim_1",
          damageId: "damage_1",
          vehicleId: "vehicle_1",
          phase: "Delivery",
          damageCodeSnapshot: "MD",
          estimateCents: null,
          repairVendor: null,
          repairInvoiceFileKey: NEW_KEY,
          createdAt: new Date("2026-08-31T00:00:00.000Z"),
          updatedAt: new Date("2026-08-31T00:00:00.000Z"),
        }
  );
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const deleteMany = vi.fn(async () => ({ count: 1 }));
  return {
    claim: { findFirst: claimFindFirst },
    claimDamageLink: {
      findFirst: linkFindFirst,
      updateMany,
      deleteMany,
    },
    _linkFindFirst: linkFindFirst,
    _updateMany: updateMany,
    _deleteMany: deleteMany,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  lockClaimRow.mockResolvedValue({ status: "Open", version: 7 });
  bumpClaimVersion.mockResolvedValue(8);
});

describe("claim repair-invoice receipt handoff", () => {
  it("returns the replaced pointer read under the claim lock", async () => {
    const tx = txFixture();

    const result = await attachRepairInvoice(
      tx as never,
      "org_1",
      "claim_1",
      7,
      "damage_1",
      NEW_KEY,
      actor as never
    );

    expect(result).toMatchObject({
      ok: true,
      version: 8,
      previousRepairInvoiceFileKey: OLD_KEY,
    });
    expect(tx._linkFindFirst).toHaveBeenNthCalledWith(1, {
      where: {
        orgId: "org_1",
        claimId: "claim_1",
        damageId: "damage_1",
      },
      select: { repairInvoiceFileKey: true },
    });
    expect(tx._updateMany).toHaveBeenCalledWith({
      where: {
        orgId: "org_1",
        claimId: "claim_1",
        damageId: "damage_1",
      },
      data: { repairInvoiceFileKey: NEW_KEY },
    });
  });

  it("returns an unlinked invoice pointer so its cleanup authority can commit with deletion", async () => {
    const tx = txFixture();

    const result = await unlinkDamage(
      tx as never,
      "org_1",
      "claim_1",
      7,
      "damage_1",
      actor as never
    );

    expect(result).toEqual({
      ok: true,
      version: 8,
      removedRepairInvoiceFileKey: OLD_KEY,
    });
    expect(tx._deleteMany).toHaveBeenCalledWith({
      where: {
        orgId: "org_1",
        claimId: "claim_1",
        damageId: "damage_1",
      },
    });
  });
});
