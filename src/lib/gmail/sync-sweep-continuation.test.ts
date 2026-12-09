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
  };
  return {
    rows,
    tx,
    gmailFetch: vi.fn(),
    classify: vi.fn(),
    ensureLabels: vi.fn(),
    applyLabel: vi.fn(),
    getMessage: vi.fn(),
    updateHealth: vi.fn(),
    readIntakePolicy: vi.fn(),
    readLabels: vi.fn(),
    partitionIntake: vi.fn(),
  };
});

vi.mock("@/lib/with-org", () => ({
  withOrg: async (_orgId: string, run: (tx: typeof mocks.tx) => unknown) =>
    run(mocks.tx),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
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
vi.mock("@/lib/gmail/sync-health", () => ({
  updateGmailSyncHealth: mocks.updateHealth,
}));

import { syncGmailConnection } from "@/lib/gmail/sync";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows.clear();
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
    async (_orgId: string, _connectionId: string, messageId: string) => ({
      id: messageId,
      threadId: `thread-${messageId}`,
      subject: "Payment",
      from: "broker@example.com",
      bodyText: "ACH sent",
      labelIds: ["INBOX"],
    })
  );
  mocks.updateHealth.mockResolvedValue(undefined);
});

describe("manual Gmail sweep continuation", () => {
  it("continues past 500 terminal messages to page 11 instead of restarting", async () => {
    for (let index = 0; index < 550; index += 1) {
      mocks.rows.set(`done-${index}`, {
        id: `claim-done-${index}`,
        status: "Applied",
        attempts: 1,
        updatedAt: new Date(),
      });
    }
    mocks.gmailFetch.mockImplementation(
      async (_orgId: string, _connectionId: string, path: string) => {
        const pageToken = new URL(`https://gmail.test${path}`).searchParams.get(
          "pageToken"
        );
        const page = pageToken ? Number(pageToken.replace("page-", "")) : 1;
        const start = (page - 1) * 50;
        return {
          messages: Array.from({ length: 50 }, (_, offset) => ({
            id: `done-${start + offset}`,
            threadId: `thread-done-${start + offset}`,
          })),
          ...(page < 11 ? { nextPageToken: `page-${page + 1}` } : {}),
        };
      }
    );

    const first = await syncGmailConnection("org-a", "connection-a");
    expect(first).toMatchObject({
      scanned: 500,
      skipped: 500,
      classified: 0,
      hasMore: true,
      nextCursor: { pageToken: "page-11", afterMessageId: null },
    });

    const second = await syncGmailConnection("org-a", "connection-a", {
      continuation: first.nextCursor ?? undefined,
    });
    expect(second).toMatchObject({
      scanned: 50,
      skipped: 50,
      classified: 0,
      hasMore: false,
      nextCursor: null,
    });
    expect(mocks.gmailFetch.mock.calls.at(-1)?.[2]).toContain(
      "pageToken=page-11"
    );
  });

  it("resumes after the last visited message when the claim limit stops mid-page", async () => {
    const messages = Array.from({ length: 50 }, (_, index) => ({
      id: `new-${index}`,
      threadId: `thread-new-${index}`,
    }));
    mocks.gmailFetch.mockResolvedValue({ messages });

    const first = await syncGmailConnection("org-a", "connection-a");
    expect(first).toMatchObject({
      scanned: 10,
      classified: 10,
      hasMore: true,
      nextCursor: { pageToken: null, afterMessageId: "new-9" },
    });

    const second = await syncGmailConnection("org-a", "connection-a", {
      continuation: first.nextCursor ?? undefined,
    });
    expect(second).toMatchObject({
      scanned: 10,
      classified: 10,
      hasMore: true,
      nextCursor: { pageToken: null, afterMessageId: "new-19" },
    });
    expect(mocks.getMessage.mock.calls.slice(10, 20).map((call) => call[2]))
      .toEqual(Array.from({ length: 10 }, (_, index) => `new-${index + 10}`));
    expect(mocks.gmailFetch.mock.calls[1]?.[2]).not.toContain("pageToken=");
  });

  it("continues after 500 excluded messages instead of starving older allowed mail", async () => {
    mocks.partitionIntake.mockImplementation(
      async ({ messages, policy }: { messages: unknown[]; policy: unknown }) => ({
        accepted: [],
        excluded: messages,
        policy,
      })
    );
    mocks.gmailFetch.mockImplementation(
      async (_orgId: string, _connectionId: string, path: string) => {
        const pageToken = new URL(`https://gmail.test${path}`).searchParams.get(
          "pageToken"
        );
        const page = pageToken ? Number(pageToken.replace("page-", "")) : 1;
        const start = (page - 1) * 50;
        return {
          messages: Array.from({ length: 50 }, (_, offset) => ({
            id: `excluded-${start + offset}`,
            threadId: `thread-excluded-${start + offset}`,
          })),
          nextPageToken: `page-${page + 1}`,
        };
      }
    );

    await expect(
      syncGmailConnection("org-a", "connection-a")
    ).resolves.toMatchObject({
      scanned: 500,
      skipped: 500,
      classified: 0,
      hasMore: true,
      nextCursor: { pageToken: "page-11", afterMessageId: null },
    });
    expect(mocks.classify).not.toHaveBeenCalled();
  });
});
