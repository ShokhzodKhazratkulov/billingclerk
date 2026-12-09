import { beforeEach, describe, expect, it, vi } from "vitest";

interface RecoveryState {
  id: string;
  orgId: string;
  gmailConnectionId: string;
  sourceHistoryId: string | null;
  targetHistoryId: string;
  status: string;
  pageToken: string | null;
  nextPageToken: string | null;
  pageMessageRefs: string | null;
  pagesProcessed: number;
  messagesDiscovered: number;
  pageTokenRestarts: number;
  revision: number;
}

const mocks = vi.hoisted(() => ({
  gmailFetch: vi.fn(),
  processRefs: vi.fn(),
  claim: vi.fn(),
  snapshot: vi.fn(),
  checkpoint: vi.fn(),
  complete: vi.fn(),
  reset: vi.fn(),
  saveIntake: vi.fn(),
  partitionIntake: vi.fn(),
  readIntakePolicy: vi.fn(),
}));

vi.mock("@/lib/gmail/client", () => ({
  gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
}));
vi.mock("@/lib/gmail/push-message-processing", () => ({
  processGmailMessageRefs: (...args: unknown[]) => mocks.processRefs(...args),
}));
vi.mock("@/lib/gmail/intake-policy", () => ({
  partitionGmailMessageRefsByIntake: (...args: unknown[]) =>
    mocks.partitionIntake(...args),
  readGmailIntakePolicySnapshot: (...args: unknown[]) =>
    mocks.readIntakePolicy(...args),
}));
vi.mock("@/lib/gmail/stale-recovery-store", () => ({
  claimGmailHistoryRecovery: (...args: unknown[]) => mocks.claim(...args),
  snapshotGmailRecoveryPage: (...args: unknown[]) => mocks.snapshot(...args),
  checkpointGmailRecoveryPage: (...args: unknown[]) =>
    mocks.checkpoint(...args),
  completeGmailHistoryRecovery: (...args: unknown[]) =>
    mocks.complete(...args),
  resetGmailRecoveryPagination: (...args: unknown[]) =>
    mocks.reset(...args),
  saveGmailRecoveryIntakeSnapshot: (...args: unknown[]) =>
    mocks.saveIntake(...args),
  parseGmailRecoveryPageSnapshot: (serialized: string) => {
    const parsed = JSON.parse(serialized);
    return Array.isArray(parsed)
      ? { messages: parsed, intake: null }
      : {
          messages: parsed.messages.map(
            ({
              id,
              threadId,
            }: {
              id: string;
              threadId: string;
            }) => ({ id, threadId })
          ),
          intake: {
            settingsVersion: parsed.settingsVersion,
            messages: parsed.messages,
          },
        };
  },
}));

import {
  GMAIL_STALE_RECOVERY_PAGE_SIZE,
  recoverGmailStaleHistory,
} from "@/lib/gmail/stale-recovery";

const ARGS = {
  orgId: "org-a",
  connectionId: "conn-a",
  sourceHistoryId: "100",
  targetHistoryId: "200",
};

function initialState(): RecoveryState {
  return {
    id: "recovery-a",
    orgId: ARGS.orgId,
    gmailConnectionId: ARGS.connectionId,
    sourceHistoryId: ARGS.sourceHistoryId,
    targetHistoryId: ARGS.targetHistoryId,
    status: "Processing",
    pageToken: null,
    nextPageToken: null,
    pageMessageRefs: null,
    pagesProcessed: 0,
    messagesDiscovered: 0,
    pageTokenRestarts: 0,
    revision: 1,
  };
}

