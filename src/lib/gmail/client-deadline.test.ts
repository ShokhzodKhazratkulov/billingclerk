import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchWithTimeout: vi.fn(),
  gmailConnection: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
}));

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
  encryptGmailToken: (value: string) => value,
  decryptGmailToken: (value: string) =>
    value === "access-envelope" ? "cached-access" : "refresh-secret",
}));

import { gmailFetch } from "@/lib/gmail/client";
import { withGmailRequestDeadline } from "@/lib/gmail/request-deadline";

function activeRow() {
  return {
    id: "conn-a",
    orgId: "org-a",
    googleAccountId: "google-sub",
    emailAddress: "mailbox@test.example",
    accessTokenEnc: "access-envelope",
    refreshTokenEnc: "refresh-envelope",
    accessTokenExpiresAt: new Date(Date.now() + 120_000),
    tokenVersion: 1,
    status: "Active",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "gmail-client");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "gmail-secret");
  vi.stubEnv(
    "GMAIL_TOKEN_ENCRYPTION_KEY",
    Buffer.alloc(32, 9).toString("base64")
  );
  vi.stubEnv("GMAIL_PUBSUB_TOPIC", "projects/test/topics/gmail");
  vi.stubEnv(
    "GMAIL_PUBSUB_SUBSCRIPTION",
    "projects/test/subscriptions/gmail"
  );
  vi.stubEnv(
    "GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL",
    "gmail-push@test.example"
  );
  vi.stubEnv("APP_URL", "https://tms.test.example");
  mocks.gmailConnection.findFirst.mockResolvedValue(activeRow());
  mocks.gmailConnection.updateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Gmail request-wide transport deadline", () => {
  it("clamps retries to the route deadline", async () => {
    let nowMs = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    vi.spyOn(Math, "random").mockReturnValue(0);
    mocks.gmailConnection.findFirst.mockResolvedValue(activeRow());
    mocks.fetchWithTimeout.mockImplementationOnce(async () => {
      nowMs = 15_000;
      return new Response("retry", { status: 503 });
    });

    await expect(
      withGmailRequestDeadline(15_000, () =>
        gmailFetch("org-a", "conn-a", "/threads/thread-1")
      )
    ).rejects.toMatchObject({
      name: "GmailConnectionError",
      code: "google_error",
      requestStage: "dispatch",
    });
    expect(mocks.fetchWithTimeout).toHaveBeenCalledTimes(1);
    expect(mocks.fetchWithTimeout).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ timeoutMs: 5_000 })
    );
  });

  it("keeps the deadline active while a success body stalls", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    mocks.fetchWithTimeout.mockResolvedValueOnce(
      new Response(new ReadableStream<Uint8Array>({ start() {} }), {
        status: 200,
      })
    );

    const pending = gmailFetch("org-a", "conn-a", "/threads/thread-1");
    await vi.waitFor(() =>
      expect(mocks.fetchWithTimeout).toHaveBeenCalledTimes(1)
    );
    controller.abort(new Error("request deadline"));

    await expect(pending).rejects.toMatchObject({
      name: "GmailConnectionError",
      code: "google_error",
      providerHttpStatus: 200,
      requestStage: "response_parse",
    });
  });
});
