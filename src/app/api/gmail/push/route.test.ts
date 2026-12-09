import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyAuthorization: vi.fn(),
  processNotification: vi.fn(),
  captureError: vi.fn(),
  observeWarning: vi.fn(),
}));

vi.mock("@/lib/gmail/pubsub-auth", () => ({
  verifyGmailPubSubAuthorization: mocks.verifyAuthorization,
}));
vi.mock("@/lib/gmail/push", () => ({
  processGmailPushNotification: mocks.processNotification,
}));
vi.mock("@/lib/observe", () => ({
  captureError: mocks.captureError,
  observeWarning: mocks.observeWarning,
}));

vi.mock("@/lib/gmail/watch-renewal-errors", () => ({
  classifyGmailCatchUpError: (error: unknown) => {
    const code = error instanceof Error ? error.name : "unknown_error";
    return { deferred: code === "DeferredGmailPush", code };
  },
}));

import { POST } from "./route";

const savedSubscription = process.env.GMAIL_PUBSUB_SUBSCRIPTION;
const SUBSCRIPTION = "projects/carrier-tms/subscriptions/gmail-push";

function encodedNotification(
  value: unknown = {
    emailAddress: "Carrier@Example.com",
    historyId: "9876543210",
  }
): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function envelope(overrides: Record<string, unknown> = {}) {
  return {
    message: {
      data: encodedNotification(),
      messageId: "2070443601311540",
      message_id: "2070443601311540",
      publishTime: "2026-07-18T22:45:00.123Z",
      publish_time: "2026-07-18T22:45:00.123Z",
    },
    subscription: SUBSCRIPTION,
    ...overrides,
  };
}

