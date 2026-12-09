import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const rows = new Map<
    string,
    {
      id: string;
      status: string;
      attempts: number;
      updatedAt: Date;
    }
  >();
  const tx = {
    gmailClassification: {
      findFirst: vi.fn(async ({ where }: { where: { gmailMessageId: string } }) =>
        rows.get(where.gmailMessageId) ?? null
      ),
      createMany: vi.fn(
        async ({ data }: { data: { gmailMessageId: string } }) => {
          if (rows.has(data.gmailMessageId)) return { count: 0 };
          rows.set(data.gmailMessageId, {
            id: `claim-${data.gmailMessageId}`,
            status: "Processing",
            attempts: 1,
            updatedAt: new Date(),
          });
          return { count: 1 };
        }
      ),
      updateMany: vi.fn(async () => ({ count: 1 })),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    gmailConnection: {
      findFirst: vi.fn(),
      updateMany: vi.fn(
        async (args: { data?: Record<string, unknown> }) => {
          void args;
          return { count: 1 };
        }
      ),
    },
  };
  return {
    rows,
    tx,
    gmailFetch: vi.fn(),
    classify: vi.fn(),
    ensureLabels: vi.fn(),
    applyLabel: vi.fn(),
    getMessage: vi.fn(),
    captureError: vi.fn(),
    readIntakePolicy: vi.fn(),
    readLabels: vi.fn(),
    partitionIntake: vi.fn(),
  };
});

