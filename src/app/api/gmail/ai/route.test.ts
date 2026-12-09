import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const session = {
  orgId: "org-a",
  userId: "user-a",
  role: "dispatcher",
  email: "ops@test.example",
};

const mocks = vi.hoisted(() => {
  class AiError extends Error {
    constructor(
      message: string,
      public readonly code:
        | "unavailable"
        | "invalid_result"
        | "unsupported"
    ) {
      super(message);
      this.name = "GmailAiError";
    }
  }
  return {
    AiError,
    requireOrgSession: vi.fn(),
    requireAccess: vi.fn(),
    checkRateLimit: vi.fn(),
    rateLimitedResponse: vi.fn(),
    assist: vi.fn(),
    analyze: vi.fn(),
    dialogue: vi.fn(),
    customerUpdate: vi.fn(),
    documentAudit: vi.fn(),
    polish: vi.fn(),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: mocks.requireOrgSession,
}));
vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: mocks.requireAccess,
}));
vi.mock("@/lib/gmail/ai", () => ({
  GmailAiError: mocks.AiError,
  assistGmailThread: mocks.assist,
  analyzeGmailThread: mocks.analyze,
  dialogueAboutGmailThread: mocks.dialogue,
  draftGmailCustomerUpdate: mocks.customerUpdate,
  auditGmailAttachment: mocks.documentAudit,
  polishGmailDraft: mocks.polish,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
  rateLimitedResponse: mocks.rateLimitedResponse,
}));
vi.mock("@/lib/observe", () => ({
  captureError: mocks.captureError,
}));

import { POST } from "./route";

const results = {
  assist: {
    summary: "Summary",
    keyPoints: [],
    actionItems: [],
    suggestions: [
      { id: "concise-1", label: "Quick", tone: "concise", body: "Quick" },
      {
        id: "professional-2",
        label: "Formal",
        tone: "professional",
        body: "Formal",
      },
      { id: "warm-3", label: "Warm", tone: "warm", body: "Warm" },
    ],
  },
  analyze: {
    overview: "Overview",
    priority: "medium",
    sentiment: "neutral",
    actionItems: [],
    risks: [],
  },
  dialogue: {
    answer: "The ETA is not stated.",
    suggestedActions: ["Ask for ETA"],
  },
  customerUpdate: {
    subject: "Load update",
    body: "Load [number] is [status].",
    needsInput: ["load number", "status"],
  },
  documentAudit: {
    summary: "Readable document",
    documentType: "POD",
    findings: [],
    missingItems: [],
    risks: [],
    confidence: 0.9,
  },
  polish: {
    suggestions: [
      {
        id: "polish-concise-1",
        label: "Concise",
        tone: "concise",
        subject: "Status update",
        body: "The load was delivered.",
      },
      {
        id: "polish-professional-2",
        label: "Professional",
        tone: "professional",
        subject: "Delivery status update",
        body: "The load has been delivered.",
      },
      {
        id: "polish-warm-3",
        label: "Warm",
        tone: "warm",
        subject: "Delivery complete",
        body: "Good news—the load has been delivered.",
      },
    ],
  },
};

function request(body: unknown) {
  return new NextRequest("https://app.test/api/gmail/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function allAiMocks() {
  return [
    mocks.assist,
    mocks.analyze,
    mocks.dialogue,
    mocks.customerUpdate,
    mocks.documentAudit,
    mocks.polish,
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(session);
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: { id: "connection-a" },
  });
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.rateLimitedResponse.mockImplementation(
    ({ retryAfterSeconds }: { retryAfterSeconds: number }) =>
      NextResponse.json(
        { error: "Too many requests. Please wait a moment and try again." },
        {
          status: 429,
          headers: { "Retry-After": String(retryAfterSeconds) },
        }
      )
  );
  mocks.assist.mockResolvedValue(results.assist);
  mocks.analyze.mockResolvedValue(results.analyze);
  mocks.dialogue.mockResolvedValue(results.dialogue);
  mocks.customerUpdate.mockResolvedValue(results.customerUpdate);
  mocks.documentAudit.mockResolvedValue(results.documentAudit);
  mocks.polish.mockResolvedValue(results.polish);
});

