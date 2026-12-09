import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  organizationFindMany,
  appConfigFindUnique,
  appConfigUpsert,
  prismaTransaction,
  reconcileStorageWriteIntents,
  captureError,
  StorageIntentDeadlineExceededError,
} = vi.hoisted(() => ({
  organizationFindMany: vi.fn(),
  appConfigFindUnique: vi.fn(),
  appConfigUpsert: vi.fn(),
  prismaTransaction: vi.fn(),
  reconcileStorageWriteIntents: vi.fn(),
  captureError: vi.fn(),
  StorageIntentDeadlineExceededError: class extends Error {},
}));

vi.mock("@/lib/db", () => ({
  default: {
    organization: { findMany: organizationFindMany },
    appConfig: {
      findUnique: appConfigFindUnique,
      upsert: appConfigUpsert,
    },
    $transaction: prismaTransaction,
  },
}));
vi.mock("@/lib/storage-write-intent", () => ({
  reconcileStorageWriteIntents,
  STORAGE_WRITE_INTENT_ROW_START_HEADROOM_MS: 17_000,
  StorageIntentDeadlineExceededError,
  isStorageIntentDeadlineExceeded: (error: unknown) =>
    error instanceof StorageIntentDeadlineExceededError,
}));
vi.mock("@/lib/observe", () => ({ captureError }));

import {
  STORAGE_INTENT_ORG_SCAN_CAP,
  STORAGE_INTENT_SWEEP_CURSOR_KEY,
  sweepStorageWriteIntents,
} from "./storage-intent-sweep";

const NOW = new Date("2026-08-30T18:00:00.000Z");
const summary = (
  scanned: number,
  overrides: Partial<{
    cleaned: number;
    receipted: number;
    failed: number;
    deadlineReached: boolean;
  }> = {}
) => ({
  scanned,
  cleaned: overrides.cleaned ?? 0,
  receipted: overrides.receipted ?? 0,
  failed: overrides.failed ?? 0,
  deadlineReached: overrides.deadlineReached ?? false,
});

interface OrganizationFindManyArgs {
  where?: { id?: { gt?: string; lte?: string } };
  take?: number;
}

