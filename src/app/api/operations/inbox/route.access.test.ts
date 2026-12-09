import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The four web operations-inbox routes: who gets in, what comes back out.
 *
 * `requireRole` is DELIBERATELY NOT MOCKED. Only `requireOrgSession` is, so the
 * real gate runs over the real `OPERATIONS_INBOX_VIEW_ROLES` — a 403 asserted
 * here is the gate actually refusing, not a mock agreeing that it would
 * (DEFECT_LOG C-2: a guard verified by reading it is a guard nobody ran).
 *
 * No database: the lib layer is mocked, because what these tests are about is
 * the HTTP boundary — the gate, the parse, the status mapping, the push
 * scheduling and the response projection. The lib behaviour is proven against
 * real PostgreSQL in `src/lib/operations-inbox/*.db.test.ts`.
 */
const {
  session,
  requireOrgSession,
  withOrg,
  tx,
  listOperationsInboxForOffice,
  readOperationsThread,
  readOperationsUnreadTotal,
  markOperationsConversationRead,
  sendOperationsInboxMessage,
  scheduleOperationsMessageNotification,
  checkRateLimit,
} = vi.hoisted(() => {
  const session = {
    orgId: "org_1",
    role: "dispatcher",
    email: "dispatch@example.test",
    userId: "user_1",
  };
  const tx = {};
  return {
    session,
    tx,
    // `Promise<unknown>`: the gate may also resolve to a NextResponse (401),
    // and that is a case these tests exercise.
    requireOrgSession: vi.fn(async (): Promise<unknown> => session),
    withOrg: vi.fn(async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    listOperationsInboxForOffice: vi.fn(),
    readOperationsThread: vi.fn(),
    readOperationsUnreadTotal: vi.fn(),
    markOperationsConversationRead: vi.fn(),
    sendOperationsInboxMessage: vi.fn(),
    scheduleOperationsMessageNotification: vi.fn(),
    checkRateLimit: vi.fn(async () => ({ ok: true }) as { ok: boolean; retryAfterSeconds?: number }),
  };
});

vi.mock("@/lib/require-auth", () => ({ requireOrgSession }));
vi.mock("@/lib/with-org", () => ({ withOrg }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/operations-inbox/read", () => ({
  listOperationsInboxForOffice,
  readOperationsThread,
  readOperationsUnreadTotal,
}));
vi.mock("@/lib/operations-inbox/mark-read", () => ({
  markOperationsConversationRead,
}));
vi.mock("@/lib/operations-inbox/send", () => ({ sendOperationsInboxMessage }));
vi.mock("@/lib/mobile/operations-notifications", () => ({
  scheduleOperationsMessageNotification,
}));
vi.mock("@/lib/rate-limit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/rate-limit")>(
    "@/lib/rate-limit"
  );
  return { ...actual, checkRateLimit };
});

import { NextRequest } from "next/server";
import { GET, POST } from "./route";
import { GET as UnreadGET } from "./unread/route";
import { GET as ThreadGET } from "./[conversationId]/route";
import { POST as ReadPOST } from "./[conversationId]/read/route";

const LIST = {
  conversations: [],
  unreadTotal: 0,
  generatedAt: "2026-09-10T12:00:00.000Z",
};

const ctx = (conversationId: string) => ({
  params: Promise.resolve({ conversationId }),
});

