import { beforeEach, describe, expect, it, vi } from "vitest";

interface TestConnection {
  id: string;
  emailAddress: string;
  historyId: string | null;
  status: string;
}

const mocks = vi.hoisted(() => ({
  connections: new Map<string, TestConnection[]>(),
  routeLookup: vi.fn(),
  withOrg: vi.fn(),
  gmailFetch: vi.fn(),
  ensureLabels: vi.fn(),
  classify: vi.fn(),
  readProgress: vi.fn(),
  drainRecon: vi.fn(),
  recoverStale: vi.fn(),
  sync: vi.fn(),
  advance: vi.fn(),
  partitionIntake: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: {
    $queryRaw: (...args: unknown[]) => mocks.routeLookup(...args),
  },
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => mocks.withOrg(...args),
}));
vi.mock("@/lib/gmail/client", () => ({
  gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
}));
vi.mock("@/lib/gmail/labels", () => ({
  ensureGmailCategoryLabels: (...args: unknown[]) =>
    mocks.ensureLabels(...args),
}));
vi.mock("@/lib/gmail/intake-policy", () => ({
  partitionGmailMessageRefsByIntake: (...args: unknown[]) =>
    mocks.partitionIntake(...args),
}));
vi.mock("@/lib/gmail/classification-progress", () => ({
  readGmailClassificationProgress: (...args: unknown[]) =>
    mocks.readProgress(...args),
}));
vi.mock("@/lib/gmail/recon-bridge", () => ({
  drainGmailReconBridge: (...args: unknown[]) => mocks.drainRecon(...args),
}));
vi.mock("@/lib/gmail/stale-recovery", () => ({
  recoverGmailStaleHistory: (...args: unknown[]) =>
    mocks.recoverStale(...args),
}));
vi.mock("@/lib/gmail/sync", () => ({
  MAX_MESSAGES_PER_SYNC: 5,
  classifyGmailMessageRef: (...args: unknown[]) => mocks.classify(...args),
  syncGmailConnection: (...args: unknown[]) => mocks.sync(...args),
  advanceGmailHistoryCursor: (...args: unknown[]) => mocks.advance(...args),
}));

import {
  processGmailHistoryCatchUp,
  processGmailPushNotification,
  resolveGmailPushConnection,
} from "@/lib/gmail/push";

function connection(
  historyId: string | null = "100",
  emailAddress = "dispatch@test.example"
): TestConnection {
  return {
    id: "conn-a",
    emailAddress,
    historyId,
    status: "Active",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connections.clear();
  mocks.connections.set("org-a", [connection()]);
  mocks.routeLookup.mockResolvedValue([
    { orgId: "org-a", connectionId: "conn-a" },
  ]);
  mocks.withOrg.mockImplementation(
    async (
      orgId: string,
      run: (tx: {
        gmailConnection: {
          findMany: (args: {
            where: { id: string; orgId: string; status: string };
          }) => Promise<TestConnection[]>;
        };
      }) => unknown
    ) =>
      run({
        gmailConnection: {
          findMany: async ({ where }) =>
            (mocks.connections.get(orgId) ?? []).filter(
              (row) =>
                row.id === where.id &&
                row.status === where.status
            ),
        },
      })
  );
  mocks.gmailFetch.mockResolvedValue({ history: [] });
  mocks.partitionIntake.mockImplementation(
    async ({ messages }: { messages: unknown[] }) => ({
      accepted: messages,
      excluded: [],
      policy: { mode: "AllExcept", labelIds: [] },
    })
  );
  mocks.ensureLabels.mockResolvedValue(
    new Map([
      ["billing", "label-billing"],
      ["ai-review", "label-review"],
    ])
  );
  mocks.classify.mockResolvedValue({
    outcome: "classified",
    terminal: true,
  });
  mocks.readProgress.mockResolvedValue({
    terminalOutcomes: new Map(),
    pendingIds: new Set(),
    threadMismatchIds: new Set(),
  });
  mocks.drainRecon.mockResolvedValue(undefined);
  mocks.recoverStale.mockResolvedValue({
    status: "recovered",
    orgId: "org-a",
    connectionId: "conn-a",
    startHistoryId: null,
    historyId: "500",
    pages: 1,
    refs: 0,
    classified: 0,
    review: 0,
    skipped: 0,
    failed: 0,
  });
  mocks.sync.mockResolvedValue({
    connectionId: "conn-a",
    scanned: 0,
    classified: 0,
    review: 0,
    skipped: 0,
    failed: 0,
    hasMore: false,
  });
  mocks.advance.mockResolvedValue("advanced");
});

