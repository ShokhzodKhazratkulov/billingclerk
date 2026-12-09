import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAccess: vi.fn(),
  createMany: vi.fn(),
  findMany: vi.fn(),
  logAction: vi.fn(),
}));

vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: mocks.requireAccess,
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailMessageReadReceipt: {
        createMany: typeof mocks.createMany;
        findMany: typeof mocks.findMany;
      };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({
      gmailMessageReadReceipt: {
        createMany: mocks.createMany,
        findMany: mocks.findMany,
      },
    });
  },
}));

import type { OrgSession } from "@/lib/require-auth";
import {
  MAX_GMAIL_READ_RECEIPTS_PER_CALL,
  listGmailThreadReadReceipts,
  recordGmailMessageReads,
} from "@/lib/gmail/read-state";

const org: OrgSession = {
  orgId: "org-a",
  userId: "user-a",
  email: "user@test.example",
  role: "dispatcher",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: { id: "conn-a" },
  });
  mocks.createMany.mockResolvedValue({ count: 1 });
  mocks.findMany.mockResolvedValue([]);
});

describe("Gmail read ledger", () => {
  it("bounds and validates provider IDs before authorization or writes", async () => {
    await expect(
      recordGmailMessageReads(org, {
        connectionId: "conn-a",
        threadId: "../other",
        messageIds: ["message-a"],
      })
    ).resolves.toEqual({
      ok: false,
      status: 400,
      code: "invalid_input",
    });
    await expect(
      recordGmailMessageReads(org, {
        connectionId: "conn-a",
        threadId: "thread-a",
        messageIds: Array.from(
          { length: MAX_GMAIL_READ_RECEIPTS_PER_CALL + 1 },
          (_, index) => `message-${index}`
        ),
      })
    ).resolves.toEqual({
      ok: false,
      status: 400,
      code: "invalid_input",
    });
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.createMany).not.toHaveBeenCalled();
  });

  it("requires view access and performs an idempotent tenant-scoped insert", async () => {
    const readAt = new Date("2026-07-19T12:00:00.000Z");
    const result = await recordGmailMessageReads(org, {
      connectionId: "conn-a",
      threadId: "thread-a",
      messageIds: ["message-a", "message-a", "message-b"],
      readAt,
    });
    expect(result).toEqual({ ok: true, value: { created: 1 } });
    expect(mocks.requireAccess).toHaveBeenCalledWith(org, "conn-a", "view");
    expect(mocks.createMany).toHaveBeenCalledWith({
      data: [
        {
          orgId: "org-a",
          gmailConnectionId: "conn-a",
          gmailThreadId: "thread-a",
          gmailMessageId: "message-a",
          userId: "user-a",
          readAt,
        },
        {
          orgId: "org-a",
          gmailConnectionId: "conn-a",
          gmailThreadId: "thread-a",
          gmailMessageId: "message-b",
          userId: "user-a",
          readAt,
        },
      ],
      skipDuplicates: true,
    });
    expect(mocks.logAction).toHaveBeenCalledWith(
      org,
      {
        action: "gmail.readReceipt.create",
        entityType: "GmailConnection",
        entityId: "conn-a",
        changes: { after: { receiptsCreated: 1 } },
        route: "POST /api/gmail/threads/viewed",
      },
      expect.any(Object)
    );
  });

  it("does not double-log when every receipt is an idempotent duplicate", async () => {
    mocks.createMany.mockResolvedValueOnce({ count: 0 });
    await expect(recordGmailMessageReads(org, {
      connectionId: "conn-a",
      threadId: "thread-a",
      messageIds: ["message-a"],
    })).resolves.toEqual({ ok: true, value: { created: 0 } });
    expect(mocks.logAction).not.toHaveBeenCalled();
  });

  it("does not touch the ledger after an inbox denial", async () => {
    mocks.requireAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    await expect(
      recordGmailMessageReads(org, {
        connectionId: "conn-a",
        threadId: "thread-a",
        messageIds: ["message-a"],
      })
    ).resolves.toEqual({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    expect(mocks.createMany).not.toHaveBeenCalled();
  });

  it("lists only the authorized org/thread and returns member attribution", async () => {
    mocks.findMany.mockResolvedValueOnce([
      {
        gmailMessageId: "message-a",
        userId: "user-a",
        readAt: new Date("2026-07-19T12:00:00.000Z"),
        membership: {
          user: { name: "Alex", email: "alex@test.example" },
        },
      },
    ]);
    const result = await listGmailThreadReadReceipts(org, {
      connectionId: "conn-a",
      threadId: "thread-a",
    });
    expect(result).toEqual({
      ok: true,
      value: [
        {
          gmailMessageId: "message-a",
          userId: "user-a",
          userName: "Alex",
          userEmail: "alex@test.example",
          readAt: "2026-07-19T12:00:00.000Z",
        },
      ],
    });
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        orgId: "org-a",
        gmailConnectionId: "conn-a",
        gmailThreadId: "thread-a",
      },
      orderBy: [{ readAt: "asc" }, { id: "asc" }],
      select: {
        gmailMessageId: true,
        userId: true,
        readAt: true,
        membership: {
          select: {
            user: {
              select: { name: true, email: true },
            },
          },
        },
      },
    });
  });
});
