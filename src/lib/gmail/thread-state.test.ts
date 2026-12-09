import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAccess: vi.fn(),
  gmailFetch: vi.fn(),
  getThread: vi.fn(),
  recordReads: vi.fn(),
  logAction: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: (...args: unknown[]) =>
    mocks.requireAccess(...args),
}));
vi.mock("@/lib/gmail/client", () => ({
  gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
}));
vi.mock("@/lib/gmail/messages", () => ({
  getGmailThread: (...args: unknown[]) => mocks.getThread(...args),
}));
vi.mock("@/lib/gmail/read-state", () => ({
  recordGmailMessageReads: (...args: unknown[]) => mocks.recordReads(...args),
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, run: (tx: object) => unknown) => run({ auditLog: {} }),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));

import type { OrgSession } from "@/lib/require-auth";
import {
  bulkMarkGmailThreadsRead,
  viewGmailThread,
} from "@/lib/gmail/thread-state";

const org: OrgSession = {
  orgId: "org-a",
  userId: "user-a",
  role: "dispatcher",
  email: "ops@test.example",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: { id: "conn-a" },
  });
  mocks.getThread.mockResolvedValue({
    id: "thread-a",
    messages: [{ id: "message-a" }, { id: "message-b" }],
  });
  mocks.recordReads.mockResolvedValue({
    ok: true,
    value: { created: 2 },
  });
  mocks.gmailFetch.mockResolvedValue({});
});

describe("viewGmailThread", () => {
  it("checks inbox visibility before fetching or mutating Gmail", async () => {
    mocks.requireAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    await expect(
      viewGmailThread(org, {
        connectionId: "conn-a",
        threadId: "thread-a",
      })
    ).resolves.toEqual({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    expect(mocks.getThread).not.toHaveBeenCalled();
    expect(mocks.recordReads).not.toHaveBeenCalled();
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
  });

  it("records the actual fetched message IDs then removes Gmail UNREAD", async () => {
    const result = await viewGmailThread(org, {
      connectionId: "conn-a",
      threadId: "thread-a",
    });
    expect(result).toEqual({
      ok: true,
      value: { recorded: 2, markedRead: true },
    });
    expect(mocks.getThread).toHaveBeenCalledWith(
      "org-a",
      "conn-a",
      "thread-a"
    );
    expect(mocks.recordReads).toHaveBeenCalledWith(org, {
      connectionId: "conn-a",
      threadId: "thread-a",
      messageIds: ["message-a", "message-b"],
    });
    expect(mocks.gmailFetch).toHaveBeenCalledWith(
      "org-a",
      "conn-a",
      "/threads/thread-a/modify",
      {
        method: "POST",
        body: JSON.stringify({ removeLabelIds: ["UNREAD"] }),
      }
    );
    expect(mocks.recordReads.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.gmailFetch.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER
    );
    expect(mocks.logAction).toHaveBeenCalledWith(
      org,
      expect.objectContaining({
        action: "gmail.thread.viewed",
        entityType: "GmailConnection",
        entityId: "conn-a",
        changes: {
          after: {
            requested: 1,
            succeeded: 1,
            failed: 0,
            localReceipts: 2,
          },
        },
      }),
      expect.any(Object)
    );
  });

  it("does not create receipts for an empty or mismatched provider thread", async () => {
    mocks.getThread.mockResolvedValueOnce({
      id: "other-thread",
      messages: [{ id: "message-a" }],
    });
    await expect(
      viewGmailThread(org, {
        connectionId: "conn-a",
        threadId: "thread-a",
      })
    ).resolves.toEqual({
      ok: false,
      status: 404,
      code: "not_found",
    });
    expect(mocks.recordReads).not.toHaveBeenCalled();
    expect(mocks.gmailFetch).not.toHaveBeenCalled();

    mocks.getThread.mockResolvedValueOnce({
      id: "thread-a",
      messages: [],
    });
    await expect(
      viewGmailThread(org, {
        connectionId: "conn-a",
        threadId: "thread-a",
      })
    ).resolves.toEqual({
      ok: false,
      status: 404,
      code: "not_found",
    });
  });

  it("does not change Gmail state when the receipt write is denied", async () => {
    mocks.recordReads.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    await expect(
      viewGmailThread(org, {
        connectionId: "conn-a",
        threadId: "thread-a",
      })
    ).resolves.toEqual({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
  });
});

describe("bulkMarkGmailThreadsRead", () => {
  it("bounds and validates the unique provider IDs before authorization", async () => {
    await expect(
      bulkMarkGmailThreadsRead(org, {
        connectionId: "conn-a",
        threadIds: [],
      })
    ).resolves.toEqual({
      ok: false,
      status: 400,
      code: "invalid_input",
    });
    await expect(
      bulkMarkGmailThreadsRead(org, {
        connectionId: "conn-a",
        threadIds: Array.from({ length: 51 }, (_, index) => `thread-${index}`),
      })
    ).resolves.toEqual({
      ok: false,
      status: 400,
      code: "invalid_input",
    });
    await expect(
      bulkMarkGmailThreadsRead(org, {
        connectionId: "conn-a",
        threadIds: ["../other"],
      })
    ).resolves.toEqual({
      ok: false,
      status: 400,
      code: "invalid_input",
    });
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
  });

  it("checks inbox access before the first bulk provider mutation", async () => {
    mocks.requireAccess.mockResolvedValueOnce({
      ok: false,
      status: 404,
      code: "not_found",
    });
    await expect(
      bulkMarkGmailThreadsRead(org, {
        connectionId: "conn-a",
        threadIds: ["thread-a"],
      })
    ).resolves.toEqual({
      ok: false,
      status: 404,
      code: "not_found",
    });
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
  });

  it("deduplicates IDs, caps provider concurrency at five, and reports partial failure", async () => {
    let active = 0;
    let maximumActive = 0;
    mocks.gmailFetch.mockImplementation(
      async (
        _orgId: string,
        _connectionId: string,
        path: string,
        init: { method: string; body: string }
      ) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        expect(init).toEqual({
          method: "POST",
          body: JSON.stringify({ removeLabelIds: ["UNREAD"] }),
        });
        await Promise.resolve();
        await Promise.resolve();
        active -= 1;
        if (path.includes("thread-3") || path.includes("thread-9")) {
          throw new Error("provider failure");
        }
        return {};
      }
    );
    const threadIds = [
      ...Array.from({ length: 12 }, (_, index) => `thread-${index}`),
      "thread-0",
      "thread-1",
    ];

    await expect(
      bulkMarkGmailThreadsRead(org, {
        connectionId: "conn-a",
        threadIds,
      })
    ).resolves.toEqual({
      ok: true,
      value: { succeeded: 10, failed: 2 },
    });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(12);
    expect(maximumActive).toBe(5);
    expect(mocks.recordReads).not.toHaveBeenCalled();
    expect(mocks.logAction).toHaveBeenCalledWith(
      org,
      expect.objectContaining({
        action: "gmail.threads.bulkRead",
        changes: { after: { requested: 12, succeeded: 10, failed: 2 } },
      }),
      expect.any(Object)
    );
  });

  it("keeps a provider success successful when the post-commit audit store is unavailable", async () => {
    mocks.logAction.mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(
      bulkMarkGmailThreadsRead(org, {
        connectionId: "conn-a",
        threadIds: ["thread-a"],
      })
    ).resolves.toEqual({ ok: true, value: { succeeded: 1, failed: 0 } });
    // logAction itself is normally fail-open; this pins the outer withOrg guard
    // too for a mocked or connection-level failure.
    expect(mocks.captureError).toHaveBeenCalled();
  });
});