describe("POST /api/gmail/ai dispatch", () => {
  it.each([
    [
      "thread-assist",
      {
        connectionId: "connection-a",
        action: "thread-assist",
        threadId: "thread-a",
      },
      mocks.assist,
      {
        orgId: "org-a",
        connectionId: "connection-a",
        threadId: "thread-a",
      },
      results.assist,
      "view",
    ],
    [
      "analyze",
      {
        connectionId: "connection-a",
        action: "analyze",
        threadId: "thread-a",
      },
      mocks.analyze,
      {
        orgId: "org-a",
        connectionId: "connection-a",
        threadId: "thread-a",
      },
      results.analyze,
      "view",
    ],
    [
      "dialogue",
      {
        connectionId: "connection-a",
        action: "dialogue",
        threadId: "thread-a",
        prompt: "What is the ETA?",
      },
      mocks.dialogue,
      {
        orgId: "org-a",
        connectionId: "connection-a",
        threadId: "thread-a",
        prompt: "What is the ETA?",
      },
      results.dialogue,
      "view",
    ],
    [
      "customer-update",
      {
        connectionId: "connection-a",
        action: "customer-update",
        threadId: "thread-a",
      },
      mocks.customerUpdate,
      {
        orgId: "org-a",
        connectionId: "connection-a",
        threadId: "thread-a",
      },
      results.customerUpdate,
      "view",
    ],
    [
      "document-audit",
      {
        connectionId: "connection-a",
        action: "document-audit",
        messageId: "message-a",
        attachmentId: "attachment-a",
      },
      mocks.documentAudit,
      {
        orgId: "org-a",
        connectionId: "connection-a",
        messageId: "message-a",
        attachmentId: "attachment-a",
      },
      results.documentAudit,
      "view",
    ],
    [
      "polish",
      {
        connectionId: "connection-a",
        action: "polish",
        subject: "status",
        body: "load delivered",
        tone: "professional",
      },
      mocks.polish,
      {
        subject: "status",
        body: "load delivered",
        tone: "professional",
      },
      results.polish,
      "send",
    ],
  ])(
    "authorizes and dispatches %s",
    async (action, body, actionMock, expectedArgs, result, capability) => {
      const response = await POST(request(body));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ action, result });
      expect(mocks.requireAccess).toHaveBeenCalledWith(
        session,
        "connection-a",
        capability
      );
      expect(mocks.checkRateLimit).toHaveBeenCalledWith("gmailAi", "org-a");
      expect(actionMock).toHaveBeenCalledWith(expectedArgs);
    }
  );
});

describe("POST /api/gmail/ai guards", () => {
  it("short-circuits a rejected session before inbox access or AI", async () => {
    mocks.requireOrgSession.mockResolvedValueOnce(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );

    const response = await POST(
      request({
        connectionId: "connection-a",
        action: "thread-assist",
        threadId: "thread-a",
      })
    );

    expect(response.status).toBe(401);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    for (const actionMock of allAiMocks()) {
      expect(actionMock).not.toHaveBeenCalled();
    }
  });

  it.each([
    [
      "forbidden",
      { ok: false, status: 403, code: "forbidden" },
      403,
      "Forbidden",
    ],
    [
      "missing",
      { ok: false, status: 404, code: "not_found" },
      404,
      "Gmail account not found",
    ],
  ])(
    "returns %s inbox access denial before rate limiting or AI",
    async (_label, denial, status, error) => {
      mocks.requireAccess.mockResolvedValueOnce(denial);

      const response = await POST(
        request({
          connectionId: "connection-a",
          action: "analyze",
          threadId: "thread-a",
        })
      );

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toEqual({ error });
      expect(mocks.checkRateLimit).not.toHaveBeenCalled();
      for (const actionMock of allAiMocks()) {
        expect(actionMock).not.toHaveBeenCalled();
      }
    }
  );

  it("rejects malformed action input before inbox access or spend", async () => {
    const response = await POST(
      request({
        connectionId: "../other-org",
        action: "polish",
        body: "",
        tone: "aggressive",
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    for (const actionMock of allAiMocks()) {
      expect(actionMock).not.toHaveBeenCalled();
    }
  });

  it("returns the org rate limit before invoking AI", async () => {
    mocks.checkRateLimit.mockResolvedValueOnce({
      ok: false,
      retryAfterSeconds: 17,
    });

    const response = await POST(
      request({
        connectionId: "connection-a",
        action: "document-audit",
        messageId: "message-a",
        attachmentId: "attachment-a",
      })
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("17");
    expect(mocks.rateLimitedResponse).toHaveBeenCalledWith({
      ok: false,
      retryAfterSeconds: 17,
    });
    for (const actionMock of allAiMocks()) {
      expect(actionMock).not.toHaveBeenCalled();
    }
  });
});

describe("POST /api/gmail/ai error mapping", () => {
  it.each([
    ["unsupported", new mocks.AiError("Unsupported file", "unsupported"), 400],
    [
      "provider unavailable",
      new mocks.AiError("Try again", "unavailable"),
      503,
    ],
    [
      "invalid provider result",
      new mocks.AiError("Incomplete", "invalid_result"),
      503,
    ],
    ["unexpected failure", new Error("provider exploded"), 502],
  ])("maps %s without leaking internals", async (_label, error, status) => {
    mocks.assist.mockRejectedValueOnce(error);

    const response = await POST(
      request({
        connectionId: "connection-a",
        action: "thread-assist",
        threadId: "thread-a",
      })
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({
      error:
        error instanceof mocks.AiError
          ? error.message
          : "Email AI could not complete this request",
    });
    expect(mocks.captureError).toHaveBeenCalledWith(error, {
      scope: "api.gmail.ai.POST",
      extra: {
        orgId: "org-a",
        connectionId: "connection-a",
        action: "thread-assist",
      },
    });
  });
});