vi.mock("@/lib/with-org", () => ({
  withOrg: async (_orgId: string, run: (tx: typeof mocks.tx) => unknown) =>
    run(mocks.tx),
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/gmail/client", () => ({ gmailFetch: mocks.gmailFetch }));
vi.mock("@/lib/gmail/classify", () => ({
  classifyGmailMessage: mocks.classify,
}));
vi.mock("@/lib/gmail/labels", () => ({
  ensureGmailCategoryLabels: mocks.ensureLabels,
  applyGmailCategoryLabel: mocks.applyLabel,
}));
vi.mock("@/lib/gmail/messages", () => ({
  getGmailMessageForClassification: mocks.getMessage,
}));
vi.mock("@/lib/gmail/intake-policy", () => ({
  readGmailIntakePolicy: (...args: unknown[]) =>
    mocks.readIntakePolicy(...args),
  readGmailMessageLabels: (...args: unknown[]) => mocks.readLabels(...args),
  partitionGmailMessageRefsByIntake: (...args: unknown[]) =>
    mocks.partitionIntake(...args),
}));

import { classifyGmailMessageRef, syncGmailConnection } from "@/lib/gmail/sync";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows.clear();
  mocks.gmailFetch.mockReset();
  mocks.readIntakePolicy.mockReset();
  mocks.readLabels.mockReset();
  mocks.partitionIntake.mockReset();
  mocks.ensureLabels.mockReset();
  mocks.classify.mockReset();
  mocks.applyLabel.mockReset();
  mocks.getMessage.mockReset();
  mocks.readIntakePolicy.mockResolvedValue({
    mode: "AllExcept",
    labelIds: [],
  });
  mocks.readLabels.mockResolvedValue(["INBOX"]);
  mocks.partitionIntake.mockImplementation(
    async ({ messages, policy }: { messages: unknown[]; policy: unknown }) => ({
      accepted: messages,
      excluded: [],
      policy,
    })
  );
  mocks.ensureLabels.mockResolvedValue(new Map([["billing", "label-billing"]]));
  mocks.classify.mockResolvedValue({
    category: "billing",
    confidence: 0.95,
    reasoning: "Payment confirmation.",
  });
  mocks.applyLabel.mockResolvedValue("label-billing");
  mocks.getMessage.mockImplementation(
    async (_orgId: string, _connectionId: string, messageId: string) => {
      const suffix = messageId.split("-").at(-1);
      const threadId = messageId.startsWith("message-")
        ? `thread-${suffix}`
        : messageId.startsWith("final-")
          ? `final-thread-${suffix}`
          : `thread-${messageId}`;
      return {
        id: messageId,
        threadId,
        subject: "Payment",
        from: "broker@example.com",
        bodyText: "ACH sent",
        labelIds: ["INBOX"],
      };
    }
  );
  mocks.tx.gmailConnection.findFirst.mockResolvedValue({
    historyId: "100",
  });
});
describe("syncGmailConnection", () => {
  it("hands each recovery page to its durable side-effect gate before classification", async () => {
    const messages = [
      { id: "message-a", threadId: "thread-a" },
      { id: "message-b", threadId: "thread-b" },
    ];
    const onMessages = vi.fn().mockRejectedValue(
      new Error("recon page remains retryable")
    );
    mocks.gmailFetch.mockResolvedValueOnce({ messages });

    await expect(
      syncGmailConnection("org-a", "connection-a", { onMessages })
    ).rejects.toThrow("recon page remains retryable");
    expect(onMessages).toHaveBeenCalledWith(messages);
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.tx.gmailConnection.updateMany).not.toHaveBeenCalled();
  });

  it("pages past an already-classified first page so older mail cannot starve", async () => {
    const first = Array.from({ length: 50 }, (_, index) => ({
      id: `done-${index}`,
      threadId: `thread-done-${index}`,
    }));
    for (const ref of first) {
      mocks.rows.set(ref.id, {
        id: `claim-${ref.id}`,
        status: "Applied",
        attempts: 1,
        updatedAt: new Date(),
      });
    }
    const second = Array.from({ length: 10 }, (_, index) => ({
      id: `new-${index}`,
      threadId: `thread-new-${index}`,
    }));
    mocks.gmailFetch
      .mockResolvedValueOnce({ messages: first, nextPageToken: "page-2" })
      .mockResolvedValueOnce({ messages: second });

    const result = await syncGmailConnection("org-a", "connection-a");

    expect(result).toMatchObject({
      scanned: 60,
      skipped: 50,
      classified: 10,
      review: 0,
      failed: 0,
      hasMore: false,
    });
    expect(mocks.gmailFetch.mock.calls[1]?.[2]).toContain("pageToken=page-2");
    expect(mocks.classify).toHaveBeenCalledTimes(10);
    expect(mocks.applyLabel).toHaveBeenCalledTimes(10);
    expect(
      mocks.gmailFetch.mock.calls.some((call) => call[2] === "/profile")
    ).toBe(false);
  });

  it("labels a classifier failure for AI Review and continues the mailbox", async () => {
    mocks.gmailFetch
      .mockResolvedValueOnce({
        messages: [
          { id: "bad", threadId: "thread-bad" },
          { id: "good", threadId: "thread-good" },
        ],
      });
    mocks.classify.mockRejectedValueOnce(new Error("model unavailable"));

    const result = await syncGmailConnection("org-a", "connection-a");

    expect(result).toMatchObject({
      scanned: 2,
      classified: 1,
      review: 1,
      failed: 0,
      hasMore: false,
    });
    expect(mocks.captureError).toHaveBeenCalledTimes(1);
    expect(mocks.applyLabel).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        messageId: "bad",
        category: "ai-review",
      })
    );
    expect(mocks.tx.gmailConnection.updateMany).toHaveBeenCalledWith(
      {
        where: {
          id: "connection-a",
          orgId: "org-a",
          status: "Active",
          lastErrorCode: "classification_partial_failure",
        },
        data: {
          lastErrorCode: null,
          lastErrorAt: null,
        },
      }
    );
    expect(
      mocks.tx.gmailConnection.updateMany.mock.calls.at(-1)?.[0]?.data
    ).not.toHaveProperty("historyId");
  });

  it("treats an exhausted terminal failure as skipped, not retryable poison", async () => {
    mocks.rows.set("poison", {
      id: "claim-poison",
      status: "Failed",
      attempts: 3,
      updatedAt: new Date(0),
    });
    mocks.gmailFetch.mockResolvedValueOnce({
      messages: [{ id: "poison", threadId: "thread-poison" }],
    });

    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      scanned: 1,
      skipped: 1,
      failed: 0,
      hasMore: false,
    });
    expect(mocks.getMessage).not.toHaveBeenCalled();
  });

  it("reports an in-flight classification claim as incomplete recovery work", async () => {
    mocks.rows.set("in-flight", {
      id: "claim-in-flight",
      status: "Processing",
      attempts: 1,
      updatedAt: new Date(),
    });
    mocks.gmailFetch.mockResolvedValueOnce({
      messages: [{ id: "in-flight", threadId: "thread-in-flight" }],
    });

    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      scanned: 1,
      skipped: 1,
      failed: 0,
      hasMore: true,
    });
    expect(mocks.getMessage).not.toHaveBeenCalled();
  });

  it("retains bounded retry state when the AI Review fallback also fails", async () => {
    mocks.gmailFetch.mockResolvedValueOnce({
      messages: [
        { id: "bad", threadId: "thread-bad" },
        { id: "good", threadId: "thread-good" },
      ],
    });
    mocks.classify.mockRejectedValueOnce(new Error("model unavailable"));
    mocks.applyLabel
      .mockRejectedValueOnce(new Error("label API unavailable"))
      .mockResolvedValueOnce("label-billing");

    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      scanned: 2,
      classified: 1,
      review: 0,
      failed: 1,
      hasMore: true,
      nextCursor: { pageToken: null, afterMessageId: null },
    });
    expect(mocks.captureError).toHaveBeenCalledTimes(2);
    expect(mocks.tx.gmailConnection.updateMany).toHaveBeenCalledWith(
      {
        where: {
          id: "connection-a",
          orgId: "org-a",
          status: "Active",
          OR: [
            { lastErrorCode: null },
            { lastErrorCode: "classification_partial_failure" },
          ],
        },
        data: {
          lastErrorCode: "classification_partial_failure",
          lastErrorAt: expect.any(Date),
        },
      }
    );
  });

  it("replays from the earliest retryable failure before later batch progress", async () => {
    mocks.gmailFetch.mockResolvedValueOnce({
      messages: Array.from({ length: 11 }, (_, index) => ({
        id: `message-${index}`,
        threadId: `thread-${index}`,
      })),
    });
    mocks.classify.mockRejectedValueOnce(new Error("model unavailable"));
    mocks.applyLabel.mockRejectedValueOnce(new Error("review label unavailable"));

    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      scanned: 10,
      classified: 9,
      failed: 1,
      hasMore: true,
      nextCursor: { pageToken: null, afterMessageId: null },
    });
  });

  it("does not clear or overwrite a watch-owned connection error", async () => {
    mocks.gmailFetch.mockResolvedValueOnce({ messages: [] });

    await syncGmailConnection("org-a", "connection-a");

    const successfulSweepErrorWrite =
      mocks.tx.gmailConnection.updateMany.mock.calls.at(-1)?.[0];
    expect(successfulSweepErrorWrite).toEqual({
      where: {
        id: "connection-a",
        orgId: "org-a",
        status: "Active",
        lastErrorCode: "classification_partial_failure",
      },
      data: {
        lastErrorCode: null,
        lastErrorAt: null,
      },
    });

    mocks.gmailFetch.mockResolvedValueOnce({
      messages: [{ id: "bad", threadId: "thread-bad" }],
    });
    mocks.getMessage.mockRejectedValueOnce(new Error("bad MIME"));

    await syncGmailConnection("org-a", "connection-a");

    expect(mocks.tx.gmailConnection.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: "connection-a",
        orgId: "org-a",
        status: "Active",
        OR: [
          { lastErrorCode: null },
          { lastErrorCode: "classification_partial_failure" },
        ],
      },
      data: {
        lastErrorCode: "classification_partial_failure",
        lastErrorAt: expect.any(Date),
      },
    });
  });

  it("distinguishes an exactly-full final batch from unvisited Gmail work", async () => {
    const fullBatch = Array.from({ length: 10 }, (_, index) => ({
      id: `final-${index}`,
      threadId: `final-thread-${index}`,
    }));
    mocks.gmailFetch.mockResolvedValueOnce({ messages: fullBatch });
    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      classified: 10,
      hasMore: false,
    });

    mocks.rows.clear();
    mocks.gmailFetch.mockResolvedValueOnce({
      messages: [
        ...fullBatch,
        { id: "unvisited", threadId: "unvisited-thread" },
      ],
    });
    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      classified: 10,
      hasMore: true,
    });
  });

  it("reports another Gmail page when a full batch ends at a page boundary", async () => {
    mocks.gmailFetch.mockResolvedValueOnce({
      messages: Array.from({ length: 10 }, (_, index) => ({
        id: `message-${index}`,
        threadId: `thread-${index}`,
      })),
      nextPageToken: "page-2",
    });

    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      classified: 10,
      hasMore: true,
    });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);
  });

  it("reports work remaining when sparse Gmail pages hit the scan-page bound", async () => {
    for (let page = 1; page <= 20; page += 1) {
      mocks.gmailFetch.mockResolvedValueOnce({
        messages: [],
        nextPageToken: `page-${page + 1}`,
      });
    }

    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      scanned: 0,
      classified: 0,
      hasMore: true,
    });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(20);
    expect(mocks.classify).not.toHaveBeenCalled();
  });
});