function installDurableStore(state = initialState()): {
  read: () => RecoveryState;
} {
  let durable = state;
  mocks.claim.mockImplementation(async () => durable);
  mocks.snapshot.mockImplementation(
    async ({
      messages,
      nextPageToken,
    }: {
      messages: { id: string; threadId: string }[];
      nextPageToken: string | null;
    }) => {
      durable = {
        ...durable,
        pageMessageRefs: JSON.stringify(messages),
        nextPageToken,
        revision: durable.revision + 1,
      };
      return durable;
    }
  );
  mocks.checkpoint.mockImplementation(
    async ({ messageCount }: { messageCount: number }) => {
      durable = {
        ...durable,
        pageToken: durable.nextPageToken,
        nextPageToken: null,
        pageMessageRefs: null,
        pagesProcessed: durable.pagesProcessed + 1,
        messagesDiscovered: durable.messagesDiscovered + messageCount,
        revision: durable.revision + 1,
      };
      return durable;
    }
  );
  mocks.saveIntake.mockImplementation(
    async ({
      messages,
      settingsVersion,
    }: {
      messages: {
        id: string;
        threadId: string;
        intakeAccepted: boolean;
      }[];
      settingsVersion: number;
    }) => {
      durable = {
        ...durable,
        pageMessageRefs: JSON.stringify({
          version: 1,
          settingsVersion,
          messages,
        }),
        revision: durable.revision + 1,
      };
      return durable;
    }
  );
  mocks.complete.mockImplementation(
    async ({ messageCount }: { messageCount: number }) => {
      durable = {
        ...durable,
        status: "Review",
        pageToken: null,
        nextPageToken: null,
        pageMessageRefs: null,
        pagesProcessed: durable.pagesProcessed + 1,
        messagesDiscovered: durable.messagesDiscovered + messageCount,
        revision: durable.revision + 1,
      };
      return {
        cursor: "advanced",
        pagesProcessed: durable.pagesProcessed,
        messagesDiscovered: durable.messagesDiscovered,
      };
    }
  );
  mocks.reset.mockImplementation(async () => {
    if (!durable.pageToken || durable.pageTokenRestarts !== 0) return null;
    durable = {
      ...durable,
      pageToken: null,
      nextPageToken: null,
      pageMessageRefs: null,
      pagesProcessed: 0,
      messagesDiscovered: 0,
      pageTokenRestarts: 1,
      revision: durable.revision + 1,
    };
    return durable;
  });
  return { read: () => durable };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readIntakePolicy.mockResolvedValue({
    policy: { mode: "AllExcept", labelIds: [] },
    settingsVersion: 1,
  });
  mocks.partitionIntake.mockImplementation(
    async ({ messages }: { messages: { id: string; threadId: string }[] }) => ({
      accepted: messages.map((message) => ({
        ...message,
        labelIds: ["INBOX"],
      })),
      excluded: [],
      policy: { mode: "AllExcept", labelIds: [] },
    })
  );
  mocks.processRefs.mockResolvedValue({
    classified: 0,
    review: 0,
    skipped: GMAIL_STALE_RECOVERY_PAGE_SIZE,
    failed: 0,
  });
  installDurableStore();
});

