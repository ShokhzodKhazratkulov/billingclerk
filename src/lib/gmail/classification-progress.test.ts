import { beforeEach, describe, expect, it, vi } from "vitest";

interface ClassificationRow {
  gmailMessageId: string;
  gmailThreadId: string;
  status: string;
  attempts: number;
  updatedAt: Date;
}

const mocks = vi.hoisted(() => {
  const rows = new Map<string, ClassificationRow>();
  const updateMany = vi.fn();
  const findMany = vi.fn();
  const tx = {
    gmailClassification: { updateMany, findMany },
  };
  return {
    rows,
    updateMany,
    findMany,
    tx,
    withOrg: vi.fn(),
  };
});

vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => mocks.withOrg(...args),
}));
vi.mock("@/lib/gmail/sync", () => ({
  GMAIL_CLASSIFICATION_EXHAUSTED_DATA: {
    status: "Failed",
    category: "ai-review",
    confidence: 0,
    reasoning: "Classification could not complete after repeated attempts.",
    lastErrorCode: "classification_attempts_exhausted",
  },
  GMAIL_CLASSIFIER_VERSION: 1,
  MAX_CLASSIFICATION_ATTEMPTS: 3,
  PROCESSING_STALE_MS: 10 * 60_000,
}));

import { readGmailClassificationProgress } from "@/lib/gmail/classification-progress";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows.clear();
  mocks.withOrg.mockImplementation(
    async (_orgId: string, run: (tx: typeof mocks.tx) => unknown) =>
      run(mocks.tx)
  );
  mocks.updateMany.mockImplementation(
    async ({
      where,
    }: {
      where: {
        gmailMessageId: { in: string[] };
        updatedAt: { lte: Date };
      };
    }) => {
      let count = 0;
      for (const messageId of where.gmailMessageId.in) {
        const row = mocks.rows.get(messageId);
        if (
          row?.status === "Processing" &&
          row.attempts >= 3 &&
          row.updatedAt <= where.updatedAt.lte
        ) {
          row.status = "Failed";
          row.updatedAt = new Date();
          count += 1;
        }
      }
      return { count };
    }
  );
  mocks.findMany.mockImplementation(
    async ({
      where,
    }: {
      where: { gmailMessageId: { in: string[] } };
    }) =>
      where.gmailMessageId.in.flatMap((messageId) => {
        const row = mocks.rows.get(messageId);
        return row ? [{ ...row }] : [];
      })
  );
});

describe("readGmailClassificationProgress", () => {
  it("partitions more than 2,000 refs with bounded tenant-scoped queries", async () => {
    const messages = Array.from({ length: 2_001 }, (_, index) => ({
      id: `message-${index}`,
      threadId: `thread-${index}`,
    }));
    for (let index = 0; index < 1_998; index += 1) {
      const message = messages[index];
      mocks.rows.set(message.id, {
        gmailMessageId: message.id,
        gmailThreadId: message.threadId,
        status: "Applied",
        attempts: 1,
        updatedAt: new Date(),
      });
    }
    mocks.rows.set("message-1998", {
      gmailMessageId: "message-1998",
      gmailThreadId: "thread-1998",
      status: "Processing",
      attempts: 3,
      updatedAt: new Date(Date.now() - 11 * 60_000),
    });
    mocks.rows.set("message-1999", {
      gmailMessageId: "message-1999",
      gmailThreadId: "wrong-thread",
      status: "Review",
      attempts: 1,
      updatedAt: new Date(),
    });
    mocks.rows.set("message-2000", {
      gmailMessageId: "message-2000",
      gmailThreadId: "thread-2000",
      status: "Processing",
      attempts: 1,
      updatedAt: new Date(),
    });

    const result = await readGmailClassificationProgress({
      orgId: "org-a",
      connectionId: "connection-a",
      messages,
    });

    expect(mocks.withOrg).toHaveBeenCalledTimes(1);
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
    expect(mocks.updateMany).toHaveBeenCalledTimes(5);
    expect(mocks.findMany).toHaveBeenCalledTimes(5);
    for (const call of mocks.findMany.mock.calls) {
      expect(call[0]).toEqual(
        expect.objectContaining({
          where: expect.objectContaining({
            orgId: "org-a",
            gmailConnectionId: "connection-a",
            classifierVersion: 1,
          }),
        })
      );
      expect(call[0].where.gmailMessageId.in.length).toBeLessThanOrEqual(500);
    }
    expect(result.terminalOutcomes.size).toBe(1_999);
    expect(result.terminalOutcomes.get("message-1998")).toBe("failed");
    expect(result.pendingIds).toEqual(new Set(["message-2000"]));
    expect(result.threadMismatchIds).toEqual(new Set(["message-1999"]));
  });

  it("avoids opening a tenant transaction for an empty history prefix", async () => {
    await expect(
      readGmailClassificationProgress({
        orgId: "org-a",
        connectionId: "connection-a",
        messages: [],
      })
    ).resolves.toEqual({
      terminalOutcomes: new Map(),
      pendingIds: new Set(),
      threadMismatchIds: new Set(),
    });
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