describe("classifyGmailMessageRef", () => {
  it("distinguishes terminal rows from a concurrent in-flight claim", async () => {
    mocks.rows.set("processing", {
      id: "claim-processing",
      status: "Processing",
      attempts: 1,
      updatedAt: new Date(),
    });
    await expect(
      classifyGmailMessageRef({
        orgId: "org-a",
        connectionId: "connection-a",
        message: { id: "processing", threadId: "thread-processing" },
        labels: new Map([["billing", "label-billing"]]),
      })
    ).resolves.toEqual({ outcome: "pending", terminal: false });

    mocks.rows.set("exhausted", {
      id: "claim-exhausted",
      status: "Failed",
      attempts: 3,
      updatedAt: new Date(0),
    });
    await expect(
      classifyGmailMessageRef({
        orgId: "org-a",
        connectionId: "connection-a",
        message: { id: "exhausted", threadId: "thread-exhausted" },
        labels: new Map([["billing", "label-billing"]]),
      })
    ).resolves.toEqual({ outcome: "failed", terminal: true });

    mocks.rows.set("crashed-final", {
      id: "claim-crashed-final",
      status: "Processing",
      attempts: 3,
      updatedAt: new Date(0),
    });
    await expect(
      classifyGmailMessageRef({
        orgId: "org-a",
        connectionId: "connection-a",
        message: {
          id: "crashed-final",
          threadId: "thread-crashed-final",
        },
        labels: new Map([["billing", "label-billing"]]),
      })
    ).resolves.toEqual({ outcome: "failed", terminal: true });
    expect(mocks.tx.gmailClassification.updateMany).toHaveBeenCalledWith({
      where: {
        id: "claim-crashed-final",
        orgId: "org-a",
        status: "Processing",
        attempts: 3,
      },
      data: {
        status: "Failed",
        category: "ai-review",
        confidence: 0,
        reasoning: "Classification could not complete after repeated attempts.",
        lastErrorCode: "classification_attempts_exhausted",
      },
    });
    expect(mocks.getMessage).not.toHaveBeenCalled();
  });

  it("reclaims a retryable failed row through the shared classifier", async () => {
    mocks.rows.set("retry", {
      id: "claim-retry",
      status: "Failed",
      attempts: 1,
      updatedAt: new Date(0),
    });

    await expect(
      classifyGmailMessageRef({
        orgId: "org-a",
        connectionId: "connection-a",
        message: { id: "retry", threadId: "thread-retry" },
        labels: new Map([["billing", "label-billing"]]),
      })
    ).resolves.toEqual({ outcome: "classified", terminal: true });
    expect(mocks.getMessage).toHaveBeenCalledWith(
      "org-a",
      "connection-a",
      "retry"
    );
    expect(mocks.tx.gmailClassification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "claim-retry",
          status: "Failed",
          attempts: 1,
        }),
        data: expect.objectContaining({
          status: "Processing",
          attempts: { increment: 1 },
        }),
      })
    );
  });

  it("rechecks current policy before AI and releases an excluded claim", async () => {
    mocks.readIntakePolicy.mockResolvedValueOnce({
      mode: "OnlySelected", labelIds: [],
    });
    await expect(
      classifyGmailMessageRef({
        orgId: "org-a",
        connectionId: "connection-a",
        message: {
          id: "newly-excluded",
          threadId: "thread-newly-excluded",
          labelIds: ["INBOX"],
        },
        labels: new Map([["billing", "label-billing"]]),
        policy: { mode: "AllExcept", labelIds: [] },
      })
    ).resolves.toEqual({ outcome: "skipped", terminal: true });
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.applyLabel).not.toHaveBeenCalled();
    expect(mocks.tx.gmailClassification.deleteMany).toHaveBeenCalledWith({
      where: {
        id: "claim-newly-excluded",
        orgId: "org-a",
        status: "Processing",
      },
    });
  });
});
