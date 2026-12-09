import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ takeAdvisoryXactLock: vi.fn(), withOrg: vi.fn() }));
vi.mock("@/lib/advisory-lock", () => ({ takeAdvisoryXactLock: mocks.takeAdvisoryXactLock }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));

import { PTI_SETTING_KEYS } from "./pti-settings-contract";
import { getPtiSettings, readPtiSettings, updatePtiSettings } from "./pti-settings";

beforeEach(() => vi.clearAllMocks());

describe("PTI settings tenant service", () => {
  it("scopes every policy read and write to the supplied tenant transaction", async () => {
    const findMany = vi.fn().mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ key: PTI_SETTING_KEYS.requireDefectPhoto, value: "false" }]);
    const upsert = vi.fn();
    const tx = { orgConfig: { findMany, upsert } } as unknown as Prisma.TransactionClient;
    expect(await updatePtiSettings(tx, "org-a", { requireDefectPhoto: false })).toMatchObject({
      before: { requireDefectPhoto: true, invalidKeys: [] },
      after: { requireDefectPhoto: false, invalidKeys: [] },
    });
    expect(mocks.takeAdvisoryXactLock).toHaveBeenCalledWith(tx, "pti-settings:org-a");
    expect(mocks.takeAdvisoryXactLock.mock.invocationCallOrder[0]).toBeLessThan(findMany.mock.invocationCallOrder[0]);
    for (const [args] of findMany.mock.calls) {
      expect(args).toMatchObject({
        where: { orgId: "org-a", key: { in: Object.values(PTI_SETTING_KEYS) } },
        select: { key: true, value: true },
      });
    }
    expect(upsert).toHaveBeenCalledWith({
      where: { orgId_key: { orgId: "org-a", key: PTI_SETTING_KEYS.requireDefectPhoto } },
      create: { orgId: "org-a", key: PTI_SETTING_KEYS.requireDefectPhoto, value: "false", isSecret: false },
      update: { value: "false", isSecret: false },
    });
  });

  it("does not turn a database read failure into an assumed policy", async () => {
    const tx = {
      orgConfig: { findMany: vi.fn().mockRejectedValue(new Error("database unavailable")) },
    } as unknown as Prisma.TransactionClient;
    await expect(getPtiSettings(tx, "org-a")).rejects.toThrow("database unavailable");
  });

  it("opens the read helper inside withOrg", async () => {
    const tx = { orgConfig: { findMany: vi.fn().mockResolvedValue([]) } } as unknown as Prisma.TransactionClient;
    mocks.withOrg.mockImplementation(async (_orgId: string, action: (value: Prisma.TransactionClient) => unknown) => action(tx));
    await expect(readPtiSettings("org-b")).resolves.toMatchObject({ requireDefectPhoto: true, invalidKeys: [] });
    expect(mocks.withOrg).toHaveBeenCalledWith("org-b", expect.any(Function));
  });
});
