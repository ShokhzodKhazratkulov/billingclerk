import { beforeEach, describe, expect, it, vi } from "vitest";

const deleteDocument = vi.fn();
const rows: Array<{
  id: string;
  orgId: string;
  key: string;
  value: string;
  updatedAt: Date;
}> = [];

function matchesGeneration(
  row: (typeof rows)[number],
  where: Record<string, unknown>
): boolean {
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.orgId !== undefined && row.orgId !== where.orgId) return false;
  if (typeof where.key === "string" && row.key !== where.key) return false;
  if (typeof where.value === "string" && row.value !== where.value) return false;
  if (where.updatedAt instanceof Date) {
    return row.updatedAt.getTime() === where.updatedAt.getTime();
  }
  return true;
}

const tx = {
  agentCursor: {
    findMany: vi.fn(async (args: {
      where: { updatedAt: { lt: Date } };
      take: number;
    }) =>
      rows
        .filter((row) => row.updatedAt < args.where.updatedAt.lt)
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
        .slice(0, args.take)
        .map(({ id, key, value, updatedAt }) => ({
          id,
          key,
          value,
          updatedAt: new Date(updatedAt),
        }))),
    deleteMany: vi.fn(async (args: { where: Record<string, unknown> }) => {
      const index = rows.findIndex((row) => matchesGeneration(row, args.where));
      if (index < 0) return { count: 0 };
      rows.splice(index, 1);
      return { count: 1 };
    }),
    updateMany: vi.fn(async (args: {
      where: Record<string, unknown>;
      data: { updatedAt?: Date };
    }) => {
      const row = rows.find((candidate) =>
        matchesGeneration(candidate, args.where)
      );
      if (!row) return { count: 0 };
      if (args.data.updatedAt) row.updatedAt = args.data.updatedAt;
      return { count: 1 };
    }),
  },
  document: { findFirst: vi.fn(async () => null) },
  roadsideInspection: { findFirst: vi.fn(async () => null) },
};

vi.mock("@/lib/storage", () => ({
  deleteDocument: (...args: unknown[]) => deleteDocument(...args),
  isOrgNamespacedKey: (key: string, orgId: string) =>
    key.startsWith(`documents/${orgId}/`),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(
    (_orgId: string, callback: (transaction: typeof tx) => unknown) =>
      callback(tx)
  ),
}));

import { withOrg } from "@/lib/with-org";
import {
  STORAGE_WRITE_INTENT_ROW_START_HEADROOM_MS,
  reconcileStorageWriteIntents,
  storageWriteIntentCursorKey,
} from "./storage-write-intent";

const ORG_ID = "org-a";
const FIRST_KEY = "documents/org-a/2026/08/first.pdf";
const SECOND_KEY = "documents/org-a/2026/08/second.pdf";
const SHA256 = "a".repeat(64);
const NOW = new Date("2026-08-14T18:00:00.000Z");
const OLD = new Date("2026-08-14T17:00:00.000Z");

function addIntent(id: string, key: string): void {
  rows.push({
    id,
    orgId: ORG_ID,
    key: storageWriteIntentCursorKey(key),
    value: JSON.stringify({ version: 1, key, sha256: SHA256 }),
    updatedAt: OLD,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  rows.length = 0;
  deleteDocument.mockResolvedValue(undefined);
});

describe("storage intent deadline and retry fairness", () => {
  it("moves a failed oldest generation to the tail across successive runs", async () => {
    addIntent("first", FIRST_KEY);
    addIntent("second", SECOND_KEY);
    deleteDocument
      .mockRejectedValueOnce(new Error("R2 timeout"))
      .mockResolvedValueOnce(undefined);

    const first = await reconcileStorageWriteIntents(ORG_ID, {
      now: NOW,
      limit: 1,
    });
    const second = await reconcileStorageWriteIntents(ORG_ID, {
      now: NOW,
      limit: 1,
    });

    expect(first).toMatchObject({ failed: 1, deadlineReached: false });
    expect(second).toMatchObject({ cleaned: 1, deadlineReached: false });
    expect(deleteDocument.mock.calls.map((call) => call[0])).toEqual([
      FIRST_KEY,
      SECOND_KEY,
    ]);
    expect(rows).toEqual([
      expect.objectContaining({ id: "first", updatedAt: NOW }),
    ]);
  });

  it("does not dispatch work that cannot fit receipt, delete, and settlement", async () => {
    addIntent("first", FIRST_KEY);

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: NOW,
      deadlineAt: STORAGE_WRITE_INTENT_ROW_START_HEADROOM_MS - 1,
      clock: () => 0,
    });

    expect(result).toEqual({
      scanned: 1,
      cleaned: 0,
      receipted: 0,
      failed: 0,
      deadlineReached: true,
    });
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(vi.mocked(withOrg).mock.calls[0][2]).toEqual({
      timeoutMs: 4_000,
      maxWaitMs: 1_000,
    });
  });
});