function post(body: unknown) {
  return new NextRequest("http://local/api/operations/inbox", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const VALID_SEND = {
  requestId: "web-inbox-000001",
  body: "Copy that.",
  conversationId: "conv_1",
};

beforeEach(() => {
  vi.clearAllMocks();
  session.role = "dispatcher";
  requireOrgSession.mockResolvedValue(session);
  withOrg.mockImplementation(
    async (_orgId: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)
  );
  listOperationsInboxForOffice.mockResolvedValue(LIST);
  readOperationsUnreadTotal.mockResolvedValue({ unreadTotal: 3 });
  readOperationsThread.mockResolvedValue({ conversation: {}, messages: [] });
  markOperationsConversationRead.mockResolvedValue(true);
  checkRateLimit.mockResolvedValue({ ok: true });
  sendOperationsInboxMessage.mockResolvedValue({
    ok: true,
    conversationId: "conv_1",
    messageId: "msg_1",
    targetDriverId: "drv_1",
    replayed: false,
  });
});

describe("role gate — the same three roles on every route", () => {
  const REFUSED = ["driver", "accountant", "readonly"];
  const ALLOWED = ["owner", "admin", "dispatcher"];

  it.each(REFUSED)("403s %s on all four routes", async (role) => {
    session.role = role;
    expect((await GET()).status).toBe(403);
    expect((await POST(post(VALID_SEND))).status).toBe(403);
    expect((await UnreadGET()).status).toBe(403);
    expect((await ThreadGET(post({}), ctx("conv_1"))).status).toBe(403);
    expect((await ReadPOST(post({}), ctx("conv_1"))).status).toBe(403);
    // Nothing downstream of the gate ran.
    expect(withOrg).not.toHaveBeenCalled();
    expect(sendOperationsInboxMessage).not.toHaveBeenCalled();
  });

  it.each(ALLOWED)("lets %s through", async (role) => {
    session.role = role;
    expect((await GET()).status).toBe(200);
    expect((await UnreadGET()).status).toBe(200);
    expect((await POST(post(VALID_SEND))).status).toBe(200);
  });

  it("401s an unauthenticated caller before any org work", async () => {
    const { NextResponse } = await import("next/server");
    requireOrgSession.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    expect((await GET()).status).toBe(401);
    expect(withOrg).not.toHaveBeenCalled();
  });
});

describe("GET /api/operations/inbox", () => {
  it("returns the list envelope from the reader", async () => {
    const res = await GET();
    expect(await res.json()).toEqual(LIST);
    expect(withOrg).toHaveBeenCalledWith("org_1", expect.any(Function));
  });

  it("500s (never leaks) when the reader throws", async () => {
    listOperationsInboxForOffice.mockRejectedValue(new Error("boom"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Failed to load operations messages",
    });
  });
});

describe("GET /api/operations/inbox/unread", () => {
  it("returns the unread envelope", async () => {
    const res = await UnreadGET();
    expect(await res.json()).toEqual({ unreadTotal: 3 });
  });
});

describe("GET /api/operations/inbox/[conversationId]", () => {
  it("404s when the reader answers null (missing OR another tenant's)", async () => {
    readOperationsThread.mockResolvedValue(null);
    const res = await ThreadGET(post({}), ctx("conv_other"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Conversation not found" });
  });

  it("passes the URL id straight to the org-scoped reader", async () => {
    await ThreadGET(post({}), ctx("conv_9"));
    expect(readOperationsThread).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org_1", driverId: null }),
      tx,
      "conv_9"
    );
  });
});

describe("POST /api/operations/inbox/[conversationId]/read", () => {
  it("200s {ok:true} when the cursor moved", async () => {
    const res = await ReadPOST(post({}), ctx("conv_1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("404s when the conversation is not in this org", async () => {
    markOperationsConversationRead.mockResolvedValue(false);
    const res = await ReadPOST(post({}), ctx("conv_other"));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/operations/inbox", () => {
  it("400s an invalid body before touching the database", async () => {
    const res = await POST(post({ requestId: "web-inbox-000001", body: "hi" }));
    expect(res.status).toBe(400);
    expect(sendOperationsInboxMessage).not.toHaveBeenCalled();
  });

  it("400s a non-JSON body rather than throwing a 500", async () => {
    const res = await POST(
      new NextRequest("http://local/api/operations/inbox", {
        method: "POST",
        body: "not json",
      })
    );
    expect(res.status).toBe(400);
  });

  it("returns ONLY the wire fields — targetDriverId never crosses", async () => {
    const res = await POST(post(VALID_SEND));
    expect(await res.json()).toEqual({
      ok: true,
      conversationId: "conv_1",
      messageId: "msg_1",
      replayed: false,
    });
  });

  it("pushes to the DRIVER as an office author", async () => {
    await POST(post(VALID_SEND));
    expect(scheduleOperationsMessageNotification).toHaveBeenCalledWith({
      orgId: "org_1",
      actorUserId: "user_1",
      actorDriverId: null,
      targetDriverId: "drv_1",
      conversationId: "conv_1",
      body: "Copy that.",
    });
  });

  it("does NOT push again on a replay", async () => {
    sendOperationsInboxMessage.mockResolvedValue({
      ok: true,
      conversationId: "conv_1",
      messageId: "msg_1",
      targetDriverId: "drv_1",
      replayed: true,
    });
    const res = await POST(post(VALID_SEND));
    expect(res.status).toBe(200);
    expect((await res.json()).replayed).toBe(true);
    expect(scheduleOperationsMessageNotification).not.toHaveBeenCalled();
  });

  it.each([
    ["forbidden", 403],
    ["target_required", 409],
    ["driver_not_found", 404],
    ["load_not_found", 404],
    ["conversation_not_found", 404],
    ["assignment_conflict", 409],
    ["idempotency_collision", 409],
  ])("maps %s to %i and sends no push", async (reason, status) => {
    sendOperationsInboxMessage.mockResolvedValue({ ok: false, reason });
    const res = await POST(post(VALID_SEND));
    expect(res.status).toBe(status);
    expect(scheduleOperationsMessageNotification).not.toHaveBeenCalled();
  });

  it("is bounded by the per-tenant limiter, keyed on the org", async () => {
    await POST(post(VALID_SEND));
    expect(checkRateLimit).toHaveBeenCalledWith("operationsMessage", "org_1");
  });

  it("429s WITHOUT sending when the limiter refuses", async () => {
    checkRateLimit.mockResolvedValue({ ok: false, retryAfterSeconds: 12 });
    const res = await POST(post(VALID_SEND));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("12");
    expect(sendOperationsInboxMessage).not.toHaveBeenCalled();
    expect(scheduleOperationsMessageNotification).not.toHaveBeenCalled();
  });

  it("does NOT throttle the reads", async () => {
    checkRateLimit.mockResolvedValue({ ok: false, retryAfterSeconds: 12 });
    expect((await GET()).status).toBe(200);
    expect((await UnreadGET()).status).toBe(200);
  });

  it("500s when the send throws", async () => {
    sendOperationsInboxMessage.mockRejectedValue(new Error("boom"));
    const res = await POST(post(VALID_SEND));
    expect(res.status).toBe(500);
  });
});
