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
  checkRateLimit: vi.fn(),
  rateLimitedResponse: vi.fn(),
  hashPayload: vi.fn(),
  claimSend: vi.fn(),
  finishAttempt: vi.fn(),
  send: vi.fn(),
  logAction: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mocks.requireOrgSession(...args),
}));
vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: (...args: unknown[]) =>
    mocks.requireAccess(...args),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => mocks.checkRateLimit(...args),
  rateLimitedResponse: (...args: unknown[]) =>
    mocks.rateLimitedResponse(...args),
}));
vi.mock("@/lib/gmail/send-attempt", () => ({
  hashGmailSendPayload: (...args: unknown[]) => mocks.hashPayload(...args),
  claimGmailSend: (...args: unknown[]) => mocks.claimSend(...args),
  finishGmailSendAttempt: (...args: unknown[]) =>
    mocks.finishAttempt(...args),
}));
vi.mock("@/lib/gmail/send-message", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gmail/send-message")>()),
  sendGmailMessage: (...args: unknown[]) => mocks.send(...args),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: Record<string, unknown>) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({ tenantTransaction: true });
  },
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
}));
vi.mock("@/lib/client-ip", () => ({ clientIp: () => "192.0.2.1" }));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));

import { NextRequest, NextResponse } from "next/server";
import { GmailConnectionError } from "@/lib/gmail/client";
import { POST as sendEmail } from "@/app/api/gmail/send/route";

const REQUEST_ID = "6e36f0cb-244d-4ff4-9c3c-9b9572dc2f3b";

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    connectionId: "conn-a",
    requestId: REQUEST_ID,
    mode: "Reply",
    to: ["broker@test.example"],
    cc: ["ops@test.example"],
    subject: "Re: Load 42",
    body: "Driver arrived.",
    threadId: "thread-a",
    inReplyTo: "<message-a@test.example>",
    references: "<message-a@test.example>",
    includeSignature: true,
    ...overrides,
  };
}

function jsonRequest(body: unknown) {
  return new NextRequest("https://app.test/api/gmail/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "gmail-route-test",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(session);
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: { id: "conn-a", sendConfirmationMode: "Never" },
  });
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.rateLimitedResponse.mockReturnValue(
    NextResponse.json({ error: "rate limited" }, { status: 429 })
  );
  mocks.hashPayload.mockReturnValue("payload-hash");
  mocks.claimSend.mockResolvedValue({
    kind: "claimed",
    attemptId: "attempt-a",
    payloadHash: "payload-hash",
  });
  mocks.finishAttempt.mockResolvedValue(true);
  mocks.send.mockResolvedValue({ id: "message-a", threadId: "thread-a" });
  mocks.logAction.mockResolvedValue(undefined);
});