function setOrganizations(ids: readonly string[]): void {
  const rows = ids.map((id) => ({ id }));
  organizationFindMany.mockImplementation(
    async (args: OrganizationFindManyArgs) => {
      const idFilter = args.where?.id;
      return rows
        .filter(
          ({ id }) =>
            (idFilter?.gt === undefined || id > idFilter.gt) &&
            (idFilter?.lte === undefined || id <= idFilter.lte)
        )
        .slice(0, args.take ?? rows.length);
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setOrganizations([]);
  appConfigFindUnique.mockResolvedValue(null);
  appConfigUpsert.mockResolvedValue({});
  prismaTransaction.mockImplementation(
    async (execute: (tx: unknown) => Promise<unknown>) =>
      execute({
        organization: { findMany: organizationFindMany },
        appConfig: {
          findUnique: appConfigFindUnique,
          upsert: appConfigUpsert,
        },
      })
  );
  reconcileStorageWriteIntents.mockResolvedValue(summary(0));
});

describe("frequent storage-intent sweep orchestration", () => {
  it("rotates after the durable org cursor and stops at 40 intents", async () => {
    setOrganizations(["org-a", "org-b", "org-c"]);
    appConfigFindUnique.mockResolvedValue({ value: "org-b" });
    reconcileStorageWriteIntents
      .mockResolvedValueOnce(summary(20, { cleaned: 20 }))
      .mockResolvedValueOnce(summary(20, { receipted: 20 }));

    const result = await sweepStorageWriteIntents(NOW);

    expect(reconcileStorageWriteIntents.mock.calls).toEqual([
      ["org-c", { now: NOW, limit: 20 }],
      ["org-a", { now: NOW, limit: 20 }],
    ]);
    expect(result).toEqual({
      orgsExamined: 2,
      summary: {
        scanned: 40,
        cleaned: 20,
        receipted: 20,
        failed: 0,
        deadlineReached: false,
      },
      perOrg: [
        { orgId: "org-c", storageIntents: summary(20, { cleaned: 20 }) },
        { orgId: "org-a", storageIntents: summary(20, { receipted: 20 }) },
      ],
    });
    expect(appConfigUpsert).toHaveBeenLastCalledWith({
      where: { key: STORAGE_INTENT_SWEEP_CURSOR_KEY },
      create: {
        key: STORAGE_INTENT_SWEEP_CURSOR_KEY,
        value: "org-a",
        isSecret: true,
      },
      update: { value: "org-a", isSecret: true },
    });
    expect(organizationFindMany.mock.calls).toEqual([
      [{
        select: { id: true },
        orderBy: { id: "asc" },
        where: { id: { gt: "org-b" } },
        take: STORAGE_INTENT_ORG_SCAN_CAP,
      }],
      [{
        select: { id: true },
        orderBy: { id: "asc" },
        where: { id: { lte: "org-b" } },
        take: STORAGE_INTENT_ORG_SCAN_CAP - 1,
      }],
    ]);
  });

  it("drains more than one batch across successive runs without starving a later org", async () => {
    setOrganizations(["org-a", "org-b", "org-c"]);
    appConfigFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ value: "org-b" });
    reconcileStorageWriteIntents.mockResolvedValue(summary(20, { cleaned: 20 }));

    const first = await sweepStorageWriteIntents(NOW);
    const second = await sweepStorageWriteIntents(NOW);

    expect(first.summary.scanned).toBe(40);
    expect(second.summary.scanned).toBe(40);
    expect(reconcileStorageWriteIntents.mock.calls).toEqual([
      ["org-a", { now: NOW, limit: 20 }],
      ["org-b", { now: NOW, limit: 20 }],
      ["org-c", { now: NOW, limit: 20 }],
      ["org-a", { now: NOW, limit: 20 }],
    ]);
  });

  it("advances past one failing tenant and reports the partial failure", async () => {
    setOrganizations(["org-a", "org-b"]);
    reconcileStorageWriteIntents
      .mockRejectedValueOnce(new Error("tenant database unavailable"))
      .mockResolvedValueOnce(summary(1, { cleaned: 1 }));

    const result = await sweepStorageWriteIntents(NOW);

    expect(result.summary).toEqual({
      scanned: 1,
      cleaned: 1,
      receipted: 0,
      failed: 1,
      deadlineReached: false,
    });
    expect(result.orgsExamined).toBe(2);
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      {
        scope: "cron.storage-intents.tenant",
        extra: { orgId: "org-a" },
      }
    );
  });

  it("conservatively consumes a thrown tenant's whole admission slice", async () => {
    setOrganizations(["org-a", "org-b", "org-c"]);
    reconcileStorageWriteIntents
      .mockRejectedValueOnce(new Error("partial tenant failure"))
      .mockResolvedValueOnce(summary(20, { cleaned: 20 }));

    const result = await sweepStorageWriteIntents(NOW);

    expect(reconcileStorageWriteIntents).toHaveBeenCalledTimes(2);
    expect(reconcileStorageWriteIntents.mock.calls.map((call) => call[0]))
      .toEqual(["org-a", "org-b"]);
    expect(result.summary).toEqual({
      scanned: 20,
      cleaned: 20,
      receipted: 0,
      failed: 1,
      deadlineReached: false,
    });
  });

  it("bounds discovery and cursor settlement inside the shared deadline", async () => {
    setOrganizations(["org-a"]);

    const result = await sweepStorageWriteIntents(NOW, {
      deadlineAt: 24_000,
      clock: () => 0,
    });

    expect(result.summary.deadlineReached).toBe(false);
    expect(prismaTransaction).toHaveBeenCalledTimes(2);
    expect(prismaTransaction.mock.calls.map((call) => call[1])).toEqual([
      { timeout: 2_500, maxWait: 500 },
      { timeout: 2_500, maxWait: 500 },
    ]);
  });

  it("recovers a transaction-start timeout without resetting the operation budget", async () => {
    let elapsed = 0;
    prismaTransaction.mockImplementationOnce(async () => {
      elapsed = 600;
      throw new Error("Transaction API error: Unable to start a transaction in the given time.");
    });

    const result = await sweepStorageWriteIntents(NOW, {
      deadlineAt: 24_000,
      clock: () => elapsed,
    });

    expect(result.summary.failed).toBe(0);
    expect(result.summary.deadlineReached).toBe(false);
    expect(organizationFindMany).toHaveBeenCalledOnce();
    expect(prismaTransaction.mock.calls.map((call) => call[1])).toEqual([
      { timeout: 2_500, maxWait: 500 },
      { timeout: 1_900, maxWait: 500 },
    ]);
  });

  it("surfaces persistent acquisition failure after three bounded attempts", async () => {
    const failure = new Error("Unable to start a transaction in the given time.");
    prismaTransaction.mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);

    await expect(sweepStorageWriteIntents(NOW, {
      deadlineAt: 24_000,
      clock: () => 0,
    })).rejects.toBe(failure);

    expect(prismaTransaction).toHaveBeenCalledTimes(3);
    expect(appConfigFindUnique).not.toHaveBeenCalled();
    expect(reconcileStorageWriteIntents).not.toHaveBeenCalled();
  });

  it("does not replay a callback even when its error matches an acquisition failure", async () => {
    const failure = new Error("Unable to start a transaction in the given time.");
    appConfigFindUnique.mockRejectedValueOnce(failure);

    await expect(sweepStorageWriteIntents(NOW, {
      deadlineAt: 24_000,
      clock: () => 0,
    })).rejects.toBe(failure);

    expect(prismaTransaction).toHaveBeenCalledOnce();
    expect(appConfigFindUnique).toHaveBeenCalledOnce();
  });

  it("does not retry unrelated database failures", async () => {
    const failure = new Error("authentication failed");
    prismaTransaction.mockRejectedValueOnce(failure);

    await expect(sweepStorageWriteIntents(NOW, {
      deadlineAt: 24_000,
      clock: () => 0,
    })).rejects.toBe(failure);
    expect(prismaTransaction).toHaveBeenCalledOnce();
  });

  it("stops retrying when the shared database budget is exhausted", async () => {
    let elapsed = 0;
    prismaTransaction.mockImplementationOnce(async () => {
      elapsed = 3_000;
      throw new Error("Unable to start a transaction in the given time.");
    });

    const result = await sweepStorageWriteIntents(NOW, {
      deadlineAt: 24_000,
      clock: () => elapsed,
    });

    expect(result.summary.deadlineReached).toBe(true);
    expect(prismaTransaction).toHaveBeenCalledOnce();
    expect(reconcileStorageWriteIntents).not.toHaveBeenCalled();
  });

  it("stops before admitting an org when its row plus cursor cannot fit", async () => {
    setOrganizations(["org-a"]);

    const result = await sweepStorageWriteIntents(NOW, {
      deadlineAt: 19_999,
      clock: () => 0,
    });

    expect(result.summary.deadlineReached).toBe(true);
    expect(result.orgsExamined).toBe(0);
    expect(reconcileStorageWriteIntents).not.toHaveBeenCalled();
    expect(prismaTransaction).toHaveBeenCalledOnce();
  });

  it("bounds empty-tenant scans so one invocation cannot walk an unbounded fleet", async () => {
    setOrganizations(
      Array.from({ length: STORAGE_INTENT_ORG_SCAN_CAP + 5 }, (_, index) =>
        `org-${String(index).padStart(2, "0")}`
      )
    );

    const result = await sweepStorageWriteIntents(NOW);

    expect(result.orgsExamined).toBe(STORAGE_INTENT_ORG_SCAN_CAP);
    expect(reconcileStorageWriteIntents).toHaveBeenCalledTimes(
      STORAGE_INTENT_ORG_SCAN_CAP
    );
    expect(appConfigUpsert).toHaveBeenCalledTimes(
      STORAGE_INTENT_ORG_SCAN_CAP
    );
    expect(organizationFindMany).toHaveBeenCalledOnce();
    expect(organizationFindMany).toHaveBeenCalledWith({
      select: { id: true },
      orderBy: { id: "asc" },
      take: STORAGE_INTENT_ORG_SCAN_CAP,
    });
  });

  it("does not issue a wrap query when the post-cursor page is full", async () => {
    setOrganizations(
      Array.from({ length: STORAGE_INTENT_ORG_SCAN_CAP + 5 }, (_, index) =>
        `org-${String(index).padStart(2, "0")}`
      )
    );
    appConfigFindUnique.mockResolvedValue({ value: "org-04" });

    const result = await sweepStorageWriteIntents(NOW);

    expect(result.orgsExamined).toBe(STORAGE_INTENT_ORG_SCAN_CAP);
    expect(organizationFindMany).toHaveBeenCalledOnce();
    expect(organizationFindMany).toHaveBeenCalledWith({
      select: { id: true },
      orderBy: { id: "asc" },
      where: { id: { gt: "org-04" } },
      take: STORAGE_INTENT_ORG_SCAN_CAP,
    });
  });

  it("wraps from a deleted cursor without duplicating organizations", async () => {
    setOrganizations(["org-a", "org-c", "org-e"]);
    appConfigFindUnique.mockResolvedValue({ value: "org-b" });

    const result = await sweepStorageWriteIntents(NOW);

    expect(result.perOrg.map(({ orgId }) => orgId)).toEqual([
      "org-c",
      "org-e",
      "org-a",
    ]);
    expect(organizationFindMany.mock.calls).toEqual([
      [{
        select: { id: true },
        orderBy: { id: "asc" },
        where: { id: { gt: "org-b" } },
        take: STORAGE_INTENT_ORG_SCAN_CAP,
      }],
      [{
        select: { id: true },
        orderBy: { id: "asc" },
        where: { id: { lte: "org-b" } },
        take: STORAGE_INTENT_ORG_SCAN_CAP - 2,
      }],
    ]);
  });
});
