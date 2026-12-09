import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gmailFetch: vi.fn(),
  connectionFindFirst: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/gmail/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gmail/client")>()),
  gmailFetch: mocks.gmailFetch,
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    _orgId: string,
    run: (tx: {
      gmailConnection: { findFirst: typeof mocks.connectionFindFirst };
    }) => unknown
  ) =>
    run({
      gmailConnection: { findFirst: mocks.connectionFindFirst },
    }),
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import {
  GMAIL_THREAD_DETAIL_CONCURRENCY,
  getGmailMessageForClassification,
  getGmailThread,
  listGmailLabels,
  listGmailThreads,
} from "@/lib/gmail/messages";
import { sendGmailMessage } from "@/lib/gmail/send-message";

const encoded = (value: string) => Buffer.from(value, "utf8").toString("base64url");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connectionFindFirst.mockResolvedValue({
    emailAddress: "dispatch@carrier.test",
    signatureHtml: null,
    signatureText: null,
    signatureEnabled: false,
  });
});

describe("Gmail message projection", () => {
  it("filters malformed labels, normalizes counters, and sorts system labels first", async () => {
    mocks.gmailFetch.mockResolvedValue({
      labels: [
        { id: "user-z", name: "Zulu", type: "user", messagesTotal: -4 },
        { id: "INBOX", name: "Inbox", type: "system", messagesUnread: 3 },
        { id: "", name: "bad" },
        { id: "odd", name: "Odd", type: "future", messagesUnread: -1 },
      ],
    });

    await expect(listGmailLabels("org-a", "conn-a")).resolves.toEqual([
      {
        id: "INBOX",
        name: "Inbox",
        type: "system",
        messagesTotal: 0,
        messagesUnread: 3,
      },
      {
        id: "odd",
        name: "Odd",
        type: "system",
        messagesTotal: 0,
        messagesUnread: 0,
      },
      {
        id: "user-z",
        name: "Zulu",
        type: "user",
        messagesTotal: 0,
        messagesUnread: 0,
      },
    ]);
  });

  it("lists searched trash threads with metadata, unread state, and controlled category", async () => {
    mocks.gmailFetch.mockImplementation(
      async (_orgId: string, _connectionId: string, path: string) => {
        if (path.startsWith("/threads?")) {
          expect(path).toContain("labelIds=TRASH");
          expect(path).toContain("includeSpamTrash=true");
          expect(path).toContain("q=invoice");
          expect(path).toContain("pageToken=next-1");
          return {
            threads: [{ id: "thread-1" }],
            nextPageToken: "next-2",
            resultSizeEstimate: -1,
          };
        }
        if (path === "/labels") {
          return {
            labels: [
              {
                id: "managed-billing",
                name: "BillingClerk/Billing",
                type: "user",
              },
            ],
          };
        }
        if (path.startsWith("/threads/thread-1?")) {
          return {
            id: "thread-1",
            messages: [
              {
                id: "m1",
                threadId: "thread-1",
                labelIds: ["UNREAD"],
                payload: {
                  headers: [{ name: "Subject", value: "Invoice 42" }],
                },
              },
              {
                id: "m2",
                threadId: "thread-1",
                labelIds: ["managed-billing"],
                snippet: "ACH was sent",
                internalDate: "1784376000000",
                payload: {
                  headers: [{ name: "From", value: "Broker <ap@broker.test>" }],
                },
              },
            ],
          };
        }
        throw new Error(`Unexpected path ${path}`);
      }
    );

    const page = await listGmailThreads({
      orgId: "org-a",
      connectionId: "conn-a",
      labelId: "TRASH",
      query: "invoice",
      pageToken: "next-1",
    });

    expect(page).toMatchObject({
      nextPageToken: "next-2",
      resultSizeEstimate: 0,
      threads: [
        {
          id: "thread-1",
          subject: "Invoice 42",
          from: "Broker <ap@broker.test>",
          snippet: "ACH was sent",
          messageCount: 2,
          unread: true,
          category: "billing",
        },
      ],
    });
  });

  it("bounds required thread-detail fan-out below Gmail's concurrent limit", async () => {
    let active = 0;
    let maximumActive = 0;
    mocks.gmailFetch.mockImplementation(
      async (_orgId: string, _connectionId: string, path: string) => {
        if (path.startsWith("/threads?")) {
          return {
            threads: Array.from({ length: 12 }, (_, index) => ({
              id: `thread-${index}`,
            })),
          };
        }
        if (path === "/labels") return { labels: [] };
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active -= 1;
        const id = /\/threads\/([^?]+)/.exec(path)?.[1] ?? "unknown";
        return { id, messages: [] };
      }
    );

    await listGmailThreads({
      orgId: "org-a",
      connectionId: "conn-a",
      labelId: "INBOX",
    });

    expect(maximumActive).toBe(GMAIL_THREAD_DETAIL_CONCURRENCY);
    expect(maximumActive).toBeLessThanOrEqual(5);
  });

  it("keeps healthy threads visible when one exhausted detail read fails", async () => {
    mocks.gmailFetch.mockImplementation(
      async (_orgId: string, _connectionId: string, path: string) => {
        if (path.startsWith("/threads?")) {
          return {
            threads: [
              { id: "thread-1" },
              { id: "thread-2" },
              { id: "thread-3" },
            ],
            resultSizeEstimate: 3,
          };
        }
        if (path === "/labels") return { labels: [] };
        if (path.startsWith("/threads/thread-2?")) {
          throw new Error("Gmail quota remained unavailable");
        }
        const id = /\/threads\/([^?]+)/.exec(path)?.[1] ?? "unknown";
        return { id, messages: [] };
      }
    );

    await expect(
      listGmailThreads({
        orgId: "org-a",
        connectionId: "conn-a",
        labelId: "INBOX",
      })
    ).resolves.toMatchObject({
      threads: [{ id: "thread-1" }, { id: "thread-3" }],
      resultSizeEstimate: 3,
      failedThreadCount: 1,
    });
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        scope: "gmail.messages.list.partial",
        extra: expect.objectContaining({
          failedThreadCount: 1,
          totalThreadCount: 3,
        }),
      })
    );
  });

  it("prefers plain MIME text, bounds recursive parts, and returns attachment metadata", async () => {
    let deep: Record<string, unknown> = {
      mimeType: "text/plain",
      body: { data: encoded("too deep") },
    };
    for (let index = 0; index < 32; index += 1) deep = { parts: [deep] };
    mocks.gmailFetch.mockResolvedValue({
      id: "thread-1",
      messages: [
        {
          id: "m1",
          threadId: "thread-1",
          payload: {
            headers: [
              { name: "Subject", value: "Rate confirmation" },
              { name: "Date", value: "Sat, 18 Jul 2026 10:00:00 GMT" },
            ],
            parts: [
              {
                mimeType: "text/plain",
                body: { data: encoded("Plain body") },
              },
              {
                mimeType: "text/html",
                body: { data: encoded("<b>HTML body</b>") },
              },
              {
                mimeType: "application/pdf",
                filename: "rate.pdf",
                body: { attachmentId: "att-1", size: -20 },
              },
              deep,
            ],
          },
        },
      ],
    });

    const detail = await getGmailThread("org-a", "conn-a", "thread-1");
    expect(detail.messages[0]).toMatchObject({
      bodyText: "Plain body",
      date: "2026-07-18T10:00:00.000Z",
      readBy: [],
      attachments: [
        {
          id: "att-1",
          filename: "rate.pdf",
          mimeType: "application/pdf",
          sizeBytes: 0,
        },
      ],
    });
    expect(detail.messages[0]?.bodyText).not.toContain("too deep");
  });

  it("converts HTML-only mail to inert plain text for classification", async () => {
    mocks.gmailFetch.mockResolvedValue({
      id: "m-html",
      threadId: "thread-html",
      payload: {
        headers: [
          { name: "From", value: "broker@test.example" },
          { name: "Subject", value: "Update" },
        ],
        mimeType: "text/html",
        body: {
          data: encoded(
            "<style>body{display:none}</style><script>alert(1)</script><p>Hello &amp; goodbye</p>"
          ),
        },
      },
    });

    await expect(
      getGmailMessageForClassification("org-a", "conn-a", "m-html")
    ).resolves.toEqual({
      id: "m-html",
      threadId: "thread-html",
      subject: "Update",
      from: "broker@test.example",
      bodyText: "Hello & goodbye",
      labelIds: [],
    });
  });

  it("returns only server-sanitized operational HTML with a text fallback", async () => {
    mocks.gmailFetch.mockResolvedValue({
      id: "thread-html",
      messages: [
        {
          id: "m-html",
          threadId: "thread-html",
          payload: {
            headers: [{ name: "Subject", value: "Dispatch update" }],
            mimeType: "multipart/alternative",
            parts: [
              {
                mimeType: "text/plain",
                body: { data: encoded("Driver arrived at pickup.") },
              },
              {
                mimeType: "text/html",
                body: {
                  data: encoded(`
                    <style>.hidden{display:none}</style>
                    <script>alert(1)</script>
                    <p style="color:red" onclick="steal()">Driver <strong>arrived</strong>.</p>
                    <table><tr><th>Stop</th><th>Time</th></tr><tr><td>Pickup</td><td>10:30</td></tr></table>
                    <a href="javascript:alert(1)">bad</a>
                    <a href="https://broker.test/load">View load</a>
                    <img src="https://tracker.test/open.gif">
                    <form><input value="secret"><button>Send</button></form>
                  `),
                },
              },
              {
                mimeType: "text/html",
                filename: "attached-page.html",
                body: {
                  data: encoded(
                    '<p>Attached content must not appear in the message body.</p>'
                  ),
                },
              },
            ],
          },
        },
      ],
    });

    const detail = await getGmailThread("org-a", "conn-a", "thread-html");

    expect(detail.messages[0]).toMatchObject({
      bodyText: "Driver arrived at pickup.",
    });
    const html = detail.messages[0]?.bodyHtml ?? "";
    expect(html).toContain("<p>Driver <strong>arrived</strong>.</p>");
    expect(html).toContain("<table>");
    expect(html).toContain(
      'href="https://broker.test/load" target="_blank" rel="noopener noreferrer nofollow"'
    );
    expect(html).toContain("<a>bad</a>");
    expect(html).not.toMatch(
      /script|style=|onclick|javascript:|img|tracker|form|input|button/i
    );
    expect(html).not.toContain("Attached content");
  });

  it("bounds decoded provider content before returning it to the UI or AI", async () => {
    const oversized = "x".repeat(120_000);
    mocks.gmailFetch
      .mockResolvedValueOnce({
        id: "thread-large",
        messages: [
          {
            id: "m-large",
            threadId: "thread-large",
            payload: {
              mimeType: "text/plain",
              body: { data: encoded(oversized) },
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        id: "m-large",
        threadId: "thread-large",
        payload: {
          mimeType: "text/plain",
          body: { data: encoded(oversized) },
        },
      });

    const detail = await getGmailThread("org-a", "conn-a", "thread-large");
    expect(detail.messages[0]?.bodyText).toHaveLength(100_000);

    const classification = await getGmailMessageForClassification(
      "org-a",
      "conn-a",
      "m-large"
    );
    expect(classification.bodyText).toHaveLength(12_000);
  });

  it("bounds aggregate thread messages and UTF-8 body bytes while keeping the newest mail", async () => {
    const body = encoded("ü".repeat(20_000));
    mocks.gmailFetch.mockResolvedValue({
      id: "thread-long",
      messages: Array.from({ length: 60 }, (_, index) => ({
        id: `message-${index}`,
        threadId: "thread-long",
        payload: {
          mimeType: "text/plain",
          body: { data: body },
          headers: [
            { name: "From", value: `sender-${index}@example.com` },
            { name: "Reply-To", value: `reply-${index}@example.com` },
          ],
        },
      })),
    });

    const detail = await getGmailThread("org-a", "conn-a", "thread-long");
    const bodyBytes = detail.messages.reduce(
      (total, item) => total + Buffer.byteLength(item.bodyText, "utf8"),
      0
    );

    expect(detail.messages).toHaveLength(50);
    expect(detail.messages[0]?.id).toBe("message-10");
    expect(detail.messages.at(-1)?.id).toBe("message-59");
    expect(detail.messages.at(-1)?.replyTo).toBe("reply-59@example.com");
    expect(bodyBytes).toBeLessThanOrEqual(500_000);
    expect(detail).toMatchObject({
      truncated: true,
      omittedMessageCount: 10,
    });
  });

  it("builds a threaded RFC 2045 message without returning mailbox secrets", async () => {
    mocks.gmailFetch.mockResolvedValue({ id: "sent-1", threadId: "thread-1" });

    await expect(
      sendGmailMessage({
        orgId: "org-a",
        connectionId: "conn-a",
        to: ["broker@test.example"],
        cc: ["ops@test.example"],
        subject: "Pickup ✓",
        body: "Driver arrived.",
        threadId: "thread-1",
        inReplyTo: "<message-1@test.example>",
        references: "<message-0@test.example> <message-1@test.example>",
      })
    ).resolves.toEqual({ id: "sent-1", threadId: "thread-1" });

    const [, , path, init] = mocks.gmailFetch.mock.calls[0] as [
      string,
      string,
      string,
      { body: string }
    ];
    expect(path).toBe("/messages/send");
    const payload = JSON.parse(init.body) as { raw: string; threadId: string };
    const mime = Buffer.from(payload.raw, "base64url").toString("utf8");
    expect(payload.threadId).toBe("thread-1");
    expect(mime).toContain("From: dispatch@carrier.test");
    expect(mime).toContain("Cc: ops@test.example");
    expect(mime).toContain("Subject: =?UTF-8?B?");
    expect(mime).toContain("In-Reply-To: <message-1@test.example>");
    const plain = mime.match(
      /Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--bc_alternative_/
    );
    expect(
      Buffer.from((plain?.[1] ?? "").replace(/\r\n/g, ""), "base64").toString(
        "utf8"
      )
    ).toBe("Driver arrived.");
  });

  it("refuses to send through a missing or inactive org connection", async () => {
    mocks.connectionFindFirst.mockResolvedValue(null);
    await expect(
      sendGmailMessage({
        orgId: "org-a",
        connectionId: "other-org-connection",
        to: ["broker@test.example"],
        subject: "Hello",
        body: "Body",
      })
    ).rejects.toThrow("Active Gmail connection not found");
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
  });

  it("treats a malformed successful send response as delivery-ambiguous", async () => {
    mocks.gmailFetch.mockResolvedValue({ id: "", threadId: "thread-1" });

    await expect(
      sendGmailMessage({
        orgId: "org-a",
        connectionId: "conn-a",
        to: ["broker@test.example"],
        subject: "Hello",
        body: "Body",
      })
    ).rejects.toMatchObject({
      name: "GmailConnectionError",
      code: "google_error",
      providerHttpStatus: null,
      requestStage: "response_parse",
    });
  });
});
