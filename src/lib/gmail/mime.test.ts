import { describe, expect, it } from "vitest";
import { buildGmailMimeMessage } from "@/lib/gmail/mime";

function decodeTransferBody(value: string): string {
  return Buffer.from(value.replace(/\r\n/g, ""), "base64").toString("utf8");
}

describe("buildGmailMimeMessage", () => {
  it("builds a multipart alternative message and neutralizes subject newlines", () => {
    const mime = buildGmailMimeMessage({
      from: "dispatch@carrier.test",
      to: ["broker@test.example"],
      cc: ["ops@test.example"],
      subject: "Pickup ✓\r\nBcc: attacker@test.example",
      text: "Driver arrived.",
      html: "<p><strong>Driver</strong> arrived.</p>",
    });

    expect(mime).toContain("From: dispatch@carrier.test");
    expect(mime).toContain("To: broker@test.example");
    expect(mime).toContain("Cc: ops@test.example");
    expect(mime).toContain("Subject: =?UTF-8?B?");
    expect(mime).not.toMatch(/\r\nBcc: attacker@test\.example/);
    expect(mime).toContain("Content-Type: multipart/alternative");

    const plainPart = mime.match(
      /Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--bc_alternative_/
    );
    const htmlPart = mime.match(
      /Content-Type: text\/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--bc_alternative_[a-f0-9]+--/
    );
    expect(decodeTransferBody(plainPart?.[1] ?? "")).toBe("Driver arrived.");
    expect(decodeTransferBody(htmlPart?.[1] ?? "")).toBe(
      "<p><strong>Driver</strong> arrived.</p>"
    );
  });

  it("sanitizes attachment names and content types before emitting MIME headers", () => {
    const mime = buildGmailMimeMessage({
      from: "dispatch@carrier.test",
      to: ["broker@test.example"],
      cc: [],
      subject: "Documents",
      text: "Attached.",
      html: "<p>Attached.</p>",
      attachments: [
        {
          filename: "../../rate\r\nBcc: attacker@test.example?.pdf",
          contentType: "text/plain\r\nX-Evil: yes",
          bytes: new Uint8Array([0, 1, 2, 253, 254, 255]),
        },
      ],
    });

    expect(mime).toContain("Content-Type: multipart/mixed");
    expect(mime).toContain("Content-Type: application/octet-stream;");
    expect(mime).not.toContain("../");
    expect(mime).not.toMatch(/\r\nBcc: attacker@test\.example/);
    expect(mime).not.toMatch(/\r\nX-Evil: yes/);
    expect(mime).toContain(
      'filename="rate__Bcc_ attacker@test.example_.pdf"'
    );
    expect(mime).toContain("AAEC/f7/");
  });

  it("keeps reply threading headers and closes every MIME boundary", () => {
    const mime = buildGmailMimeMessage({
      from: "dispatch@carrier.test",
      to: ["broker@test.example"],
      cc: [],
      subject: "Re: Load 42",
      text: "Confirmed.",
      html: "<p>Confirmed.</p>",
      inReplyTo: "<message-1@test.example>",
      references: "<message-0@test.example> <message-1@test.example>",
      attachments: [
        {
          filename: ".",
          contentType: "application/pdf; charset=binary",
          bytes: new Uint8Array(),
        },
      ],
    });

    expect(mime).toContain("In-Reply-To: <message-1@test.example>");
    expect(mime).toContain(
      "References: <message-0@test.example> <message-1@test.example>"
    );
    expect(mime).toContain('filename="attachment"');
    const boundaries = [
      ...mime.matchAll(/boundary="([^"]+)"/g),
    ].map((match) => match[1]);
    expect(boundaries).toHaveLength(2);
    for (const value of boundaries) {
      expect(mime).toContain(`--${value}--`);
    }
  });
});
