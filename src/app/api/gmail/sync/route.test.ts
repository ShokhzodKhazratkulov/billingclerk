import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  requireAccess: vi.fn(),
  sync: vi.fn(),
  checkRateLimit: vi.fn(),
  captureError: vi.fn(),
  logAction: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: mocks.requireOrgSession,
}));
vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: mocks.requireAccess,
}));
vi.mock("@/lib/gmail/sync", () => ({
  syncGmailConnection: mocks.sync,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedResponse: vi.fn(),
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, run: (tx: object) => unknown) => run({ auditLog: {} }),
}));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/gmail/sync/route";
import {
  decodeGmailSyncContinuation,
  encodeGmailSyncContinuation,
} from "@/lib/gmail/sync-continuation";

const savedKey = process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
const session = {
  orgId: "org-a",
  userId: "user-a",
  role: "admin",
  email: "admin@test.example",
};
const binding = {
  orgId: "org-a",
  connectionId: "conn-a",
  from: "2026-07-01",
  to: "2026-07-19",
};
const requestRange = {
  connectionId: binding.connectionId,
  from: binding.from,
  to: binding.to,
};

function request(body: unknown) {
  return new NextRequest("https://app.test/api/gmail/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString(
    "base64"
  );
  mocks.requireOrgSession.mockResolvedValue(session);
  mocks.requireAccess.mockResolvedValue({ ok: true });
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.sync.mockResolvedValue({
    connectionId: "conn-a",
    scanned: 500,
    classified: 0,
    review: 0,
    skipped: 500,
    failed: 0,
    hasMore: true,
    nextCursor: {
      pageToken: "provider-page-11",
      afterMessageId: null,
    },
  });
});

afterEach(() => {
  if (savedKey === undefined) {
    delete process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  } else {
    process.env.GMAIL_TOKEN_ENCRYPTION_KEY = savedKey;
  }
});

describe("POST /api/gmail/sync continuation", () => {
  it("decodes the bound cursor and returns only a new opaque continuation", async () => {
    const continuation = encodeGmailSyncContinuation(binding, {
      pageToken: null,
      afterMessageId: "message-9",
    });
    const response = await POST(request({ ...requestRange, continuation }));

    expect(response.status).toBe(200);
    expect(mocks.requireAccess).toHaveBeenCalledWith(
      session,
      "conn-a",
      "sync"
    );
    expect(mocks.sync).toHaveBeenCalledWith("org-a", "conn-a", {
      from: "2026-07-01",
      to: "2026-07-19",
      continuation: {
        pageToken: null,
        afterMessageId: "message-9",
      },
    });
    const result = await response.json();
    expect(result).not.toHaveProperty("nextCursor");
    expect(result.continuation).not.toContain("provider-page-11");
    expect(
      decodeGmailSyncContinuation(result.continuation, binding)
    ).toEqual({
      pageToken: "provider-page-11",
      afterMessageId: null,
    });
    expect(mocks.logAction).toHaveBeenCalledWith(
      session,
      expect.objectContaining({
        action: "gmail.sync.manual",
        entityType: "GmailConnection",
        entityId: "conn-a",
        changes: {
          after: {
            scanned: 500,
            classified: 0,
            review: 0,
            skipped: 500,
            failed: 0,
            hasMore: true,
          },
        },
      }),
      expect.any(Object)
    );
  });

  it("denies a manager who is not allowed to view the private inbox", async () => {
    mocks.requireAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });

    const response = await POST(request(requestRange));

    expect(response.status).toBe(403);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("rejects tampered and cross-bound tokens before touching Gmail", async () => {
    const token = encodeGmailSyncContinuation(binding, {
      pageToken: "provider-page-2",
      afterMessageId: null,
    });
    const parts = token.split(".");
    parts[3] = `${parts[3][0] === "A" ? "B" : "A"}${parts[3].slice(1)}`;

    for (const body of [
      { ...requestRange, continuation: parts.join(".") },
      { ...requestRange, from: "2026-07-02", continuation: token },
    ]) {
      const response = await POST(request(body));
      expect(response.status).toBe(400);
    }
    expect(mocks.sync).not.toHaveBeenCalled();

    mocks.requireOrgSession.mockResolvedValueOnce({
      ...session,
      orgId: "org-b",
    });
    const crossTenant = await POST(
      request({ ...requestRange, continuation: token })
    );
    expect(crossTenant.status).toBe(400);
    expect(mocks.sync).not.toHaveBeenCalled();
  });
});
