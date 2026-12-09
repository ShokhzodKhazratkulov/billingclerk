import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  withOrg: vi.fn(),
  connectionLock: vi.fn(),
  connectionFindFirst: vi.fn(),
  connectionUpdateMany: vi.fn(),
  recoveryFindFirst: vi.fn(),
  recoveryCreateMany: vi.fn(),
  recoveryUpdateMany: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => mocks.withOrg(...args),
}));

import {
  GMAIL_HISTORY_GAP_REVIEW_CODE,
  checkpointGmailRecoveryPage,
  completeGmailHistoryRecovery,
  parseGmailRecoveryPageSnapshot,
  parseRecoveryMessageRefs,
  resetGmailRecoveryPagination,
  saveGmailRecoveryIntakeSnapshot,
  snapshotGmailRecoveryPage,
  type GmailHistoryRecoveryState,
} from "@/lib/gmail/stale-recovery-store";

const STATE: GmailHistoryRecoveryState = {
  id: "recovery-a",
  orgId: "org-a",
  gmailConnectionId: "conn-a",
  sourceHistoryId: "100",
  targetHistoryId: "200",
  status: "Processing",
  pageToken: "page-10",
  nextPageToken: null,
  pageMessageRefs: JSON.stringify([
    { id: "message-a", threadId: "thread-a" },
  ]),
  pagesProcessed: 10,
  messagesDiscovered: 500,
  pageTokenRestarts: 0,
  revision: 22,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.withOrg.mockImplementation(
    async (
      orgId: string,
      run: (tx: {
        $queryRaw: typeof mocks.connectionLock;
        gmailConnection: {
          findFirst: typeof mocks.connectionFindFirst;
          updateMany: typeof mocks.connectionUpdateMany;
        };
        gmailHistoryRecovery: {
          createMany: typeof mocks.recoveryCreateMany;
          findFirst: typeof mocks.recoveryFindFirst;
          updateMany: typeof mocks.recoveryUpdateMany;
        };
      }) => unknown
    ) => {
      expect(orgId).toBe("org-a");
      return run({
        $queryRaw: mocks.connectionLock,
        gmailConnection: {
          findFirst: mocks.connectionFindFirst,
          updateMany: mocks.connectionUpdateMany,
        },
        gmailHistoryRecovery: {
          createMany: mocks.recoveryCreateMany,
          findFirst: mocks.recoveryFindFirst,
          updateMany: mocks.recoveryUpdateMany,
        },
      });
    }
  );
  mocks.connectionLock.mockResolvedValue([
    { historyId: "100", settingsVersion: 1 },
  ]);
  mocks.connectionFindFirst.mockResolvedValue({ historyId: "100" });
  mocks.connectionUpdateMany.mockResolvedValue({ count: 1 });
  mocks.recoveryUpdateMany.mockResolvedValue({ count: 1 });
  mocks.recoveryFindFirst.mockResolvedValue(STATE);
});

