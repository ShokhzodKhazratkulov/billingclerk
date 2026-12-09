import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireAccess: vi.fn(),
  backfill: vi.fn(),
  checkRateLimit: vi.fn(),
  rateLimitedResponse: vi.fn(),
  captureError: vi.fn(),
  logAction: vi.fn(),
  withOrg: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({
  requireRole: (...args: unknown[]) => mocks.requireRole(...args),
}));
vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: (...args: unknown[]) => mocks.requireAccess(...args),
}));
vi.mock("@/lib/gmail/document-source", () => ({
  backfillGmailDocumentSources: (...args: unknown[]) => mocks.backfill(...args),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => mocks.checkRateLimit(...args),
  rateLimitedResponse: (...args: unknown[]) => mocks.rateLimitedResponse(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => mocks.withOrg(...args),
}));

import { POST } from "./route";

const actor = {
  orgId: "org-a",
  userId: "owner-a",
  email: "owner@example.com",
  role: "owner",
};

function request(body: unknown) {
  return new NextRequest("https://app.test/api/gmail/source-links/backfill", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(actor);
  mocks.requireAccess.mockResolvedValue({ ok: true, connection: { id: "connection-a" } });
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.withOrg.mockImplementation(
    (_orgId: string, work: (tx: object) => unknown) => work({})
  );
  mocks.logAction.mockResolvedValue(undefined);
  mocks.backfill.mockResolvedValue({
    scanned: 1,
    linked: 1,
    notFound: 0,
    failed: 0,
    hasMore: false,
    nextCursor: null,
    remainingUnlinked: 0,
  });
});

describe("POST /api/gmail/source-links/backfill", () => {
  it("fails closed at the owner/admin role boundary", async () => {
    const denied = NextResponse.json({ error: "Forbidden" }, { status: 403 });
    mocks.requireRole.mockResolvedValue(denied);

    const response = await POST(request({ connectionId: "connection-a" }));

    expect(response).toBe(denied);
    expect(mocks.requireRole).toHaveBeenCalledWith(["owner", "admin"]);
    expect(mocks.backfill).not.toHaveBeenCalled();
  });

  it("requires sync permission for the exact mailbox", async () => {
    mocks.requireAccess.mockResolvedValue({
      ok: false,
      status: 403,
      code: "forbidden",
    });

    const response = await POST(request({ connectionId: "connection-a" }));

    expect(response.status).toBe(403);
    expect(mocks.requireAccess).toHaveBeenCalledWith(actor, "connection-a", "sync");
    expect(mocks.backfill).not.toHaveBeenCalled();
  });

  it("runs one bounded page and records a metadata-only audit", async () => {
    const response = await POST(
      request({ connectionId: "connection-a", cursor: "document-cursor" })
    );

    expect(response.status).toBe(200);
    expect(mocks.backfill).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "connection-a",
      cursor: "document-cursor",
      now: expect.any(Date),
    });
    expect(mocks.logAction).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ action: "gmail.source-links.backfill" }),
      {}
    );
  });
});
