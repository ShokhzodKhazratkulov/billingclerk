import { beforeEach, describe, expect, it, vi } from "vitest";

const session = {
  orgId: "org-a",
  userId: "user-a",
  role: "dispatcher",
  email: "ops@test.example",
};

const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  requireAccess: vi.fn(),
  canUse: vi.fn(),
  connectionFindMany: vi.fn(),
  classificationGroupBy: vi.fn(),
  configured: vi.fn(),
  listLabels: vi.fn(),
  listThreads: vi.fn(),
  getThread: vi.fn(),
  listReceipts: vi.fn(),
  viewThread: vi.fn(),
  bulkRead: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mocks.requireOrgSession(...args),
}));
vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: (...args: unknown[]) =>
    mocks.requireAccess(...args),
  canUseGmailConnection: (...args: unknown[]) => mocks.canUse(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailConnection: { findMany: typeof mocks.connectionFindMany };
      gmailClassification: { groupBy: typeof mocks.classificationGroupBy };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({
      gmailConnection: { findMany: mocks.connectionFindMany },
      gmailClassification: { groupBy: mocks.classificationGroupBy },
    });
  },
}));
vi.mock("@/lib/gmail/client", () => ({
  isGmailConfigured: (...args: unknown[]) => mocks.configured(...args),
}));
vi.mock("@/lib/gmail/messages", () => ({
  listGmailLabels: (...args: unknown[]) => mocks.listLabels(...args),
  listGmailThreads: (...args: unknown[]) => mocks.listThreads(...args),
  getGmailThread: (...args: unknown[]) => mocks.getThread(...args),
}));
vi.mock("@/lib/gmail/read-state", () => ({
  listGmailThreadReadReceipts: (...args: unknown[]) =>
    mocks.listReceipts(...args),
}));
vi.mock("@/lib/gmail/thread-state", () => ({
  viewGmailThread: (...args: unknown[]) => mocks.viewThread(...args),
  bulkMarkGmailThreadsRead: (...args: unknown[]) => mocks.bulkRead(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));

import { NextRequest, NextResponse } from "next/server";
import { GET as getConnections } from "@/app/api/gmail/connections/route";
import { GET as getLabels } from "@/app/api/gmail/labels/route";
import { GET as getThreads } from "@/app/api/gmail/threads/route";
import { GET as getThread } from "@/app/api/gmail/threads/[id]/route";
import { POST as viewed } from "@/app/api/gmail/threads/viewed/route";
import { POST as bulkRead } from "@/app/api/gmail/threads/bulk-read/route";

const request = (path: string) => new NextRequest(`https://app.test${path}`);
const post = (path: string, body: unknown) =>
  new NextRequest(`https://app.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(session);
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: { id: "conn-a" },
  });
  mocks.canUse.mockReturnValue(true);
  mocks.configured.mockReturnValue(true);
  mocks.connectionFindMany.mockResolvedValue([]);
  mocks.classificationGroupBy.mockResolvedValue([]);
  mocks.listLabels.mockResolvedValue([]);
  mocks.listThreads.mockResolvedValue({
    threads: [],
    nextPageToken: null,
    resultSizeEstimate: 0,
  });
  mocks.getThread.mockResolvedValue({
    id: "thread-a",
    messages: [],
    truncated: false,
    omittedMessageCount: 0,
  });
  mocks.listReceipts.mockResolvedValue({ ok: true, value: [] });
  mocks.viewThread.mockResolvedValue({
    ok: true,
    value: { recorded: 2, markedRead: true },
  });
  mocks.bulkRead.mockResolvedValue({
    ok: true,
    value: { succeeded: 2, failed: 0 },
  });
});

describe("Gmail mailbox read routes", () => {
  it("returns authentication denial before touching tenant mailbox data", async () => {
    mocks.requireOrgSession.mockResolvedValueOnce(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await getConnections();
    expect(response.status).toBe(401);
    expect(mocks.connectionFindMany).not.toHaveBeenCalled();
    expect(mocks.classificationGroupBy).not.toHaveBeenCalled();
  });

  it("returns only non-secret accessible connection summaries", async () => {
    mocks.connectionFindMany.mockResolvedValueOnce([
      {
        id: "conn-a",
        emailAddress: "dispatch@test.example",
        status: "Active",
        scopes: "openid  email gmail.modify",
        lastSyncAt: new Date("2026-07-18T10:00:00Z"),
        lastErrorCode: null,
        lastErrorAt: null,
        createdAt: new Date("2026-07-01T00:00:00Z"),
        connectedByUserId: "user-owner",
        accessMode: "Roles",
        settingsVersion: 2,
        signatureHtml: "<p>hidden</p>",
        signatureText: "hidden",
        signatureEnabled: true,
        inboxGrants: [{ role: "dispatcher", userId: null }],
      },
    ]);
    mocks.classificationGroupBy.mockResolvedValueOnce([
      { gmailConnectionId: "conn-a", _count: { _all: 2 } },
    ]);
    mocks.canUse.mockImplementation(
      (_org: unknown, _connection: unknown, capability: string) =>
        capability === "view"
    );

    const response = await getConnections();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      configured: true,
      connections: [
        {
          id: "conn-a",
          emailAddress: "dispatch@test.example",
          status: "Active",
          scopes: ["openid", "email", "gmail.modify"],
          signatureEnabled: true,
          lastSyncAt: "2026-07-18T10:00:00.000Z",
          lastErrorCode: null,
          lastErrorAt: null,
          failedClassificationCount: 2,
          connectedAt: "2026-07-01T00:00:00.000Z",
          accessMode: "Roles",
          canView: true,
          canSend: false,
          canManage: false,
        },
      ],
    });
    expect(mocks.connectionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId: "org-a",
          status: {
            in: ["Connecting", "Active", "ReauthRequired", "Error"],
          },
        },
        select: expect.not.objectContaining({
          accessTokenEnc: expect.anything(),
          refreshTokenEnc: expect.anything(),
        }),
      })
    );
    expect(mocks.classificationGroupBy).toHaveBeenCalledWith({
      by: ["gmailConnectionId"],
      where: {
        orgId: "org-a",
        gmailConnectionId: { in: ["conn-a"] },
        status: "Failed",
      },
      _count: { _all: true },
    });
  });

  it("enforces view access before labels or thread provider reads", async () => {
    mocks.requireAccess.mockResolvedValue({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    const labels = await getLabels(
      request("/api/gmail/labels?connectionId=conn-a")
    );
    const threads = await getThreads(
      request("/api/gmail/threads?connectionId=conn-a")
    );
    const detail = await getThread(
      request("/api/gmail/threads/thread-a?connectionId=conn-a"),
      { params: Promise.resolve({ id: "thread-a" }) }
    );
    expect(labels.status).toBe(403);
    expect(threads.status).toBe(403);
    expect(detail.status).toBe(403);
    expect(mocks.requireAccess).toHaveBeenCalledTimes(3);
    expect(mocks.listLabels).not.toHaveBeenCalled();
    expect(mocks.listThreads).not.toHaveBeenCalled();
    expect(mocks.getThread).not.toHaveBeenCalled();
    expect(mocks.listReceipts).not.toHaveBeenCalled();
  });

  it("does not expose private Gmail label metadata to a management-only admin", async () => {
    mocks.requireOrgSession.mockResolvedValueOnce({
      ...session,
      userId: "user-admin",
      role: "admin",
    });
    mocks.requireAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });

    const response = await getLabels(
      request("/api/gmail/labels?connectionId=private-connection")
    );

    expect(response.status).toBe(403);
    expect(mocks.requireAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-a",
        userId: "user-admin",
        role: "admin",
      }),
      "private-connection",
      "view"
    );
    expect(mocks.listLabels).not.toHaveBeenCalled();
  });

  it("validates provider IDs and bounds thread-list search input", async () => {
    const invalid = await getLabels(
      request("/api/gmail/labels?connectionId=../other-org")
    );
    expect(invalid.status).toBe(400);
    expect(mocks.requireAccess).not.toHaveBeenCalled();

    const longQuery = `  ${"q".repeat(600)}  `;
    const listed = await getThreads(
      request(
        `/api/gmail/threads?connectionId=conn-a&labelId=INBOX&pageToken=page-1&q=${longQuery}`
      )
    );
    expect(listed.status).toBe(200);
    expect(mocks.listThreads).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      labelId: "INBOX",
      pageToken: "page-1",
      query: "q".repeat(500),
    });

    const badThread = await getThread(
      request("/api/gmail/threads/bad?connectionId=conn-a"),
      { params: Promise.resolve({ id: "../other-thread" }) }
    );
    expect(badThread.status).toBe(400);
    expect(mocks.getThread).not.toHaveBeenCalled();
  });

  it("joins local TMS viewers onto each provider message", async () => {
    mocks.getThread.mockResolvedValueOnce({
      id: "thread-a",
      messages: [
        { id: "message-a", bodyText: "Hello", readBy: [] },
        { id: "message-b", bodyText: "World", readBy: [] },
      ],
      truncated: false,
      omittedMessageCount: 0,
    });
    mocks.listReceipts.mockResolvedValueOnce({
      ok: true,
      value: [
        {
          gmailMessageId: "message-a",
          userId: "user-b",
          userName: "Bea",
          userEmail: "bea@test.example",
          readAt: "2026-07-19T12:00:00.000Z",
        },
      ],
    });

    const response = await getThread(
      request("/api/gmail/threads/thread-a?connectionId=conn-a"),
      { params: Promise.resolve({ id: "thread-a" }) }
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      messages: [
        {
          id: "message-a",
          readBy: [
            {
              userId: "user-b",
              name: "Bea",
              email: "bea@test.example",
              readAt: "2026-07-19T12:00:00.000Z",
            },
          ],
        },
        { id: "message-b", readBy: [] },
      ],
    });
    expect(mocks.getThread).toHaveBeenCalledWith(
      "org-a",
      "conn-a",
      "thread-a"
    );
    expect(mocks.listReceipts).toHaveBeenCalledWith(session, {
      connectionId: "conn-a",
      threadId: "thread-a",
    });
  });

  it("maps provider and database read failures to stable responses", async () => {
    mocks.connectionFindMany.mockRejectedValueOnce(new Error("database down"));
    const connections = await getConnections();
    expect(connections.status).toBe(500);
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), {
      scope: "api.gmail.connections.GET",
      extra: { orgId: "org-a" },
    });

    mocks.getThread.mockRejectedValueOnce(new Error("google unavailable"));
    const detail = await getThread(
      request("/api/gmail/threads/thread-a?connectionId=conn-a"),
      { params: Promise.resolve({ id: "thread-a" }) }
    );
    expect(detail.status).toBe(502);
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), {
      scope: "api.gmail.thread.GET",
      extra: {
        orgId: "org-a",
        connectionId: "conn-a",
        gmailThreadId: "thread-a",
      },
    });
  });
});

describe("Gmail read-state routes", () => {
  it("validates viewed input before the thread service", async () => {
    const response = await viewed(
      post("/api/gmail/threads/viewed", {
        connectionId: "conn-a",
        threadId: "../other",
      })
    );
    expect(response.status).toBe(400);
    expect(mocks.viewThread).not.toHaveBeenCalled();
  });

  it("marks a viewed thread and preserves typed access denials", async () => {
    const success = await viewed(
      post("/api/gmail/threads/viewed", {
        connectionId: "conn-a",
        threadId: "thread-a",
      })
    );
    expect(success.status).toBe(200);
    await expect(success.json()).resolves.toEqual({
      recorded: 2,
      markedRead: true,
    });
    expect(mocks.viewThread).toHaveBeenCalledWith(session, {
      connectionId: "conn-a",
      threadId: "thread-a",
    });

    mocks.viewThread.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    const denied = await viewed(
      post("/api/gmail/threads/viewed", {
        connectionId: "conn-a",
        threadId: "thread-a",
      })
    );
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toEqual({ error: "Forbidden" });
  });

  it("delegates bounded bulk read and reports partial provider results", async () => {
    const response = await bulkRead(
      post("/api/gmail/threads/bulk-read", {
        connectionId: "conn-a",
        threadIds: ["thread-a", "thread-b"],
      })
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      succeeded: 2,
      failed: 0,
    });
    expect(mocks.bulkRead).toHaveBeenCalledWith(session, {
      connectionId: "conn-a",
      threadIds: ["thread-a", "thread-b"],
    });

    mocks.bulkRead.mockResolvedValueOnce({
      ok: false,
      status: 400,
      code: "invalid_input",
    });
    const invalid = await bulkRead(
      post("/api/gmail/threads/bulk-read", {
        connectionId: "conn-a",
        threadIds: Array.from({ length: 51 }, (_, index) => `thread-${index}`),
      })
    );
    expect(invalid.status).toBe(400);
  });

  it("maps read-state provider exceptions without exposing their messages", async () => {
    const providerError = new Error("secret provider detail");
    mocks.viewThread.mockRejectedValueOnce(providerError);
    const response = await viewed(
      post("/api/gmail/threads/viewed", {
        connectionId: "conn-a",
        threadId: "thread-a",
      })
    );
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to mark Gmail thread as read",
    });
    expect(mocks.captureError).toHaveBeenCalledWith(providerError, {
      scope: "api.gmail.threads.viewed.POST",
      extra: {
        orgId: "org-a",
        connectionId: "conn-a",
        threadId: "thread-a",
      },
    });
  });
});