describe("Gmail stale-history recovery store", () => {
  it("strictly validates durable page snapshots before replay", () => {
    expect(parseRecoveryMessageRefs(STATE.pageMessageRefs!)).toEqual([
      { id: "message-a", threadId: "thread-a" },
    ]);
    expect(() => parseRecoveryMessageRefs("{bad")).toThrow("invalid JSON");
    expect(() =>
      parseRecoveryMessageRefs(
        JSON.stringify([{ id: "message-a", threadId: "" }])
      )
    ).toThrow("malformed");
    expect(() =>
      parseRecoveryMessageRefs(
        JSON.stringify(
          Array.from({ length: 51 }, (_, index) => ({
            id: `message-${index}`,
            threadId: `thread-${index}`,
          }))
        )
      )
    ).toThrow("invalid size");
  });

  it("round-trips one compact intake decision per message", () => {
    const serialized = JSON.stringify({
      version: 1,
      settingsVersion: 7,
      messages: [
        {
          id: "message-a",
          threadId: "thread-a",
          intakeAccepted: false,
        },
      ],
    });
    expect(parseGmailRecoveryPageSnapshot(serialized)).toEqual({
      messages: [{ id: "message-a", threadId: "thread-a" }],
      intake: {
        settingsVersion: 7,
        messages: [
          {
            id: "message-a",
            threadId: "thread-a",
            intakeAccepted: false,
          },
        ],
      },
    });
    expect(() =>
      parseGmailRecoveryPageSnapshot(
        JSON.stringify({
          version: 1,
          settingsVersion: 7,
          messages: [
            {
              id: "message-a",
              threadId: "thread-a",
              intakeAccepted: "false",
            },
          ],
        })
      )
    ).toThrow("intake snapshot");
  });

  it("snapshots a provider page with an org-scoped revision CAS", async () => {
    mocks.recoveryUpdateMany.mockResolvedValueOnce({ count: 1 });
    mocks.recoveryFindFirst.mockResolvedValueOnce({
      ...STATE,
      pageMessageRefs: "[]",
      revision: 23,
    });

    await snapshotGmailRecoveryPage({
      state: { ...STATE, pageMessageRefs: null, nextPageToken: null },
      messages: [],
      nextPageToken: null,
    });

    expect(mocks.recoveryUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "recovery-a",
        orgId: "org-a",
        status: "Processing",
        revision: 22,
        pageMessageRefs: null,
      },
      data: {
        pageMessageRefs: "[]",
        nextPageToken: null,
        revision: { increment: 1 },
        lastErrorCode: null,
      },
    });
  });

  it("saves compact intake decisions only for the exact settings generation", async () => {
    mocks.connectionLock.mockResolvedValueOnce([
      {
        historyId: "100",
        settingsVersion: 7,
      },
    ]);
    mocks.recoveryFindFirst.mockResolvedValueOnce({
      ...STATE,
      revision: 23,
    });
    await expect(
      saveGmailRecoveryIntakeSnapshot({
        state: STATE,
        settingsVersion: 7,
        messages: [
          {
            id: "message-a",
            threadId: "thread-a",
            intakeAccepted: false,
          },
        ],
      })
    ).resolves.toMatchObject({ revision: 23 });

    expect(mocks.recoveryUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "recovery-a",
        orgId: "org-a",
        status: "Processing",
        revision: 22,
        pageMessageRefs: STATE.pageMessageRefs,
      },
      data: {
        pageMessageRefs: expect.stringContaining('"intakeAccepted":false'),
        revision: { increment: 1 },
        lastErrorCode: null,
      },
    });

    mocks.connectionLock.mockResolvedValueOnce([
      { historyId: "100", settingsVersion: 8 },
    ]);
    await expect(
      saveGmailRecoveryIntakeSnapshot({
        state: STATE,
        settingsVersion: 7,
        messages: [],
      })
    ).resolves.toBeNull();
    expect(mocks.recoveryUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("restarts invalid provider pagination once with a revision CAS", async () => {
    mocks.recoveryFindFirst.mockResolvedValueOnce({
      ...STATE,
      pageToken: null,
      pageMessageRefs: null,
      pagesProcessed: 0,
      messagesDiscovered: 0,
      pageTokenRestarts: 1,
      revision: 23,
    });

    await expect(
      resetGmailRecoveryPagination({
        ...STATE,
        pageMessageRefs: null,
      })
    ).resolves.toMatchObject({ pageTokenRestarts: 1, revision: 23 });

    expect(mocks.recoveryUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "recovery-a",
        orgId: "org-a",
        status: "Processing",
        revision: 22,
        pageToken: "page-10",
        pageMessageRefs: null,
        pageTokenRestarts: 0,
      },
      data: {
        pageToken: null,
        nextPageToken: null,
        pageMessageRefs: null,
        pagesProcessed: 0,
        messagesDiscovered: 0,
        pageTokenRestarts: 1,
        revision: { increment: 1 },
        lastErrorCode: "gmail_recovery_page_token_reset",
      },
    });

    await expect(
      resetGmailRecoveryPagination({
        ...STATE,
        pageMessageRefs: null,
        pageTokenRestarts: 1,
      })
    ).resolves.toBeNull();
    expect(mocks.recoveryUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("does not checkpoint a page after its intake settings generation changes", async () => {
    mocks.connectionLock.mockResolvedValueOnce([
      { historyId: "100", settingsVersion: 8 },
    ]);
    await expect(
      checkpointGmailRecoveryPage({
        state: { ...STATE, nextPageToken: "page-11" },
        messageCount: 1,
        settingsVersion: 7,
      })
    ).rejects.toMatchObject({
      code: "stale_history_recovery_incomplete",
    });
    expect(mocks.recoveryUpdateMany).not.toHaveBeenCalled();
  });

  it("locks the tenant connection before checkpointing the settings generation", async () => {
    await expect(
      checkpointGmailRecoveryPage({
        state: { ...STATE, nextPageToken: "page-11" },
        messageCount: 1,
        settingsVersion: 1,
      })
    ).resolves.toMatchObject({ id: "recovery-a" });

    const [strings, connectionId, orgId, status] =
      mocks.connectionLock.mock.calls[0]!;
    expect((strings as TemplateStringsArray).join("?")).toMatch(
      /FROM "GmailConnection"[\s\S]*FOR UPDATE/
    );
    expect([connectionId, orgId, status]).toEqual([
      "conn-a",
      "org-a",
      "Active",
    ]);
    expect(
      mocks.connectionLock.mock.invocationCallOrder[0]
    ).toBeLessThan(mocks.recoveryUpdateMany.mock.invocationCallOrder[0]!);
  });

  it("atomically advances only the expected cursor and leaves a Review health audit", async () => {
    await expect(
      completeGmailHistoryRecovery({
        state: STATE,
        messageCount: 1,
        settingsVersion: 1,
      })
    ).resolves.toEqual({
      cursor: "advanced",
      pagesProcessed: 11,
      messagesDiscovered: 501,
    });

    expect(mocks.connectionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "conn-a",
        orgId: "org-a",
        status: "Active",
        historyId: "100",
        settingsVersion: 1,
      },
      data: {
        historyId: "200",
        lastSyncAt: expect.any(Date),
        lastErrorCode: GMAIL_HISTORY_GAP_REVIEW_CODE,
        lastErrorAt: expect.any(Date),
      },
    });
    expect(mocks.recoveryUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "recovery-a",
        orgId: "org-a",
        status: "Processing",
        revision: 22,
        pageMessageRefs: STATE.pageMessageRefs,
      },
      data: expect.objectContaining({
        status: "Review",
        pageToken: null,
        nextPageToken: null,
        pageMessageRefs: null,
        pagesProcessed: { increment: 1 },
        messagesDiscovered: { increment: 1 },
        revision: { increment: 1 },
        lastErrorCode: GMAIL_HISTORY_GAP_REVIEW_CODE,
        completedAt: expect.any(Date),
      }),
    });
    expect(
      mocks.connectionUpdateMany.mock.invocationCallOrder[0]
    ).toBeLessThan(mocks.recoveryUpdateMany.mock.invocationCallOrder[0]!);
  });

  it("rejects a behind cursor conflict without writing cursor or Review state", async () => {
    mocks.connectionLock.mockResolvedValueOnce([
      { historyId: "150", settingsVersion: 1 },
    ]);

    await expect(
      completeGmailHistoryRecovery({
        state: STATE,
        messageCount: 1,
        settingsVersion: 1,
      })
    ).rejects.toThrow("cursor changed");
    expect(mocks.connectionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.recoveryUpdateMany).not.toHaveBeenCalled();
  });

  it("fails the transaction when the final recovery CAS is lost", async () => {
    mocks.recoveryUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      completeGmailHistoryRecovery({
        state: STATE,
        messageCount: 1,
        settingsVersion: 1,
      })
    ).rejects.toThrow("completion CAS was lost");
    // withOrg is a transaction in production, so the preceding connection CAS
    // rolls back with this throw instead of leaving a falsely advanced cursor.
    expect(mocks.connectionUpdateMany).toHaveBeenCalledTimes(1);
  });
});
