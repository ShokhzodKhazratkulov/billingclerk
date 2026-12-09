import { beforeEach, describe, expect, it, vi } from "vitest";

interface TestConnection {
  id: string;
  emailAddress: string;
  historyId: string | null;
  status: string;
}

const mocks = vi.hoisted(() => ({
  orgs: [] as { id: string }[],
  connections: new Map<string, TestConnection[]>(),
  organizationFindMany: vi.fn(),
  withOrg: vi.fn(),
  resolve: vi.fn(),
  gmailFetch: vi.fn(),
  ensureLabels: vi.fn(),
  classify: vi.fn(),
  readProgress: vi.fn(),
  drainRecon: vi.fn(),
  recover: vi.fn(),
  advance: vi.fn(),
  partitionIntake: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: {
    organization: { findMany: mocks.organizationFindMany },
  },
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => mocks.withOrg(...args),
}));
vi.mock("@/lib/gmail/push-connection", () => ({
  resolveGmailPushConnection: (...args: unknown[]) => mocks.resolve(...args),
}));
vi.mock("@/lib/gmail/client", () => {
  class GmailConnectionError extends Error {
    constructor(
      message: string,
      public readonly code: string
    ) {
      super(message);
      this.name = "GmailConnectionError";
    }
  }
  return {
    gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
    GmailConnectionError,
  };
});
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
  recoverGmailStaleHistory: (...args: unknown[]) => mocks.recover(...args),
}));
vi.mock("@/lib/gmail/sync", () => ({
  MAX_MESSAGES_PER_SYNC: 5,
  classifyGmailMessageRef: (...args: unknown[]) => mocks.classify(...args),
  advanceGmailHistoryCursor: (...args: unknown[]) => mocks.advance(...args),
}));

import {
  MAX_GMAIL_CLASSIFICATIONS_PER_PUSH,
  MAX_GMAIL_HISTORY_PAGES_PER_PUSH,
  MAX_GMAIL_HISTORY_REFS_PER_PUSH,
  processGmailPushNotification,
} from "@/lib/gmail/push";

const FORMER_ATOMIC_RECORD_CAP = 2_000;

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
  mocks.orgs.splice(0, mocks.orgs.length, { id: "org-a" });
  mocks.connections.clear();
  mocks.connections.set("org-a", [connection()]);

  mocks.organizationFindMany.mockImplementation(
    async (args: {
      take: number;
      cursor?: { id: string };
      skip?: number;
    }) => {
      const cursorIndex = args.cursor
        ? mocks.orgs.findIndex((org) => org.id === args.cursor?.id)
        : -1;
      const start = cursorIndex >= 0 ? cursorIndex + (args.skip ?? 0) : 0;
      return mocks.orgs.slice(start, start + args.take);
    }
  );
  mocks.partitionIntake.mockImplementation(
    async ({ messages }: { messages: unknown[] }) => ({
      accepted: messages,
      excluded: [],
      policy: { mode: "AllExcept", labelIds: [] },
    })
  );
  mocks.withOrg.mockImplementation(
    async (
      orgId: string,
      run: (tx: {
        gmailConnection: {
          findMany: (args: {
            where: { emailAddress: string; status: string };
          }) => Promise<TestConnection[]>;
        };
      }) => unknown
    ) =>
      run({
        gmailConnection: {
          findMany: async ({ where }) =>
            (mocks.connections.get(orgId) ?? []).filter(
              (row) =>
                row.emailAddress === where.emailAddress &&
                row.status === where.status
            ),
        },
      })
  );
  mocks.resolve.mockImplementation(async (emailAddress: string) => {
    const matches = [...mocks.connections.entries()].flatMap(
      ([orgId, connections]) =>
        connections
          .filter(
            (row) =>
              row.emailAddress === emailAddress && row.status === "Active"
          )
          .map((row) => ({
            orgId,
            connectionId: row.id,
            historyId: row.historyId,
          }))
    );
    if (matches.length > 1) throw new Error("Ambiguous Gmail connection");
    return matches[0] ?? null;
  });
  mocks.gmailFetch.mockResolvedValue({ history: [] });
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
  mocks.recover.mockResolvedValue({
    status: "recovered",
    orgId: "org-a",
    connectionId: "conn-a",
    startHistoryId: "100",
    historyId: "101",
    pages: 1,
    refs: 0,
    classified: 0,
    review: 0,
    skipped: 0,
    failed: 0,
  });
  mocks.advance.mockResolvedValue("advanced");
});