describe("Gmail push tenant resolution", () => {
  it("performs one private route lookup then one exact RLS-scoped verification", async () => {
    mocks.routeLookup.mockResolvedValueOnce([
      { orgId: "org-100", connectionId: "conn-a" },
    ]);
    mocks.connections.clear();
    mocks.connections.set("org-100", [
      connection("900", "dispatch@test.example"),
    ]);

    await expect(
      resolveGmailPushConnection("  DISPATCH@Test.Example ")
    ).resolves.toEqual({
      orgId: "org-100",
      connectionId: "conn-a",
      emailAddress: "dispatch@test.example",
      historyId: "900",
    });
    expect(mocks.routeLookup).toHaveBeenCalledTimes(1);
    expect(mocks.withOrg).toHaveBeenCalledTimes(1);
    expect(mocks.withOrg).toHaveBeenCalledWith(
      "org-100",
      expect.any(Function)
    );
  });

  it("acks invalid or unmatched addresses without touching Gmail", async () => {
    await expect(
      processGmailPushNotification("not-an-email", "101")
    ).resolves.toMatchObject({ status: "unmatched", historyId: "101" });
    expect(mocks.routeLookup).not.toHaveBeenCalled();
    expect(mocks.gmailFetch).not.toHaveBeenCalled();

    mocks.routeLookup.mockResolvedValueOnce([]);
    await expect(
      processGmailPushNotification("unknown@test.example", "102")
    ).resolves.toMatchObject({ status: "unmatched" });
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
  });

  it("fails closed on an ambiguous route or stale cross-tenant target", async () => {
    mocks.routeLookup.mockResolvedValueOnce([
      { orgId: "org-a", connectionId: "conn-a" },
      { orgId: "org-b", connectionId: "conn-b" },
    ]);
    await expect(
      resolveGmailPushConnection("dispatch@test.example")
    ).rejects.toThrow("Ambiguous Gmail push route");
    expect(mocks.withOrg).not.toHaveBeenCalled();

    mocks.routeLookup.mockResolvedValueOnce([
      { orgId: "org-b", connectionId: "conn-a" },
    ]);
    await expect(
      resolveGmailPushConnection("dispatch@test.example")
    ).rejects.toThrow("failed tenant verification");
    expect(mocks.withOrg).toHaveBeenLastCalledWith(
      "org-b",
      expect.any(Function)
    );
  });

  it("rejects a route whose tenant row points at another normalized address", async () => {
    mocks.connections.set("org-a", [
      connection("900", "other@test.example"),
    ]);

    await expect(
      resolveGmailPushConnection("dispatch@test.example")
    ).rejects.toThrow("email mismatch");
  });
});

