import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session = { orgId: "org1", role: "admin", email: "a@example.com", userId: "u1" };
const requireRole = vi.fn(async (...args: [string[]]) => { void args; return session; });
const withOrg = vi.fn();
const logActionCritical = vi.fn(async (...args: [unknown, unknown, unknown]) => { void args; });

vi.mock("@/lib/require-role", () => ({ requireRole: (roles: string[]) => requireRole(roles) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (orgId: string, callback: unknown) => withOrg(orgId, callback) }));
vi.mock("@/lib/audit-critical", () => ({
  logActionCritical: (actor: unknown, entry: unknown, tx: unknown) =>
    logActionCritical(actor, entry, tx),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { GET, PATCH } from "./route";

function installTx(codValue: string | null = null, basisValue: string | null = null) {
  let storedCodValue = codValue;
  let storedBasisValue = basisValue;
  const orgConfigUpsert = vi.fn(async (args: {
    where: { orgId_key: { key: string } };
    create: { value: string };
    update: { value: string };
  }) => {
    if (args.where.orgId_key.key === "settlement.eligibilityBasis") {
      storedBasisValue = args.update.value ?? args.create.value;
    } else {
      storedCodValue = args.update.value ?? args.create.value;
    }
    return {};
  });
  const orgConfigFindUnique = vi.fn(async (args: { where: { orgId_key: { key: string } } }) => {
    const value = args.where.orgId_key.key === "settlement.eligibilityBasis"
      ? storedBasisValue
      : storedCodValue;
    return value == null ? null : { value };
  });
  const driverFindFirst = vi.fn(
    async (): Promise<{ codSettlementPolicy: null } | null> => ({ codSettlementPolicy: null })
  );
  const driverUpdateMany = vi.fn(async () => ({ count: 1 }));
  const queryRaw = vi.fn(async () => [{ id: "org1" }]);
  const tx = {
    $queryRaw: queryRaw,
    orgConfig: {
      findUnique: orgConfigFindUnique,
      upsert: orgConfigUpsert,
    },
    driver: {
      findMany: vi.fn(async () => [{ id: "driver1", name: "Pat", codSettlementPolicy: null }]),
      findFirst: driverFindFirst,
      updateMany: driverUpdateMany,
    },
  };
  withOrg.mockImplementation((_orgId: string, callback: (client: typeof tx) => unknown) => callback(tx));
  return { orgConfigUpsert, driverFindFirst, driverUpdateMany, queryRaw };
}

function patch(body: unknown) {
  return new NextRequest("http://x/api/settings/settlement-policy", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

beforeEach(() => vi.clearAllMocks());

describe("settlement policy settings route", () => {
  it("reads absent config as JKX pickup-date basis and is admin-gated server-side", async () => {
    installTx();
    const response = await GET();
    expect(response.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
    await expect(response.json()).resolves.toMatchObject({
      orgPolicy: "off",
      eligibilityBasis: "pickupDate",
    });
  });

  it("stores the org default as non-secret OrgConfig", async () => {
    const h = installTx("full");
    const response = await PATCH(patch({ orgPolicy: "full" }));
    expect(response.status).toBe(200);
    expect(h.orgConfigUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ value: "full", isSecret: false }),
      update: { value: "full", isSecret: false },
    }));
  });

  it("stores the org eligibility basis as non-secret OrgConfig with audit before/after", async () => {
    const h = installTx("off", "deliveryDate");
    const response = await PATCH(patch({ eligibilityBasis: "pickupDate" }));
    expect(response.status).toBe(200);
    expect(h.orgConfigUpsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { orgId_key: { orgId: "org1", key: "settlement.eligibilityBasis" } },
      create: expect.objectContaining({ value: "pickupDate", isSecret: false }),
      update: { value: "pickupDate", isSecret: false },
    }));
    expect(logActionCritical).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        changes: {
          before: { eligibilityBasis: "deliveryDate" },
          after: { eligibilityBasis: "pickupDate" },
        },
      }),
      expect.anything()
    );
  });

  it("scopes a nullable per-driver override to the caller's org", async () => {
    const h = installTx("off");
    const response = await PATCH(patch({ driverId: "driver1", driverPolicy: null }));
    expect(response.status).toBe(200);
    expect(h.driverUpdateMany).toHaveBeenCalledWith({
      where: { id: "driver1", orgId: "org1" },
      data: { codSettlementPolicy: null },
    });
    expect(logActionCritical).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        changes: {
          before: { driverPolicy: null },
          after: { driverPolicy: null },
        },
      }),
      expect.anything()
    );
  });

  it("rejects a driver override without a driver id", async () => {
    installTx();
    const response = await PATCH(patch({ driverPolicy: "full" }));
    expect(response.status).toBe(400);
  });

  it("does not write org policy when a combined driver override misses its org", async () => {
    const h = installTx("off");
    h.driverFindFirst.mockResolvedValueOnce(null);
    const response = await PATCH(patch({
      orgPolicy: "full",
      driverId: "driver-outside-org",
      driverPolicy: "companyShare",
    }));
    expect(response.status).toBe(404);
    expect(h.orgConfigUpsert).not.toHaveBeenCalled();
    expect(logActionCritical).not.toHaveBeenCalled();
  });

  it("locks Driver then Organization before reading a combined policy before-image", async () => {
    const h = installTx("off", "deliveryDate");

    const response = await PATCH(patch({
      orgPolicy: "full",
      driverId: "driver1",
      driverPolicy: "companyShare",
    }));

    expect(response.status).toBe(200);
    expect(h.queryRaw).toHaveBeenCalledTimes(2);
    expect(h.queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      h.driverFindFirst.mock.invocationCallOrder[0]
    );
    expect(h.driverFindFirst.mock.invocationCallOrder[0]).toBeLessThan(
      h.queryRaw.mock.invocationCallOrder[1]
    );
  });

  it("fails the request when the mandatory payroll-policy audit cannot commit", async () => {
    installTx("off", "deliveryDate");
    logActionCritical.mockRejectedValueOnce(new Error("audit unavailable"));

    const response = await PATCH(patch({ eligibilityBasis: "pickupDate" }));

    expect(response.status).toBe(500);
    expect(logActionCritical).toHaveBeenCalledTimes(1);
  });
});