function request(body: string, authorization = "Bearer signed.jwt.token") {
  return new Request("https://app.test/api/gmail/push", {
    method: "POST",
    headers: {
      authorization,
      "content-type": "application/json",
    },
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GMAIL_PUBSUB_SUBSCRIPTION = SUBSCRIPTION;
  mocks.verifyAuthorization.mockResolvedValue({
    email: "gmail-push@project.iam.gserviceaccount.com",
    subject: "service-account-subject",
  });
  mocks.processNotification.mockResolvedValue({ status: "processed" });
});

afterEach(() => {
  if (savedSubscription === undefined) {
    delete process.env.GMAIL_PUBSUB_SUBSCRIPTION;
  } else {
    process.env.GMAIL_PUBSUB_SUBSCRIPTION = savedSubscription;
  }
});

describe("POST /api/gmail/push", () => {
  it("acknowledges only after an authenticated notification is processed", async () => {
    const response = await POST(request(JSON.stringify(envelope())));

    expect(response.status).toBe(204);
    expect(mocks.verifyAuthorization).toHaveBeenCalledWith(
      "Bearer signed.jwt.token"
    );
    expect(mocks.processNotification).toHaveBeenCalledWith(
      "carrier@example.com",
      "9876543210",
      { deadlineAtMs: expect.any(Number) }
    );
  });

  it("also acknowledges an unknown or stale mailbox when the processor resolves", async () => {
    mocks.processNotification.mockResolvedValueOnce({ status: "ignored" });
    const response = await POST(request(JSON.stringify(envelope())));
    expect(response.status).toBe(204);
  });

  it("also accepts the canonical camelCase-only PubsubMessage shape", async () => {
    const response = await POST(
      request(
        JSON.stringify(
          envelope({
            message: {
              data: encodedNotification(),
              messageId: "2070443601311540",
              publishTime: "2026-07-18T22:45:00.123Z",
            },
          })
        )
      )
    );

    expect(response.status).toBe(204);
  });

  it("accepts Gmail's documented notification sample with a string historyId", async () => {
    const response = await POST(
      request(
        JSON.stringify(
          envelope({
            message: {
              ...envelope().message,
              // Official Gmail push guide sample. Decodes to:
              // {"emailAddress":"user@example.com","historyId":"1234567890"}
              data: "eyJlbWFpbEFkZHJlc3MiOiAidXNlckBleGFtcGxlLmNvbSIsICJoaXN0b3J5SWQiOiAiMTIzNDU2Nzg5MCJ9",
            },
          })
        )
      )
    );

    expect(response.status).toBe(204);
    expect(mocks.processNotification).toHaveBeenCalledWith(
      "user@example.com",
      "1234567890",
      { deadlineAtMs: expect.any(Number) }
    );
  });

  it("losslessly accepts the unquoted uint64 shape observed in production", async () => {
    const raw =
      '{"emailAddress":"Carrier@Example.com","historyId":98765432101234567890}';
    const response = await POST(
      request(
        JSON.stringify(
          envelope({
            message: {
              ...envelope().message,
              data: Buffer.from(raw, "utf8").toString("base64url"),
            },
          })
        )
      )
    );

    expect(response.status).toBe(204);
    expect(mocks.processNotification).toHaveBeenCalledWith(
      "carrier@example.com",
      "98765432101234567890",
      { deadlineAtMs: expect.any(Number) }
    );
  });

  it("rejects ambiguous duplicate numeric history fields", async () => {
    const raw =
      '{"emailAddress":"carrier@example.com","historyId":123,"historyId":456}';
    const response = await POST(
      request(
        JSON.stringify(
          envelope({
            message: {
              ...envelope().message,
              data: Buffer.from(raw, "utf8").toString("base64url"),
            },
          })
        )
      )
    );

    expect(response.status).toBe(204);
    expect(mocks.processNotification).not.toHaveBeenCalled();
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        scope: "api.gmail.push.envelope",
        extra: expect.objectContaining({
          reason: "invalid_notification_schema",
          historyIdType: "number",
        }),
      })
    );
  });

  it.each([
    [
      "zero",
      '{"emailAddress":"carrier@example.com","historyId":"0"}',
      "string",
    ],
    [
      "a leading-zero string",
      '{"emailAddress":"carrier@example.com","historyId":"00123"}',
      "string",
    ],
    [
      "mixed duplicate fields",
      '{"emailAddress":"carrier@example.com","historyId":"123","historyId":456}',
      "number",
    ],
  ])("acknowledges a permanent %s history ID without processing it", async (
    _label,
    raw,
    historyIdType
  ) => {
    const response = await POST(
      request(
        JSON.stringify(
          envelope({
            message: {
              ...envelope().message,
              data: Buffer.from(raw, "utf8").toString("base64url"),
            },
          })
        )
      )
    );

    expect(response.status).toBe(204);
    expect(mocks.processNotification).not.toHaveBeenCalled();
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        scope: "api.gmail.push.envelope",
        extra: expect.objectContaining({
          reason: "invalid_notification_schema",
          historyIdType,
        }),
      })
    );
  });

  it("ignores forward-compatible provider metadata at every envelope layer", async () => {
    const response = await POST(
      request(
        JSON.stringify(
          envelope({
            futureEnvelopeMetadata: { version: 2 },
            message: {
              ...envelope().message,
              futureMessageMetadata: "provider-owned",
              data: encodedNotification({
                emailAddress: "carrier@example.com",
                historyId: "9876543210",
                futureNotificationMetadata: true,
              }),
            },
          })
        )
      )
    );

    expect(response.status).toBe(204);
    expect(mocks.processNotification).toHaveBeenCalledWith(
      "carrier@example.com",
      "9876543210",
      { deadlineAtMs: expect.any(Number) }
    );
    expect(mocks.captureError).not.toHaveBeenCalled();
  });

  it("returns 401 before parsing or processing when Google authentication fails", async () => {
    mocks.verifyAuthorization.mockRejectedValueOnce(new Error("bad signature"));
    const response = await POST(request("{not-json"));
    expect(response.status).toBe(401);
    expect(mocks.processNotification).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid JSON", "{not-json", "invalid_json"],
    [
      "invalid dynamic attribute",
      JSON.stringify(
        envelope({
          message: {
            ...envelope().message,
            attributes: {
              "private.attribute@example.com": "x".repeat(1_025),
            },
          },
        })
      ),
      "invalid_envelope_schema",
    ],
    [
      "mismatched message ID aliases",
      JSON.stringify(
        envelope({
          message: {
            ...envelope().message,
            message_id: "different-message-id",
          },
        })
      ),
      "invalid_envelope_schema",
    ],
    [
      "mismatched publish-time aliases",
      JSON.stringify(
        envelope({
          message: {
            ...envelope().message,
            publish_time: "2026-07-18T22:45:01.123Z",
          },
        })
      ),
      "invalid_envelope_schema",
    ],
    [
      "non-numeric history",
      JSON.stringify(
        envelope({
          message: {
            data: encodedNotification({
              emailAddress: "carrier@example.com",
              historyId: "not-a-history-id",
            }),
            messageId: "message-1",
            publishTime: "2026-07-18T22:45:00Z",
          },
        })
      ),
      "invalid_notification_schema",
    ],
  ])(
    "acknowledges and records a permanently malformed authenticated %s",
    async (_label, body, reason) => {
      const response = await POST(request(body));

      expect(response.status).toBe(204);
      expect(mocks.processNotification).not.toHaveBeenCalled();
      expect(mocks.captureError).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "GmailPubSubEnvelopeError",
          code: reason,
          retryable: false,
        }),
        expect.objectContaining({
          scope: "api.gmail.push.envelope",
          extra: expect.objectContaining({
            reason,
            retryable: false,
          }),
        })
      );
      expect(JSON.stringify(mocks.captureError.mock.calls)).not.toContain(
        "carrier@example.com"
      );
      expect(JSON.stringify(mocks.captureError.mock.calls)).not.toContain(
        "9876543210"
      );
      expect(JSON.stringify(mocks.captureError.mock.calls)).not.toContain(
        "Bearer signed.jwt.token"
      );
      expect(JSON.stringify(mocks.captureError.mock.calls)).not.toContain(
        "private.attribute@example.com"
      );
    }
  );

  it("returns 503 for a mismatched subscription without logging either value", async () => {
    const wrongSubscription = "projects/other/subscriptions/wrong";
    const response = await POST(
      request(
        JSON.stringify(envelope({ subscription: wrongSubscription }))
      )
    );

    expect(response.status).toBe(503);
    expect(mocks.processNotification).not.toHaveBeenCalled();
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "subscription_mismatch",
        retryable: true,
      }),
      {
        scope: "api.gmail.push.envelope",
        extra: {
          reason: "subscription_mismatch",
          retryable: true,
        },
      }
    );
    const logged = JSON.stringify(mocks.captureError.mock.calls);
    expect(logged).not.toContain(SUBSCRIPTION);
    expect(logged).not.toContain(wrongSubscription);
  });

  it("returns 503 when the expected subscription is not configured", async () => {
    delete process.env.GMAIL_PUBSUB_SUBSCRIPTION;

    const response = await POST(request(JSON.stringify(envelope())));

    expect(response.status).toBe(503);
    expect(mocks.processNotification).not.toHaveBeenCalled();
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "missing_subscription_config",
        retryable: true,
      }),
      {
        scope: "api.gmail.push.envelope",
        extra: {
          reason: "missing_subscription_config",
          retryable: true,
        },
      }
    );
  });

  it("returns 500 so Pub/Sub retries a processing failure", async () => {
    const error = new Error("temporary database outage");
    mocks.processNotification.mockRejectedValueOnce(error);

    const response = await POST(request(JSON.stringify(envelope())));

    expect(response.status).toBe(500);
    expect(mocks.captureError).toHaveBeenCalledWith(error, {
      scope: "api.gmail.push.POST",
      extra: {
        reason: "Error",
        pubSubMessageId: "2070443601311540",
      },
    });
  });

  it("keeps bounded retry control flow out of Sentry errors", async () => {
    const error = Object.assign(new Error("another delivery is working"), {
      name: "DeferredGmailPush",
    });
    mocks.processNotification.mockRejectedValueOnce(error);

    const response = await POST(request(JSON.stringify(envelope())));

    expect(response.status).toBe(500);
    expect(mocks.captureError).not.toHaveBeenCalled();
    expect(mocks.observeWarning).toHaveBeenCalledWith(
      "Gmail push deferred for safe retry",
      {
        scope: "api.gmail.push.POST",
        extra: {
          reason: "DeferredGmailPush",
          pubSubMessageId: "2070443601311540",
        },
      }
    );
  });
});