describe("POST /api/gmail/send", () => {
  it("returns session denial before parsing or touching a mailbox", async () => {
    mocks.requireOrgSession.mockResolvedValueOnce(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await sendEmail(jsonRequest({}));
    expect(response.status).toBe(401);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.claimSend).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("validates the request then enforces send access before rate limit or Gmail", async () => {
    const malformed = await sendEmail(
      jsonRequest(
        validBody({
          to: ["victim@test.example\r\nBcc: attacker@test.example"],
        })
      )
    );
    expect(malformed.status).toBe(400);
    expect(mocks.requireAccess).not.toHaveBeenCalled();

    mocks.requireAccess.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    const denied = await sendEmail(jsonRequest(validBody()));
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toEqual({ error: "Forbidden" });
    expect(mocks.requireAccess).toHaveBeenCalledWith(
      session,
      "conn-a",
      "send"
    );
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.claimSend).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("rejects a client-declared New message carrying reply-thread metadata", async () => {
    const response = await sendEmail(
      jsonRequest(validBody({ mode: "New", confirmed: false }))
    );
    expect(response.status).toBe(400);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.claimSend).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("consumes the org send budget only after access succeeds", async () => {
    mocks.checkRateLimit.mockResolvedValueOnce({
      ok: false,
      retryAfterSeconds: 17,
    });
    const response = await sendEmail(jsonRequest(validBody()));
    expect(response.status).toBe(429);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith("gmailSend", "org-a");
    expect(mocks.rateLimitedResponse).toHaveBeenCalledWith({
      ok: false,
      retryAfterSeconds: 17,
    });
    expect(mocks.claimSend).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("enforces the saved confirmation policy before claiming or sending", async () => {
    mocks.requireAccess.mockResolvedValue({
      ok: true,
      connection: { id: "conn-a", sendConfirmationMode: "Always" },
    });
    const unconfirmed = await sendEmail(jsonRequest(validBody()));
    expect(unconfirmed.status).toBe(409);
    await expect(unconfirmed.json()).resolves.toEqual({
      error: "Confirm this message before sending.",
      code: "confirmation_required",
    });
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.claimSend).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();

    const confirmed = await sendEmail(
      jsonRequest(validBody({ confirmed: true }))
    );
    expect(confirmed.status).toBe(200);
    expect(mocks.claimSend).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("claims idempotency before Gmail, finalizes Sent, and audits bounded facts", async () => {
    const response = await sendEmail(jsonRequest(validBody()));
    expect(response.status).toBe(200);
    expect(mocks.hashPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn-a",
        requestId: REQUEST_ID,
        mode: "Reply",
        attachments: [],
      })
    );
    expect(mocks.claimSend).toHaveBeenCalledWith({
      orgId: "org-a",
      userId: "user-a",
      connectionId: "conn-a",
      requestId: REQUEST_ID,
      payloadHash: "payload-hash",
      mode: "Reply",
    });
    expect(mocks.claimSend.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.send.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER
    );
    expect(mocks.send).toHaveBeenCalledWith({
      orgId: "org-a",
      connectionId: "conn-a",
      to: ["broker@test.example"],
      cc: ["ops@test.example"],
      subject: "Re: Load 42",
      body: "Driver arrived.",
      bodyHtml: undefined,
      includeSignature: true,
      attachments: [],
      threadId: "thread-a",
      inReplyTo: "<message-a@test.example>",
      references: "<message-a@test.example>",
    });
    expect(mocks.finishAttempt).toHaveBeenCalledWith({
      orgId: "org-a",
      attemptId: "attempt-a",
      status: "Sent",
      gmailMessageId: "message-a",
      gmailThreadId: "thread-a",
    });
    expect(mocks.logAction).toHaveBeenCalledWith(
      session,
      {
        action: "gmail.reply",
        entityType: "GmailThread",
        entityId: "thread-a",
        route: "POST /api/gmail/send",
        ip: "192.0.2.1",
        userAgent: "gmail-route-test",
        changes: {
          after: {
            connectionId: "conn-a",
            recipientCount: 2,
            attachmentCount: 0,
            mode: "Reply",
          },
        },
      },
      { tenantTransaction: true }
    );
    await expect(response.json()).resolves.toEqual({
      status: "sent",
      id: "message-a",
      threadId: "thread-a",
    });
  });

  it("replays Sent and refuses conflicting or ambiguous claims without Gmail", async () => {
    mocks.claimSend.mockResolvedValueOnce({
      kind: "sent",
      gmailMessageId: "message-old",
      gmailThreadId: "thread-old",
      payloadHash: "payload-hash",
    });
    const replay = await sendEmail(jsonRequest(validBody()));
    expect(replay.status).toBe(200);
    await expect(replay.json()).resolves.toEqual({
      status: "sent",
      id: "message-old",
      threadId: "thread-old",
      replayed: true,
    });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.logAction).not.toHaveBeenCalled();

    mocks.claimSend.mockResolvedValueOnce({
      kind: "conflict",
      payloadHash: "payload-hash",
    });
    const conflict = await sendEmail(jsonRequest(validBody()));
    expect(conflict.status).toBe(409);
    expect(mocks.send).not.toHaveBeenCalled();

    mocks.claimSend.mockResolvedValueOnce({
      kind: "unknown",
      payloadHash: "payload-hash",
    });
    const unknown = await sendEmail(jsonRequest(validBody()));
    expect(unknown.status).toBe(202);
    await expect(unknown.json()).resolves.toEqual({ status: "unknown" });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([
    new Error("local MIME construction failed"),
    new GmailConnectionError(
      "Gmail API request failed (400)",
      "google_error",
      { providerHttpStatus: 400, requestStage: "response" }
    ),
    new GmailConnectionError("Gmail token refresh failed", "google_error"),
  ])(
    "marks a definite pre-dispatch/provider rejection Failed for %s",
    async (sendError) => {
      mocks.send.mockRejectedValueOnce(sendError);
      const response = await sendEmail(jsonRequest(validBody()));
      expect(response.status).toBe(502);
      expect(mocks.finishAttempt).toHaveBeenCalledWith({
        orgId: "org-a",
        attemptId: "attempt-a",
        status: "Failed",
      });
      expect(mocks.logAction).not.toHaveBeenCalled();
      expect(mocks.captureError).toHaveBeenCalledWith(sendError, {
        scope: "api.gmail.send.POST",
        extra: {
          orgId: "org-a",
          connectionId: "conn-a",
          requestId: REQUEST_ID,
        },
      });
    }
  );

  it.each([
    new GmailConnectionError(
      "Gmail API request failed before a response",
      "google_error",
      { requestStage: "dispatch", cause: new TypeError("network disconnected") }
    ),
    new GmailConnectionError(
      "Gmail returned an invalid send response",
      "google_error",
      { requestStage: "response_parse" }
    ),
    ...[408, 409, 425, 429, 500, 503].map(
      (status) =>
        new GmailConnectionError(
          `Gmail API request failed (${status})`,
          "google_error",
          { providerHttpStatus: status, requestStage: "response" }
        )
    ),
  ])("marks ambiguous delivery Unknown for %s", async (sendError) => {
    mocks.send.mockRejectedValueOnce(sendError);
    const response = await sendEmail(jsonRequest(validBody()));
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ status: "unknown" });
    expect(mocks.finishAttempt).toHaveBeenCalledWith({
      orgId: "org-a",
      attemptId: "attempt-a",
      status: "Unknown",
    });
    expect(mocks.logAction).not.toHaveBeenCalled();
  });

  it("never dispatches the same requestId again after an ambiguous Gmail 503", async () => {
    let ledgerStatus: "Fresh" | "Unknown" = "Fresh";
    mocks.claimSend.mockImplementation(async () =>
      ledgerStatus === "Fresh"
        ? {
            kind: "claimed",
            attemptId: "attempt-a",
            payloadHash: "payload-hash",
          }
        : { kind: "unknown", payloadHash: "payload-hash" }
    );
    mocks.finishAttempt.mockImplementation(
      async (args: { status: string }) => {
        if (args.status === "Unknown") ledgerStatus = "Unknown";
        return true;
      }
    );
    mocks.send.mockRejectedValue(
      new GmailConnectionError(
        "Gmail API request failed (503)",
        "google_error",
        { providerHttpStatus: 503, requestStage: "response" }
      )
    );

    const first = await sendEmail(jsonRequest(validBody()));
    expect(first.status).toBe(202);
    await expect(first.json()).resolves.toEqual({ status: "unknown" });

    const replay = await sendEmail(jsonRequest(validBody()));
    expect(replay.status).toBe(202);
    await expect(replay.json()).resolves.toEqual({ status: "unknown" });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.finishAttempt).toHaveBeenCalledTimes(1);
    expect(mocks.finishAttempt).toHaveBeenCalledWith({
      orgId: "org-a",
      attemptId: "attempt-a",
      status: "Unknown",
    });
  });

  it("returns Gmail's accepted result when only ledger finalization or audit fails", async () => {
    const ledgerError = new Error("ledger unavailable");
    const auditError = new Error("audit unavailable");
    mocks.finishAttempt.mockRejectedValueOnce(ledgerError);
    mocks.logAction.mockRejectedValueOnce(auditError);

    const response = await sendEmail(jsonRequest(validBody()));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "sent",
      id: "message-a",
      threadId: "thread-a",
    });
    expect(mocks.captureError).toHaveBeenCalledWith(ledgerError, {
      scope: "api.gmail.send.attempt",
      extra: {
        orgId: "org-a",
        attemptId: "attempt-a",
        status: "Sent",
      },
    });
    expect(mocks.captureError).toHaveBeenCalledWith(auditError, {
      scope: "api.gmail.send.audit",
      extra: { orgId: "org-a", connectionId: "conn-a" },
    });
  });
});