describe("Gmail push notification basics", () => {
  it("runs direct catch-up through the same Recon and cursor gates without email resolution", async () => {
    mocks.gmailFetch.mockResolvedValueOnce({
      history: [{
        id: "101",
        messagesAdded: [{
          message: {
            id: "message-1",
            threadId: "thread-1",
            labelIds: ["INBOX"],
          },
        }],
      }],
    });

    await expect(
      processGmailHistoryCatchUp(
        {
          orgId: "org-a",
          connectionId: "conn-a",
          historyId: "100",
        },
        "101"
      )
    ).resolves.toMatchObject({ status: "processed", historyId: "101" });
    expect(mocks.routeLookup).not.toHaveBeenCalled();
    expect(mocks.drainRecon).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      historyId: "101",
      messages: [
        {
          id: "message-1",
          threadId: "thread-1",
          labelIds: ["INBOX"],
        },
      ],
    });
    expect(mocks.advance).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      expectedHistoryId: "100",
      nextHistoryId: "101",
    });
  });

  it("acks stale and duplicate notifications without Gmail or AI work", async () => {
    await expect(
      processGmailPushNotification("dispatch@test.example", "100")
    ).resolves.toMatchObject({
      status: "noop",
      startHistoryId: "100",
      historyId: "100",
      refs: 0,
    });
    await expect(
      processGmailPushNotification("dispatch@test.example", "99")
    ).resolves.toMatchObject({ status: "noop", historyId: "99" });
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.advance).not.toHaveBeenCalled();
  });

  it("paginates to the notification boundary, dedupes messageAdded refs, and advances by CAS", async () => {
    mocks.gmailFetch
      .mockResolvedValueOnce({
        history: [
          {
            id: "101",
            messagesAdded: [
              {
                message: {
                  id: "message-1",
                  threadId: "thread-1",
                  labelIds: ["INBOX"],
                },
              },
              {
                message: {
                  id: "message-sent",
                  threadId: "thread-sent",
                  labelIds: ["SENT"],
                },
              },
            ],
          },
          {
            id: "102",
            messagesAdded: [
              {
                message: {
                  id: "message-1",
                  threadId: "thread-1",
                  labelIds: ["INBOX"],
                },
              },
            ],
          },
        ],
        nextPageToken: "page-2",
      })
      .mockResolvedValueOnce({
        history: [
          {
            id: "105",
            messagesAdded: [
              {
                message: {
                  id: "message-2",
                  threadId: "thread-2",
                  labelIds: ["INBOX"],
                },
              },
            ],
          },
          {
            id: "111",
            messagesAdded: [
              {
                message: {
                  id: "future-message",
                  threadId: "future-thread",
                  labelIds: ["INBOX"],
                },
              },
            ],
          },
        ],
      });
    mocks.classify
      .mockResolvedValueOnce({ outcome: "classified", terminal: true })
      .mockResolvedValueOnce({ outcome: "review", terminal: true });

    const result = await processGmailPushNotification(
      "dispatch@test.example",
      "110"
    );
    expect(result).toMatchObject({
      status: "processed",
      pages: 2,
      refs: 2,
      classified: 1,
      review: 1,
    });
    const firstPath = mocks.gmailFetch.mock.calls[0]?.[2] as string;
    expect(firstPath).toContain("startHistoryId=100");
    expect(firstPath).toContain("historyTypes=messageAdded");
    expect(firstPath).toContain("labelId=INBOX");
    expect(mocks.gmailFetch.mock.calls[1]?.[2]).toContain("pageToken=page-2");
    expect(mocks.classify.mock.calls.map((call) => call[0].message)).toEqual([
      { id: "message-1", threadId: "thread-1", labelIds: ["INBOX"] },
      { id: "message-2", threadId: "thread-2", labelIds: ["INBOX"] },
    ]);
    expect(mocks.drainRecon).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      historyId: "110",
      messages: [
        { id: "message-1", threadId: "thread-1", labelIds: ["INBOX"] },
        { id: "message-2", threadId: "thread-2", labelIds: ["INBOX"] },
      ],
    });
    expect(mocks.advance).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      expectedHistoryId: "100",
      nextHistoryId: "110",
    });
  });

  it("does not advance while another delivery still owns a message claim", async () => {
    mocks.gmailFetch.mockResolvedValue({
      history: [
        {
          id: "101",
          messagesAdded: [
            {
              message: {
                id: "message-1",
                threadId: "thread-1",
                labelIds: ["INBOX"],
              },
            },
          ],
        },
      ],
    });
    mocks.classify.mockResolvedValue({
      outcome: "pending",
      terminal: false,
    });

    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).rejects.toMatchObject({
      code: "classification_pending",
    });
    expect(mocks.advance).not.toHaveBeenCalled();
  });

  it("keeps the mailbox cursor behind unfinished recon ingestion", async () => {
    mocks.gmailFetch.mockResolvedValue({
      history: [{
        id: "101",
        messagesAdded: [{
          message: {
            id: "message-1",
            threadId: "thread-1",
            labelIds: ["INBOX"],
          },
        }],
      }],
    });
    mocks.drainRecon.mockRejectedValueOnce(
      new Error("recon delivery remains retryable")
    );

    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).rejects.toThrow("recon delivery remains retryable");
    expect(mocks.advance).not.toHaveBeenCalled();
  });

  it("gates stale-history recovery on the same Recon ledger", async () => {
    mocks.connections.set("org-a", [connection(null)]);
    mocks.recoverStale.mockRejectedValueOnce(
      new Error("recovery recon remains retryable")
    );

    await expect(
      processGmailPushNotification("dispatch@test.example", "500")
    ).rejects.toThrow("recovery recon remains retryable");
    expect(mocks.recoverStale).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      sourceHistoryId: null,
      targetHistoryId: "500",
    });
    expect(mocks.advance).not.toHaveBeenCalled();
  });
});