describe("expired Gmail history recovery", () => {
  it("resumes an exhaustive 550-message scan across 11 durable invocations", async () => {
    const pageCount = 11;
    mocks.gmailFetch.mockImplementation(
      async (_orgId: string, _connectionId: string, path: string) => {
        const url = new URL(`https://gmail.test${path}`);
        const token = url.searchParams.get("pageToken");
        const pageIndex = token ? Number(token.slice("page-".length)) : 0;
        return {
          messages: Array.from(
            { length: GMAIL_STALE_RECOVERY_PAGE_SIZE },
            (_, index) => ({
              id: `message-${pageIndex}-${index}`,
              threadId: `thread-${pageIndex}-${index}`,
            })
          ),
          nextPageToken:
            pageIndex + 1 < pageCount ? `page-${pageIndex + 1}` : undefined,
        };
      }
    );

    for (let page = 0; page < pageCount - 1; page += 1) {
      await expect(recoverGmailStaleHistory(ARGS)).rejects.toMatchObject({
        code: "stale_history_recovery_incomplete",
      });
      expect(mocks.complete).not.toHaveBeenCalled();
    }
    await expect(recoverGmailStaleHistory(ARGS)).resolves.toMatchObject({
      status: "recovered",
      pages: 11,
      refs: 550,
      historyId: "200",
    });

    expect(mocks.gmailFetch).toHaveBeenCalledTimes(11);
    expect(mocks.processRefs).toHaveBeenCalledTimes(11);
    expect(mocks.checkpoint).toHaveBeenCalledTimes(10);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    for (const call of mocks.gmailFetch.mock.calls) {
      const path = String(call[2]);
      expect(path).toContain("labelIds=INBOX");
      expect(path).toContain("maxResults=50");
      expect(path).not.toContain("newer_than");
      expect(path).not.toContain("&q=");
    }
  });

  it("does not silently omit messages older than seven days", async () => {
    mocks.gmailFetch.mockResolvedValue({
      messages: [
        { id: "message-from-last-year", threadId: "old-thread" },
      ],
    });

    await recoverGmailStaleHistory(ARGS);

    expect(mocks.processRefs).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      historyId: "200",
      messages: [
        {
          id: "message-from-last-year",
          threadId: "old-thread",
          labelIds: ["INBOX"],
        },
      ],
      knownInbox: true,
    });
    expect(String(mocks.gmailFetch.mock.calls[0]?.[2])).not.toContain("q=");
  });

  it("reuses a snapshotted page after a crash instead of refetching or advancing", async () => {
    const store = installDurableStore();
    mocks.gmailFetch.mockResolvedValue({
      messages: [{ id: "message-1", threadId: "thread-1" }],
    });
    mocks.processRefs
      .mockRejectedValueOnce(new Error("worker crashed"))
      .mockResolvedValueOnce({
        classified: 1,
        review: 0,
        skipped: 0,
        failed: 0,
      });

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toThrow(
      "worker crashed"
    );
    expect(store.read().pageMessageRefs).toContain("message-1");
    expect(mocks.complete).not.toHaveBeenCalled();

    await expect(recoverGmailStaleHistory(ARGS)).resolves.toMatchObject({
      status: "recovered",
    });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);
    expect(mocks.processRefs).toHaveBeenCalledTimes(2);
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it("persists non-empty policy decisions instead of resolving 50 labels again on redelivery", async () => {
    const messages = Array.from(
      { length: GMAIL_STALE_RECOVERY_PAGE_SIZE },
      (_, index) => ({
        id: `message-${index}`,
        threadId: `thread-${index}`,
      })
    );
    mocks.readIntakePolicy.mockResolvedValue({
      policy: {
        mode: "AllExcept",
        labelIds: ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL"],
      },
      settingsVersion: 7,
    });
    mocks.gmailFetch.mockResolvedValue({ messages });
    mocks.partitionIntake.mockImplementationOnce(
      async ({ messages: refs }: { messages: typeof messages }) => ({
        accepted: refs
          .filter((_, index) => index % 2 === 0)
          .map((message) => ({ ...message, labelIds: ["INBOX"] })),
        excluded: refs
          .filter((_, index) => index % 2 === 1)
          .map((message, index) => ({
            ...message,
            labelIds: [
              "INBOX",
              index % 2 === 0
                ? "CATEGORY_PROMOTIONS"
                : "CATEGORY_SOCIAL",
            ],
          })),
        policy: {
          mode: "AllExcept",
          labelIds: ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL"],
        },
      })
    );
    mocks.processRefs
      .mockRejectedValueOnce(
        Object.assign(new Error("bounded work remains"), {
          code: "classification_limit",
        })
      )
      .mockResolvedValueOnce({
        classified: 25,
        review: 0,
        skipped: 25,
        failed: 0,
      });

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toMatchObject({
      code: "classification_limit",
    });
    await expect(recoverGmailStaleHistory(ARGS)).resolves.toMatchObject({
      status: "recovered",
    });

    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);
    expect(mocks.partitionIntake).toHaveBeenCalledTimes(1);
    expect(
      mocks.partitionIntake.mock.calls.reduce(
        (count, call) =>
          count +
          (
            call[0] as {
              messages: { id: string; threadId: string }[];
            }
          ).messages.length,
        0
      )
    ).toBe(GMAIL_STALE_RECOVERY_PAGE_SIZE);
    expect(mocks.partitionIntake.mock.calls[0]?.[0]).toMatchObject({
      messages,
      policy: {
        mode: "AllExcept",
        labelIds: ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL"],
      },
      knownInbox: true,
    });
    expect(mocks.saveIntake).toHaveBeenCalledTimes(1);
    expect(mocks.saveIntake.mock.calls[0]?.[0]).toMatchObject({
      settingsVersion: 7,
      messages: expect.arrayContaining([
        { ...messages[0], intakeAccepted: true },
        { ...messages[1], intakeAccepted: false },
      ]),
    });
    expect(mocks.processRefs).toHaveBeenCalledTimes(2);
  });

  it("rehydrates the durable page after an intake settings generation changes", async () => {
    mocks.gmailFetch.mockResolvedValue({
      messages: [{ id: "message-1", threadId: "thread-1" }],
    });
    mocks.readIntakePolicy
      .mockResolvedValueOnce({
        policy: {
          mode: "AllExcept",
          labelIds: ["CATEGORY_PROMOTIONS"],
        },
        settingsVersion: 7,
      })
      .mockResolvedValueOnce({
        policy: {
          mode: "AllExcept",
          labelIds: ["CATEGORY_SOCIAL"],
        },
        settingsVersion: 8,
      });
    mocks.processRefs
      .mockRejectedValueOnce(
        Object.assign(new Error("bounded work remains"), {
          code: "classification_limit",
        })
      )
      .mockResolvedValueOnce({
        classified: 1,
        review: 0,
        skipped: 0,
        failed: 0,
      });

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toMatchObject({
      code: "classification_limit",
    });
    await expect(recoverGmailStaleHistory(ARGS)).resolves.toMatchObject({
      status: "recovered",
    });

    expect(mocks.partitionIntake).toHaveBeenCalledTimes(2);
    expect(mocks.saveIntake.mock.calls.map((call) => call[0].settingsVersion))
      .toEqual([7, 8]);
  });

  it("does not process or advance after losing the page-snapshot CAS", async () => {
    mocks.gmailFetch.mockResolvedValue({
      messages: [{ id: "message-1", threadId: "thread-1" }],
    });
    mocks.snapshot.mockResolvedValueOnce(null);

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toMatchObject({
      code: "cursor_conflict",
    });
    expect(mocks.processRefs).not.toHaveBeenCalled();
    expect(mocks.checkpoint).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("rejects a provider page token that would loop without progress", async () => {
    installDurableStore({
      ...initialState(),
      pageToken: "page-1",
      pagesProcessed: 1,
      revision: 3,
    });
    mocks.gmailFetch.mockResolvedValue({
      messages: [],
      nextPageToken: "page-1",
    });

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toMatchObject({
      code: "malformed_history",
    });
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(mocks.processRefs).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("restarts once when Gmail invalidates a stored page token", async () => {
    const store = installDurableStore({
      ...initialState(),
      pageToken: "expired-page",
      pagesProcessed: 4,
      messagesDiscovered: 200,
      revision: 9,
    });
    const { GmailConnectionError } = await import(
      "@/lib/gmail/client-error"
    );
    mocks.gmailFetch
      .mockRejectedValueOnce(
        new GmailConnectionError(
          "Gmail API request failed (400)",
          "google_error",
          { providerHttpStatus: 400, requestStage: "response" }
        )
      )
      .mockResolvedValueOnce({
        messages: [{ id: "message-1", threadId: "thread-1" }],
      });

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toMatchObject({
      code: "stale_history_recovery_incomplete",
    });
    expect(store.read()).toMatchObject({
      pageToken: null,
      pagesProcessed: 0,
      messagesDiscovered: 0,
      pageTokenRestarts: 1,
    });

    await expect(recoverGmailStaleHistory(ARGS)).resolves.toMatchObject({
      status: "recovered",
    });
    expect(mocks.reset).toHaveBeenCalledTimes(1);
  });

  it("does not loop page-one resets after the persisted budget is exhausted", async () => {
    installDurableStore({
      ...initialState(),
      pageToken: "expired-again",
      pageTokenRestarts: 1,
      revision: 11,
    });
    const { GmailConnectionError } = await import(
      "@/lib/gmail/client-error"
    );
    const providerError = new GmailConnectionError(
      "Gmail API request failed (400)",
      "google_error",
      { providerHttpStatus: 400, requestStage: "response" }
    );
    mocks.gmailFetch.mockRejectedValueOnce(providerError);

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toBe(providerError);
    expect(mocks.reset).not.toHaveBeenCalled();
  });

  it("never advances while classification is nonterminal", async () => {
    mocks.gmailFetch.mockResolvedValue({
      messages: [{ id: "message-1", threadId: "thread-1" }],
    });
    mocks.processRefs.mockRejectedValueOnce(
      Object.assign(new Error("classification pending"), {
        code: "classification_pending",
      })
    );

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toMatchObject({
      code: "classification_pending",
    });
    expect(mocks.checkpoint).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("never advances while Recon ingestion is nonterminal", async () => {
    mocks.gmailFetch.mockResolvedValue({
      messages: [{ id: "message-1", threadId: "thread-1" }],
    });
    mocks.processRefs.mockRejectedValueOnce(
      Object.assign(new Error("Recon delivery limit"), {
        code: "delivery_limit",
      })
    );

    await expect(recoverGmailStaleHistory(ARGS)).rejects.toMatchObject({
      code: "delivery_limit",
    });
    expect(mocks.checkpoint).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("finishes the older durable target then retries a newer notification delta", async () => {
    mocks.gmailFetch.mockResolvedValue({ messages: [] });

    await expect(
      recoverGmailStaleHistory({ ...ARGS, targetHistoryId: "250" })
    ).rejects.toMatchObject({ code: "history_window_progressed" });
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });
});