describe("Gmail push history progress and recovery", () => {
  it("propagates the INBOX-scoped history contract when labels are omitted", async () => {
    mocks.gmailFetch.mockResolvedValue({
      history: [
        {
          id: "101",
          messagesAdded: [
            { message: { id: "message-a", threadId: "thread-a" } },
          ],
        },
      ],
    });

    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).resolves.toMatchObject({
      status: "processed",
      refs: 1,
      classified: 1,
    });

    expect(String(mocks.gmailFetch.mock.calls[0]?.[2])).toContain(
      "labelId=INBOX"
    );
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);
    expect(mocks.partitionIntake).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      messages: [{ id: "message-a", threadId: "thread-a" }],
      knownInbox: true,
    });
  });

  it("bounds new classifications per delivery and leaves the cursor for redelivery", async () => {
    const messages = Array.from(
      { length: MAX_GMAIL_CLASSIFICATIONS_PER_PUSH + 1 },
      (_, index) => ({
        message: {
          id: `message-${index}`,
          threadId: `thread-${index}`,
          labelIds: ["INBOX"],
        },
      })
    );
    mocks.gmailFetch.mockResolvedValue({
      history: [{ id: "101", messagesAdded: messages }],
    });

    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).rejects.toMatchObject({
      code: "classification_limit",
    });
    expect(mocks.classify).toHaveBeenCalledTimes(
      MAX_GMAIL_CLASSIFICATIONS_PER_PUSH
    );
    expect(mocks.advance).not.toHaveBeenCalled();
  });

  it("checkpoints a complete record prefix before retrying an oversized window", async () => {
    const firstRecord = Array.from({ length: 300 }, (_, index) => ({
      message: {
        id: `first-${index}`,
        threadId: `first-thread-${index}`,
        labelIds: ["INBOX"],
      },
    }));
    const secondRecord = Array.from({ length: 300 }, (_, index) => ({
      message: {
        id: `second-${index}`,
        threadId: `second-thread-${index}`,
        labelIds: ["INBOX"],
      },
    }));
    mocks.gmailFetch.mockResolvedValue({
      history: [
        {
          id: "101",
          messagesAdded: firstRecord,
        },
        {
          id: "102",
          messagesAdded: secondRecord,
        },
      ],
    });
    mocks.classify.mockResolvedValue({
      outcome: "skipped",
      terminal: true,
    });
    mocks.readProgress.mockImplementation(
      async ({ messages }: { messages: { id: string }[] }) => ({
        terminalOutcomes: new Map(
          messages.map((message) => [message.id, "skipped"])
        ),
        pendingIds: new Set(),
        threadMismatchIds: new Set(),
      })
    );

    await expect(
      processGmailPushNotification("dispatch@test.example", "102")
    ).rejects.toMatchObject({
      code: "history_window_progressed",
    });
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.advance).toHaveBeenLastCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      expectedHistoryId: "100",
      nextHistoryId: "101",
    });

    mocks.connections.set("org-a", [connection("101")]);
    mocks.gmailFetch.mockResolvedValueOnce({
      history: [{ id: "102", messagesAdded: secondRecord }],
    });
    await expect(
      processGmailPushNotification("dispatch@test.example", "102")
    ).resolves.toMatchObject({
      status: "processed",
      startHistoryId: "101",
      historyId: "102",
      refs: 300,
    });
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.advance).toHaveBeenLastCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      expectedHistoryId: "101",
      nextHistoryId: "102",
    });
  });

  it("processes one oversized atomic record instead of wedging before it", async () => {
    mocks.gmailFetch.mockResolvedValue({
      history: [
        {
          id: "101",
          messagesAdded: Array.from(
            { length: MAX_GMAIL_HISTORY_REFS_PER_PUSH + 1 },
            (_, index) => ({
              message: {
                id: `message-${index}`,
                threadId: `thread-${index}`,
                labelIds: ["INBOX"],
              },
            })
          ),
        },
      ],
    });
    mocks.classify.mockResolvedValue({
      outcome: "skipped",
      terminal: true,
    });
    mocks.readProgress.mockImplementation(
      async ({ messages }: { messages: { id: string }[] }) => ({
        terminalOutcomes: new Map(
          messages.map((message) => [message.id, "skipped"])
        ),
        pendingIds: new Set(),
        threadMismatchIds: new Set(),
      })
    );

    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).resolves.toMatchObject({
      status: "processed",
      historyId: "101",
      refs: MAX_GMAIL_HISTORY_REFS_PER_PUSH + 1,
    });
    expect(mocks.advance).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      expectedHistoryId: "100",
      nextHistoryId: "101",
    });
    expect(mocks.classify).not.toHaveBeenCalled();
  });

  it("drains a record above the former atomic cap from its durable ledger before advancing", async () => {
    const messages = Array.from(
      { length: FORMER_ATOMIC_RECORD_CAP + 1 },
      (_, index) => ({
        message: {
          id: `message-${index}`,
          threadId: `thread-${index}`,
          labelIds: ["INBOX"],
        },
      })
    );
    mocks.gmailFetch.mockResolvedValue({
      history: [
        {
          id: "101",
          messagesAdded: messages,
        },
      ],
    });
    const terminalIds = new Set(
      messages
        .slice(0, -4)
        .map((entry) => entry.message.id)
    );
    mocks.readProgress.mockImplementation(
      async ({ messages: refs }: { messages: { id: string }[] }) => ({
        terminalOutcomes: new Map(
          refs
            .filter((message) => terminalIds.has(message.id))
            .map((message) => [message.id, "skipped"])
        ),
        pendingIds: new Set(),
        threadMismatchIds: new Set(),
      })
    );
    mocks.classify.mockImplementation(
      async ({ message }: { message: { id: string } }) => {
        terminalIds.add(message.id);
        return { outcome: "classified", terminal: true };
      }
    );

    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).rejects.toMatchObject({
      code: "classification_limit",
    });
    expect(mocks.classify).toHaveBeenCalledTimes(3);
    expect(terminalIds.size).toBe(FORMER_ATOMIC_RECORD_CAP);
    expect(
      mocks.classify.mock.calls.map((call) => call[0].message.id)
    ).toEqual(["message-1997", "message-1998", "message-1999"]);
    expect(mocks.advance).not.toHaveBeenCalled();

    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).resolves.toMatchObject({
      status: "processed",
      historyId: "101",
      refs: FORMER_ATOMIC_RECORD_CAP + 1,
    });
    expect(mocks.classify).toHaveBeenCalledTimes(4);
    expect(terminalIds.size).toBe(FORMER_ATOMIC_RECORD_CAP + 1);
    expect(mocks.readProgress).toHaveBeenCalledTimes(2);
    expect(mocks.readProgress.mock.calls[0]?.[0].messages).toHaveLength(
      FORMER_ATOMIC_RECORD_CAP + 1
    );
    expect(mocks.recover).not.toHaveBeenCalled();
    expect(mocks.advance).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      expectedHistoryId: "100",
      nextHistoryId: "101",
    });
  });

  it("uses recovery when the page bound has no complete checkpoint", async () => {
    for (let page = 1; page <= MAX_GMAIL_HISTORY_PAGES_PER_PUSH; page += 1) {
      mocks.gmailFetch.mockResolvedValueOnce({
        history: [],
        nextPageToken: `empty-page-${page + 1}`,
      });
    }
    await expect(
      processGmailPushNotification("dispatch@test.example", "101")
    ).resolves.toMatchObject({
      status: "recovered",
      historyId: "101",
    });
    expect(mocks.recover).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      sourceHistoryId: "100",
      targetHistoryId: "101",
    });
  });

  it("checkpoints the last complete page before retrying a page-bound window", async () => {
    for (let index = 1; index <= MAX_GMAIL_HISTORY_PAGES_PER_PUSH; index += 1) {
      mocks.gmailFetch.mockResolvedValueOnce({
        history: [{ id: String(100 + index), messagesAdded: [] }],
        nextPageToken: `page-${index + 1}`,
      });
    }

    await expect(
      processGmailPushNotification("dispatch@test.example", "121")
    ).rejects.toMatchObject({ code: "history_window_progressed" });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(
      MAX_GMAIL_HISTORY_PAGES_PER_PUSH
    );
    expect(mocks.advance).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      expectedHistoryId: "100",
      nextHistoryId: "120",
    });

    mocks.connections.set("org-a", [connection("120")]);
    mocks.gmailFetch.mockResolvedValueOnce({
      history: [{ id: "121", messagesAdded: [] }],
    });
    await expect(
      processGmailPushNotification("dispatch@test.example", "121")
    ).resolves.toMatchObject({
      status: "processed",
      startHistoryId: "120",
      historyId: "121",
    });
  });

  it("never checkpoints a prefix when a fetched record is malformed", async () => {
    mocks.gmailFetch.mockResolvedValue({
      history: [
        {
          id: "101",
          messagesAdded: [
            {
              message: {
                id: "valid-message",
                threadId: "valid-thread",
                labelIds: ["INBOX"],
              },
            },
          ],
        },
        {
          id: "102",
          messagesAdded: [{ message: { id: "message-without-thread" } }],
        },
      ],
    });
    await expect(
      processGmailPushNotification("dispatch@test.example", "102")
    ).rejects.toMatchObject({ code: "malformed_history" });
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.advance).not.toHaveBeenCalled();
  });

});
