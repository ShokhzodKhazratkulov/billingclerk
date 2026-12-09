import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const gmailConnection = {
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  };
  return {
    fetchWithTimeout: vi.fn(),
    gmailConnection,
    encrypt: vi.fn((value: string, context: string) => `encrypted:${context}:${value}`),
    decrypt: vi.fn((value: string) => {
      if (value === "access-envelope") return "cached-access";
      if (value === "refresh-envelope") return "refresh-secret";
      if (value.startsWith("encrypted:")) return value.split(":").at(-1) ?? "";
      return value;
    }),
  };
});

vi.mock("@/lib/fetch-timeout", () => ({
  fetchWithTimeout: mocks.fetchWithTimeout,
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    _orgId: string,
    run: (tx: { gmailConnection: typeof mocks.gmailConnection }) => unknown
  ) => run({ gmailConnection: mocks.gmailConnection }),
}));
vi.mock("@/lib/gmail/token-crypto", () => ({
  encryptGmailToken: mocks.encrypt,
  decryptGmailToken: mocks.decrypt,
}));

import {
  gmailFetch,
  revokeGoogleToken,
  saveGmailGrant,
} from "@/lib/gmail/client";
import {
  markGmailWatchSetupFailed,
  startGmailWatch,
  stopGmailWatch,
} from "@/lib/gmail/watch";

const ENV_KEYS = [
  "GMAIL_OAUTH_CLIENT_ID",
  "GMAIL_OAUTH_CLIENT_SECRET",
  "GMAIL_TOKEN_ENCRYPTION_KEY",
  "GMAIL_PUBSUB_TOPIC",
  "GMAIL_PUBSUB_SUBSCRIPTION",
  "GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL",
  "APP_URL",
  "BETTER_AUTH_URL",
] as const;
const saved: Record<string, string | undefined> = {};

