import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gmailFetch: vi.fn(),
}));

vi.mock("@/lib/gmail/client", () => ({ gmailFetch: mocks.gmailFetch }));

import {
  GMAIL_ATTACHMENT_TIMEOUT_MS,
  getGmailAttachment,
  GmailAttachmentDownloadError,
  MAX_GMAIL_ATTACHMENT_BYTES,
} from "@/lib/gmail/attachments";

const args = {
  orgId: "org-a",
  connectionId: "connection-a",
  messageId: "message-a",
  attachmentId: "attachment-a",
};

function messagePart(overrides: Record<string, unknown> = {}) {
  return {
    payload: {
      parts: [
        {
          mimeType: "application/pdf",
          filename: "../../rate-confirmation.pdf",
          body: { attachmentId: "attachment-a", size: 4 },
          ...overrides,
        },
      ],
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("bounded Gmail attachment retrieval", () => {
  it("fetches through the org connection and returns sanitized safe metadata", async () => {
    const bytes = Buffer.from("rate", "utf8");
    mocks.gmailFetch
      .mockResolvedValueOnce(messagePart())
      .mockResolvedValueOnce({
        data: bytes.toString("base64url"),
        size: bytes.length,
      });

    const result = await getGmailAttachment(args);

    expect(result).toEqual({
      bytes: new Uint8Array(bytes),
      filename: "rate-confirmation.pdf",
      contentType: "application/pdf",
    });
    expect(mocks.gmailFetch.mock.calls).toEqual([
      [
        "org-a",
        "connection-a",
        "/messages/message-a?format=full",
        { signal: expect.any(AbortSignal) },
      ],
      [
        "org-a",
        "connection-a",
        "/messages/message-a/attachments/attachment-a",
        { signal: expect.any(AbortSignal) },
      ],
    ]);
  });

  it("uses an inert content type and filesystem-safe filename for unsafe metadata", async () => {
    const bytes = Buffer.from("x");
    mocks.gmailFetch
      .mockResolvedValueOnce(
        messagePart({
          mimeType: "text/html",
          filename: "C:\\temp\\CON.html",
          body: { attachmentId: "attachment-a", size: 1 },
        })
      )
      .mockResolvedValueOnce({
        data: bytes.toString("base64url"),
        size: 1,
      });

    await expect(getGmailAttachment(args)).resolves.toMatchObject({
      filename: "_CON.html",
      contentType: "application/octet-stream",
    });
  });

  it("rejects missing and oversized attachments before fetching their bytes", async () => {
    mocks.gmailFetch.mockResolvedValueOnce({ payload: { parts: [] } });
    await expect(getGmailAttachment(args)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);

    mocks.gmailFetch.mockReset();
    mocks.gmailFetch.mockResolvedValueOnce(
      messagePart({
        body: {
          attachmentId: "attachment-a",
          size: MAX_GMAIL_ATTACHMENT_BYTES + 1,
        },
      })
    );
    await expect(getGmailAttachment(args)).rejects.toMatchObject({
      code: "too_large",
    });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed, mismatched, or over-limit provider payloads", async () => {
    mocks.gmailFetch
      .mockResolvedValueOnce(messagePart())
      .mockResolvedValueOnce({ data: "not base64!", size: 4 });
    await expect(getGmailAttachment(args)).rejects.toBeInstanceOf(
      GmailAttachmentDownloadError
    );

    mocks.gmailFetch
      .mockResolvedValueOnce(messagePart())
      .mockResolvedValueOnce({
        data: Buffer.from("rate").toString("base64url"),
        size: 3,
      });
    await expect(getGmailAttachment(args)).rejects.toMatchObject({
      code: "invalid_payload",
    });

    mocks.gmailFetch
      .mockResolvedValueOnce(
        messagePart({
          body: { attachmentId: "attachment-a", size: 4 },
        })
      )
      .mockResolvedValueOnce({
        data: Buffer.from("rate").toString("base64url"),
        size: MAX_GMAIL_ATTACHMENT_BYTES + 1,
      });
    await expect(getGmailAttachment(args)).rejects.toMatchObject({
      code: "too_large",
    });
  });

  it("aborts hung provider work at the aggregate attachment deadline", async () => {
    vi.useFakeTimers();
    mocks.gmailFetch.mockImplementation(
      (
        _orgId: string,
        _connectionId: string,
        _path: string,
        init?: RequestInit
      ) =>
        new Promise<never>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            reject(new Error("Missing attachment deadline signal"));
            return;
          }
          const rejectAbort = () => reject(signal.reason);
          if (signal.aborted) rejectAbort();
          else signal.addEventListener("abort", rejectAbort, { once: true });
        })
    );

    const rejection = expect(getGmailAttachment(args)).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(GMAIL_ATTACHMENT_TIMEOUT_MS);
    await rejection;
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);
  });
});
