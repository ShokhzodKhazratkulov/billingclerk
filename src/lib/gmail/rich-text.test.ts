import { describe, expect, it } from "vitest";
import {
  appendGmailSignature,
  gmailRichHtmlToText,
  plainTextToGmailHtml,
  sanitizeGmailRichHtml,
} from "@/lib/gmail/rich-text";

describe("Gmail outgoing rich text", () => {
  it("keeps the editor vocabulary while stripping executable markup and attributes", () => {
    const sanitized = sanitizeGmailRichHtml(`
      <style>body { display: none }</style>
      <script>alert("x")</script>
      <p class="secret" onclick="steal()">Hello <strong>team</strong></p>
      <a href="javascript:alert(1)" style="color:red">bad</a>
      <a href="//evil.example/path">relative</a>
      <a href="https://safe.example/path">safe</a>
      <img src="https://tracker.example/pixel">
    `);

    expect(sanitized).toContain("<p>Hello <strong>team</strong></p>");
    expect(sanitized).toContain('<a href="https://safe.example/path">safe</a>');
    expect(sanitized).not.toMatch(/script|style=|onclick|javascript:|img|class=/i);
    expect(sanitized).not.toContain("//evil.example");
  });

  it("renders plain text as escaped paragraphs and line breaks", () => {
    expect(
      plainTextToGmailHtml(`One <load> & "quote"\nline two\n\nFinal`)
    ).toBe(
      "<p>One &lt;load&gt; &amp; &quot;quote&quot;<br>line two</p><p>Final</p>"
    );
  });

  it("keeps only safe signature alignment styles", () => {
    expect(
      sanitizeGmailRichHtml(
        '<p style="text-align:center;color:red">Centered</p><div style="position:fixed;text-align:right">Right</div>'
      )
    ).toBe(
      '<p style="text-align:center">Centered</p><div style="text-align:right">Right</div>'
    );
  });

  it("derives an inert text alternative from rich HTML", () => {
    expect(
      gmailRichHtmlToText(
        "<p>Hello&nbsp;team</p><ul><li>Pickup</li><li>Delivery</li></ul>"
      )
    ).toBe("Hello team\n• Pickup\n• Delivery");
  });

  it("appends a sanitized signature to both alternatives on the server", () => {
    const result = appendGmailSignature({
      bodyText: "Driver arrived.",
      bodyHtml: '<p onclick="bad()">Driver <b>arrived</b>.</p>',
      signatureHtml:
        '<div><strong>Alex</strong><br><a href="mailto:alex@carrier.test">Email</a><script>bad()</script></div>',
    });

    expect(result.text).toBe(
      "Driver arrived.\n\n--\nAlex\nEmail"
    );
    expect(result.html).toContain("<p>Driver <b>arrived</b>.</p>");
    expect(result.html).toContain("<div>--</div>");
    expect(result.html).toContain(
      '<a href="mailto:alex@carrier.test">Email</a>'
    );
    expect(result.html).not.toMatch(/onclick|script/i);
  });

  it("does not add a separator when no signature exists", () => {
    expect(
      appendGmailSignature({
        bodyText: "  Body  ",
        signatureHtml: null,
        signatureText: null,
      })
    ).toEqual({ text: "Body", html: "<p>Body</p>" });
  });
});