const activeRow = () => ({
  id: "conn-a",
  orgId: "org-a",
  googleAccountId: "google-sub",
  emailAddress: "mailbox@test.example",
  accessTokenEnc: "access-envelope",
  refreshTokenEnc: "refresh-envelope",
  accessTokenExpiresAt: new Date(Date.now() + 120_000),
  tokenVersion: 1,
  status: "Active",
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.GMAIL_OAUTH_CLIENT_ID = "gmail-client";
  process.env.GMAIL_OAUTH_CLIENT_SECRET = "gmail-secret";
  process.env.GMAIL_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.GMAIL_PUBSUB_TOPIC =
    "projects/test-project/topics/gmail-updates";
  process.env.GMAIL_PUBSUB_SUBSCRIPTION =
    "projects/test-project/subscriptions/gmail-updates-push";
  process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL =
    "gmail-push@test-project.iam.gserviceaccount.com";
  process.env.APP_URL = "https://app.test";
  mocks.gmailConnection.findFirst.mockResolvedValue(activeRow());
  mocks.gmailConnection.create.mockResolvedValue({
    id: "created-connection",
    tokenVersion: 1,
  });
  mocks.gmailConnection.update.mockResolvedValue({
    id: "conn-existing",
    tokenVersion: 2,
  });
  mocks.gmailConnection.updateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("Gmail OAuth and REST transport", () => {
  it("creates and reconnects grants while refusing a first consent with no refresh token", async () => {
    mocks.gmailConnection.findFirst.mockResolvedValueOnce(null);
    await expect(
      saveGmailGrant({
        orgId: "org-a",
        userId: "user-a",
        identity: {
          googleAccountId: "google-sub",
          emailAddress: "mailbox@test.example",
          historyId: "history-1",
        },
        tokens: {
          access_token: "access",
          refresh_token: "refresh",
          expires_in: 3600,
          token_type: "Bearer",
        },
      })
    ).resolves.toEqual({
      connectionId: "created-connection",
      tokenVersion: 1,
    });
    expect(mocks.gmailConnection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          orgId: "org-a",
          googleAccountId: "google-sub",
          refreshTokenEnc: expect.stringContaining("org-a:google-sub:refresh"),
          status: "Connecting",
        }),
      })
    );

    mocks.gmailConnection.findFirst.mockResolvedValueOnce({
      id: "conn-existing",
      refreshTokenEnc: "preserved-refresh",
      historyId: "cursor-in-progress",
    });
    await expect(
      saveGmailGrant({
        orgId: "org-a",
        userId: "user-b",
        identity: {
          googleAccountId: "google-sub",
          emailAddress: "mailbox@test.example",
          historyId: "history-2",
        },
        tokens: {
          access_token: "next-access",
          expires_in: 3600,
          token_type: "Bearer",
        },
      })
    ).resolves.toEqual({
      connectionId: "conn-existing",
      tokenVersion: 2,
    });
    expect(mocks.gmailConnection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          refreshTokenEnc: "preserved-refresh",
          historyId: "cursor-in-progress",
          tokenVersion: { increment: 1 },
          status: "Connecting",
          watchExpiresAt: null,
        }),
      })
    );

    mocks.gmailConnection.findFirst.mockResolvedValueOnce(null);
    await expect(
      saveGmailGrant({
        orgId: "org-a",
        userId: "user-a",
        identity: {
          googleAccountId: "google-sub",
          emailAddress: "mailbox@test.example",
          historyId: "history-3",
        },
        tokens: {
          access_token: "access",
          expires_in: 3600,
          token_type: "Bearer",
        },
      })
    ).rejects.toMatchObject({ code: "reauth_required" });
  });

  it("starts an INBOX push watch and renews expiration without resetting its cursor", async () => {
    const expiration = Date.now() + 6 * 24 * 60 * 60_000;
    mocks.fetchWithTimeout.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          historyId: "9876543210",
          expiration: String(expiration),
        })
      )
    );
    mocks.gmailConnection.updateMany.mockResolvedValueOnce({ count: 1 });

    await expect(startGmailWatch("org-a", "conn-a")).resolves.toEqual({
      historyId: "9876543210",
      expiresAt: new Date(expiration),
    });
    expect(mocks.fetchWithTimeout).toHaveBeenCalledWith(
      "https://gmail.googleapis.com/gmail/v1/users/me/watch",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          topicName: "projects/test-project/topics/gmail-updates",
          labelIds: ["INBOX"],
          labelFilterBehavior: "include",
        }),
      })
    );
    expect(mocks.gmailConnection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ historyId: null }),
        data: { watchExpiresAt: new Date(expiration) },
      })
    );

    vi.clearAllMocks();
    mocks.gmailConnection.findFirst.mockResolvedValue(activeRow());
    mocks.fetchWithTimeout.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          historyId: "9876543211",
          expiration: "not-an-expiration",
        })
      )
    );
    await expect(startGmailWatch("org-a", "conn-a")).rejects.toMatchObject({
      code: "google_error",
    });
    expect(mocks.gmailConnection.updateMany).not.toHaveBeenCalled();
  });

  it("uses only the fresh setup token, preserves its cursor, and atomically activates the watch", async () => {
    const expiration = Date.now() + 6 * 24 * 60 * 60_000;
    mocks.gmailConnection.findFirst.mockResolvedValueOnce({
      ...activeRow(),
      status: "Connecting",
      tokenVersion: 7,
      historyId: "1234567890",
    });
    mocks.fetchWithTimeout.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          historyId: "1234567891",
          expiration: String(expiration),
        })
      )
    );

    await expect(startGmailWatch("org-a", "conn-a", 7)).resolves.toEqual({
      historyId: "1234567891",
      expiresAt: new Date(expiration),
    });
    expect(mocks.gmailConnection.findFirst).toHaveBeenCalledWith({
      where: {
        id: "conn-a",
        orgId: "org-a",
        status: "Connecting",
        tokenVersion: 7,
      },
      select: {
        googleAccountId: true,
        accessTokenEnc: true,
        accessTokenExpiresAt: true,
        historyId: true,
      },
    });
    expect(mocks.fetchWithTimeout).toHaveBeenCalledWith(
      "https://gmail.googleapis.com/gmail/v1/users/me/watch",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer cached-access",
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          topicName: "projects/test-project/topics/gmail-updates",
          labelIds: ["INBOX"],
          labelFilterBehavior: "include",
        }),
        timeoutMs: 20_000,
      }
    );
    expect(mocks.gmailConnection.updateMany).toHaveBeenCalledWith({
      where: {
        id: "conn-a",
        orgId: "org-a",
        status: "Connecting",
        tokenVersion: 7,
      },
      data: {
        status: "Active",
        watchExpiresAt: new Date(expiration),
        lastErrorCode: null,
        lastErrorAt: null,
      },
    });
    expect(
      mocks.gmailConnection.updateMany.mock.calls.at(-1)?.[0]?.data
    ).not.toHaveProperty("historyId");
  });

  it("stops push delivery with an empty Gmail stop request", async () => {
    mocks.fetchWithTimeout.mockResolvedValueOnce(
      new Response(JSON.stringify({}))
    );

    await stopGmailWatch("org-a", "conn-a");

    expect(mocks.fetchWithTimeout).toHaveBeenCalledWith(
      "https://gmail.googleapis.com/gmail/v1/users/me/stop",
      expect.objectContaining({ method: "POST" })
    );
    expect(mocks.fetchWithTimeout.mock.calls[0]?.[1]).not.toHaveProperty("body");
  });

  it("marks a grant inactive when its initial Gmail watch cannot be established", async () => {
    await expect(
      markGmailWatchSetupFailed("org-a", "conn-a", 7)
    ).resolves.toBe(true);

    expect(mocks.gmailConnection.updateMany).toHaveBeenCalledWith({
      where: {
        id: "conn-a",
        orgId: "org-a",
        status: "Connecting",
        tokenVersion: 7,
      },
      data: {
        status: "Error",
        watchExpiresAt: null,
        lastErrorCode: "gmail_watch_setup_failed",
        lastErrorAt: expect.any(Date),
      },
    });

    mocks.gmailConnection.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      markGmailWatchSetupFailed("org-a", "conn-a", 6)
    ).resolves.toBe(false);
  });

  it("uses a cached tenant token, rejects unsafe paths, and handles empty success", async () => {
    mocks.fetchWithTimeout
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    await expect(gmailFetch("org-a", "conn-a", "/labels")).resolves.toEqual({
      ok: true,
    });
    expect(mocks.fetchWithTimeout).toHaveBeenNthCalledWith(
      1,
      "https://gmail.googleapis.com/gmail/v1/users/me/labels",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer cached-access",
        }),
      })
    );
    await expect(
      gmailFetch<void>("org-a", "conn-a", "/messages/m1/modify", {
        method: "POST",
      })
    ).resolves.toBeUndefined();
    await expect(gmailFetch("org-a", "conn-a", "https://evil.test")).rejects.toThrow(
      "must start with /"
    );
  });

  it.each([408, 429, 500, 502, 503, 504])(
    "preserves ambiguous Gmail HTTP %i response metadata",
    async (status) => {
      mocks.fetchWithTimeout.mockResolvedValueOnce(
        new Response("upstream failure", { status })
      );
      await expect(
        gmailFetch("org-a", "conn-a", "/messages/send", {
          method: "POST",
          body: JSON.stringify({ raw: "encoded" }),
        })
      ).rejects.toMatchObject({
        name: "GmailConnectionError",
        code: "google_error",
        providerHttpStatus: status,
        requestStage: "response",
      });
      expect(mocks.fetchWithTimeout).toHaveBeenCalledTimes(1);
    }
  );

  it.each([429, 500, 502, 503, 504])(
    "retries an idempotent Gmail read after HTTP %i with bounded exponential backoff",
    async (status) => {
      vi.useFakeTimers();
      const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
      vi.spyOn(Math, "random").mockReturnValue(0);
      mocks.fetchWithTimeout
        .mockResolvedValueOnce(new Response("retry", { status }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: "thread-1" }), { status: 200 })
        );
      const result = gmailFetch("org-a", "conn-a", "/threads/thread-1");
      await vi.runAllTimersAsync();
      await expect(result).resolves.toEqual({ id: "thread-1" });
      expect(mocks.fetchWithTimeout).toHaveBeenCalledTimes(2);
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 1_000);
    }
  );

  it("stops retrying an idempotent Gmail read after two delayed retries", async () => {
    vi.useFakeTimers();
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    vi.spyOn(Math, "random").mockReturnValue(0);
    mocks.fetchWithTimeout
      .mockResolvedValueOnce(new Response("retry-1", { status: 429 }))
      .mockResolvedValueOnce(new Response("retry-2", { status: 503 }))
      .mockResolvedValueOnce(new Response("still-failing", { status: 504 }));
    const result = gmailFetch("org-a", "conn-a", "/threads");
    const expectation = expect(result).rejects.toMatchObject({
      name: "GmailConnectionError",
      code: "google_error",
      providerHttpStatus: 504,
      requestStage: "response",
    });
    await vi.runAllTimersAsync();
    await expectation;
    expect(mocks.fetchWithTimeout).toHaveBeenCalledTimes(3);
    expect(timeoutSpy).toHaveBeenNthCalledWith(
      1,
      expect.any(Function),
      1_000
    );
    expect(timeoutSpy).toHaveBeenNthCalledWith(
      2,
      expect.any(Function),
      2_000
    );
  });

  it("applies the same bounded retry policy to explicit HEAD reads", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    mocks.fetchWithTimeout
      .mockResolvedValueOnce(new Response("retry", { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const result = gmailFetch<void>("org-a", "conn-a", "/profile", {
      method: "HEAD",
    });
    await vi.runAllTimersAsync();

    await expect(result).resolves.toBeUndefined();
    expect(mocks.fetchWithTimeout).toHaveBeenCalledTimes(2);
  });

  it("retries a transport failure only for an idempotent Gmail read", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    mocks.fetchWithTimeout
      .mockRejectedValueOnce(new TypeError("connection reset"))
      .mockResolvedValueOnce(new Response('{"id":"thread-1"}'));
    const result = gmailFetch("org-a", "conn-a", "/threads/thread-1");
    await vi.runAllTimersAsync();
    await expect(result).resolves.toEqual({ id: "thread-1" });
    expect(mocks.fetchWithTimeout).toHaveBeenCalledTimes(2);
  });
  it("marks a Gmail transport failure as post-dispatch without inventing a status", async () => {
    const transportError = new TypeError("connection reset");
    mocks.fetchWithTimeout.mockRejectedValueOnce(transportError);
    await expect(
      gmailFetch("org-a", "conn-a", "/messages/send", {
        method: "POST",
        body: JSON.stringify({ raw: "encoded" }),
      })
    ).rejects.toMatchObject({
      name: "GmailConnectionError",
      code: "google_error",
      providerHttpStatus: null,
      requestStage: "dispatch",
      cause: transportError,
    });
  });

  it("preserves the success-response parse stage for ambiguous sends", async () => {
    mocks.fetchWithTimeout.mockResolvedValueOnce(
      new Response("not-json", { status: 200 })
    );

    await expect(
      gmailFetch("org-a", "conn-a", "/messages/send", {
        method: "POST",
        body: JSON.stringify({ raw: "encoded" }),
      })
    ).rejects.toMatchObject({
      name: "GmailConnectionError",
      code: "google_error",
      providerHttpStatus: 200,
      requestStage: "response_parse",
    });
  });

  it("blocks the general Gmail transport while a grant is Connecting", async () => {
    mocks.gmailConnection.findFirst.mockResolvedValueOnce({
      ...activeRow(),
      status: "Connecting",
    });

    await expect(
      gmailFetch("org-a", "conn-a", "/labels")
    ).rejects.toMatchObject({ code: "reauth_required" });
    expect(mocks.fetchWithTimeout).not.toHaveBeenCalled();
  });

  it("sends revocation credentials in the form body, never the URL", async () => {
    mocks.fetchWithTimeout.mockResolvedValueOnce(new Response(null, { status: 200 }));

    await revokeGoogleToken("refresh token&with=specials");

    expect(mocks.fetchWithTimeout).toHaveBeenCalledWith(
      "https://oauth2.googleapis.com/revoke",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "token=refresh+token%26with%3Dspecials",
        timeoutMs: 20_000,
      }
    );
  });

  it("refreshes expired tokens with CAS and retries Gmail once after a 401", async () => {
    const expired = {
      ...activeRow(),
      accessTokenExpiresAt: new Date(Date.now() - 60_000),
    };
    mocks.gmailConnection.findFirst.mockResolvedValue(expired);
    mocks.fetchWithTimeout
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "fresh-access",
            expires_in: 3600,
            token_type: "Bearer",
          })
        )
      )
      .mockResolvedValueOnce(new Response("expired", { status: 401 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: "forced-access",
            expires_in: 3600,
            token_type: "Bearer",
          })
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "profile" })));

    await expect(gmailFetch("org-a", "conn-a", "/profile")).resolves.toEqual({
      id: "profile",
    });
    expect(mocks.gmailConnection.updateMany).toHaveBeenCalledTimes(2);
    expect(mocks.gmailConnection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tokenVersion: 1 }),
        data: expect.objectContaining({ tokenVersion: { increment: 1 } }),
      })
    );
    for (const call of mocks.gmailConnection.updateMany.mock.calls) {
      expect(call[0].data).not.toHaveProperty("lastErrorCode");
      expect(call[0].data).not.toHaveProperty("lastErrorAt");
    }
    const gmailCalls = mocks.fetchWithTimeout.mock.calls.filter(([url]) =>
      String(url).includes("gmail.googleapis.com")
    );
    expect(gmailCalls).toHaveLength(2);
    expect(gmailCalls[1]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer forced-access",
        }),
      })
    );
  });
});
