import { beforeEach, describe, expect, it, vi } from "vitest";

const withOrg = vi.fn();
const readStatementForSettlement = vi.fn();

vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));
vi.mock("@/lib/statement-read", () => ({
  readStatementForSettlement: (...args: unknown[]) =>
    readStatementForSettlement(...args),
}));

import { readLatestDriverStatement } from "./latest-driver-statement";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("readLatestDriverStatement", () => {
  it("scopes the latest statement to one org and driver by work period", async () => {
    const findFirst = vi.fn(async () => ({
      id: "settlement-9",
    }));
    withOrg.mockImplementation(
      (_orgId: string, callback: (tx: unknown) => unknown) =>
        callback({ settlement: { findFirst } })
    );
    readStatementForSettlement.mockResolvedValue({
      status: "ok",
      vm: { meta: { statementNumber: 9 } },
      settlementStatus: "Paid",
    });

    await expect(
      readLatestDriverStatement("org-1", "driver-1")
    ).resolves.toEqual({
      status: "ok",
      settlementId: "settlement-9",
      settlementStatus: "Paid",
      statement: { meta: { statementNumber: 9 } },
    });
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        orgId: "org-1",
        driverId: "driver-1",
        status: { in: ["Finalized", "Paid"] },
      },
      orderBy: [{ periodEnd: "desc" }, { createdAt: "desc" }],
      select: { id: true },
    });
    expect(readStatementForSettlement).toHaveBeenCalledWith(
      "org-1",
      "settlement-9"
    );
  });

  it("returns not_found without assembling a statement when no record exists", async () => {
    withOrg.mockImplementation(
      (_orgId: string, callback: (tx: unknown) => unknown) =>
        callback({
          settlement: { findFirst: vi.fn(async () => null) },
        })
    );

    await expect(
      readLatestDriverStatement("org-1", "driver-1")
    ).resolves.toEqual({ status: "not_found" });
    expect(readStatementForSettlement).not.toHaveBeenCalled();
  });

  it("fails closed if the canonical read no longer finds the selected row", async () => {
    withOrg.mockImplementation(
      (_orgId: string, callback: (tx: unknown) => unknown) =>
        callback({
          settlement: {
            findFirst: vi.fn(async () => ({
              id: "settlement-9",
            })),
          },
        })
    );
    readStatementForSettlement.mockResolvedValue({ status: "not_found" });

    await expect(
      readLatestDriverStatement("org-1", "driver-1")
    ).resolves.toEqual({ status: "not_found" });
  });

  it("fails closed if the selected statement is concurrently voided", async () => {
    withOrg.mockImplementation(
      (_orgId: string, callback: (tx: unknown) => unknown) =>
        callback({
          settlement: {
            findFirst: vi.fn(async () => ({ id: "settlement-9" })),
          },
        })
    );
    readStatementForSettlement.mockResolvedValue({
      status: "ok",
      vm: { meta: { statementNumber: 9 } },
      settlementStatus: "Voided",
    });

    await expect(
      readLatestDriverStatement("org-1", "driver-1")
    ).resolves.toEqual({ status: "not_found" });
  });
});
