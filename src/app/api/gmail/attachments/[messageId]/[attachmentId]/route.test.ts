import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => {
  class AttachmentError extends Error {
    constructor(public readonly code: string) {
      super(code);
    }
  }
  return {
    AttachmentError,
    requireOrgSession: vi.fn(),
    requireAccess: vi.fn(),
    getAttachment: vi.fn(),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: mocks.requireOrgSession,
}));
vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: mocks.requireAccess,
}));
vi.mock("@/lib/gmail/attachments", () => ({
  GmailAttachmentDownloadError: mocks.AttachmentError,
  getGmailAttachment: mocks.getAttachment,
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import { GET } from "./route";

function request(connectionId = "connection-a") {
  return new NextRequest(
    `https://app.test/api/gmail/attachments/message-a/attachment-a?connectionId=${encodeURIComponent(connectionId)}`
  );
}

function context(messageId = "message-a", attachmentId = "attachment-a") {
  return { params: Promise.resolve({ messageId, attachmentId }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue({
    orgId: "org-a",
    userId: "user-a",
    role: "dispatcher",
  });
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: { id: "connection-a" },
  });
  mocks.getAttachment.mockResolvedValue({
    bytes: new Uint8Array([37, 80, 68, 70]),
    filename: "rate ✓.pdf",
    contentType: "application/pdf",
  });
});

describe("GET /api/gmail/attachments/[messageId]/[attachmentId]", () => {
  it("requires per-inbox view access and returns a forced safe download", async () => {
    const response = await GET(request(), context());

    expect(response.status).toBe(200);
    expect(mocks.requireOrgSession).toHaveBeenCalledOnce();
    expect(mocks.requireAccess).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-a", userId: "user-a" }),
      "connection-a",
      "view"
    );
    expect(mocks.getAttachment).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "connection-a",
      messageId: "message-a",
      attachmentId: "attachment-a",
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([37, 80, 68, 70])
    );
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-length")).toBe("4");
    expect(response.headers.get("content-disposition")).toContain(
      "attachment;"
    );
    expect(response.headers.get("content-disposition")).toContain(
      "filename*=UTF-8''rate%20%E2%9C%93.pdf"
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("short-circuits a rejected session before touching Gmail", async () => {
    mocks.requireOrgSession.mockResolvedValueOnce(
      NextResponse.json({ error: "Forbidden" }, { status: 403 })
    );
    const response = await GET(request(), context());
    expect(response.status).toBe(403);
    expect(mocks.getAttachment).not.toHaveBeenCalled();
  });

  it("short-circuits denied inbox access before touching Gmail", async () => {
    mocks.requireAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    const response = await GET(request(), context());
    expect(response.status).toBe(403);
    expect(mocks.getAttachment).not.toHaveBeenCalled();
  });

  it.each([
    ["bad connection", "bad connection", "message-a", "attachment-a"],
    ["bad message", "connection-a", "../message", "attachment-a"],
    ["bad attachment", "connection-a", "message-a", "attachment/id"],
  ])(
    "rejects %s identifiers before touching Gmail",
    async (_label, connectionId, messageId, attachmentId) => {
      const response = await GET(
        request(connectionId),
        context(messageId, attachmentId)
      );
      expect(response.status).toBe(400);
      expect(mocks.getAttachment).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["not_found", 404],
    ["too_large", 413],
    ["invalid_payload", 502],
  ])("maps bounded attachment error %s to %s", async (code, status) => {
    mocks.getAttachment.mockRejectedValueOnce(
      new mocks.AttachmentError(code)
    );
    const response = await GET(request(), context());
    expect(response.status).toBe(status);
  });

  it("returns 502 and records an unexpected provider failure", async () => {
    const error = new Error("Google unavailable");
    mocks.getAttachment.mockRejectedValueOnce(error);
    const response = await GET(request(), context());
    expect(response.status).toBe(502);
    expect(mocks.captureError).toHaveBeenCalledWith(error, {
      scope: "api.gmail.attachments.GET",
      extra: {
        orgId: "org-a",
        connectionId: "connection-a",
        gmailMessageId: "message-a",
      },
    });
  });
});
