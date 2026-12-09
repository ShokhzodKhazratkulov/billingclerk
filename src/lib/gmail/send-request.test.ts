import { describe, expect, it } from "vitest";
import { GMAIL_INPUT_LIMITS } from "@/lib/gmail/types";
import { parseGmailSendRequest } from "@/lib/gmail/send-request";

const UUID = "6e36f0cb-244d-4ff4-9c3c-9b9572dc2f3b";

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    connectionId: "conn-a",
    requestId: UUID,
    to: ["broker@test.example"],
    cc: [],
    subject: "Load 42",
    body: "Driver arrived.",
    ...overrides,
  };
}

function jsonRequest(body: unknown, contentType = "application/json") {
  return new Request("https://app.test/api/gmail/send", {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: JSON.stringify(body),
  });
}

function multipartRequest(
  payload: unknown,
  files: File[],
  field = "attachments"
) {
  const form = new FormData();
  form.set("payload", JSON.stringify(payload));
  for (const file of files) form.append(field, file);
  return new Request("https://app.test/api/gmail/send", {
    method: "POST",
    body: form,
  });
}

describe("parseGmailSendRequest", () => {
  it("parses JSON and assigns backwards-compatible defaults", async () => {
    const parsed = await parseGmailSendRequest(
      jsonRequest(validPayload({ requestId: undefined }))
    );

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(parsed.data).toMatchObject({
      connectionId: "conn-a",
      mode: "New",
      cc: [],
      includeSignature: false,
      attachments: [],
    });
  });

  it("infers Reply for legacy threaded JSON but preserves an explicit mode", async () => {
    const legacy = await parseGmailSendRequest(
      jsonRequest(validPayload({ threadId: "thread-a" }))
    );
    expect(legacy.ok && legacy.data.mode).toBe("Reply");

    const forwarded = await parseGmailSendRequest(
      jsonRequest(
        validPayload({
          mode: "Forward",
          threadId: undefined,
        })
      )
    );
    expect(forwarded.ok && forwarded.data.mode).toBe("Forward");
  });

  it("rejects inconsistent client modes at the threading boundary", async () => {
    await expect(
      parseGmailSendRequest(
        jsonRequest(validPayload({ mode: "New", threadId: "thread-a" }))
      )
    ).resolves.toMatchObject({ ok: false, status: 400 });
    await expect(
      parseGmailSendRequest(
        jsonRequest(validPayload({ mode: "Reply", threadId: undefined }))
      )
    ).resolves.toMatchObject({ ok: false, status: 400 });
  });

  it("parses binary multipart attachments without accepting string file entries", async () => {
    const parsed = await parseGmailSendRequest(
      multipartRequest(
        validPayload(),
        [new File([new Uint8Array([0, 1, 255])], "rate.pdf", {
          type: "application/pdf",
        })],
        "file"
      )
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.attachments).toEqual([
      {
        filename: "rate.pdf",
        contentType: "application/pdf",
        bytes: new Uint8Array([0, 1, 255]),
      },
    ]);

    const form = new FormData();
    form.set("payload", JSON.stringify(validPayload()));
    form.set("attachments", "not-a-file");
    const invalid = await parseGmailSendRequest(
      new Request("https://app.test/api/gmail/send", {
        method: "POST",
        body: form,
      })
    );
    expect(invalid).toEqual({
      ok: false,
      status: 400,
      error: "Invalid attachment",
    });
  });

  it("rejects too many attachments before reading their contents", async () => {
    const files = Array.from(
      { length: GMAIL_INPUT_LIMITS.attachmentsPerMessage + 1 },
      (_, index) => new File([], `file-${index}.txt`)
    );
    await expect(
      parseGmailSendRequest(multipartRequest(validPayload(), files))
    ).resolves.toEqual({
      ok: false,
      status: 413,
      error: `Attach at most ${GMAIL_INPUT_LIMITS.attachmentsPerMessage} files`,
    });
  });

  it("enforces individual and aggregate attachment byte limits", async () => {
    const tooLarge = new File(
      [new Uint8Array(GMAIL_INPUT_LIMITS.attachmentBytes + 1)],
      "oversized.pdf"
    );
    await expect(
      parseGmailSendRequest(
        multipartRequest(validPayload(), [tooLarge])
      )
    ).resolves.toEqual({
      ok: false,
      status: 413,
      error: "oversized.pdf exceeds the 2 MB attachment limit",
    });

    const half = Math.floor(GMAIL_INPUT_LIMITS.attachmentTotalBytes / 2) + 1;
    const aggregate = [
      new File([new Uint8Array(half)], "one.pdf"),
      new File([new Uint8Array(half)], "two.pdf"),
    ];
    await expect(
      parseGmailSendRequest(
        multipartRequest(validPayload(), aggregate)
      )
    ).resolves.toEqual({
      ok: false,
      status: 413,
      error: "Attachments exceed the 3 MB message limit",
    });
  });

  it("rejects malformed payloads, unsafe headers, and unsupported media types", async () => {
    const unsafe = await parseGmailSendRequest(
      jsonRequest(
        validPayload({
          inReplyTo: "<message@test>\r\nBcc: attacker@test.example",
        })
      )
    );
    expect(unsafe.ok).toBe(false);
    expect(!unsafe.ok && unsafe.status).toBe(400);

    await expect(
      parseGmailSendRequest(
        jsonRequest(validPayload(), "text/plain")
      )
    ).resolves.toEqual({
      ok: false,
      status: 400,
      error: "Unsupported email request",
    });
  });
});
