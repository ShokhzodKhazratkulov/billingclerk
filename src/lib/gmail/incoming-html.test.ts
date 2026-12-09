import { describe, expect, it } from "vitest";
import {
  incomingGmailHtmlToText,
  sanitizeIncomingGmailHtml,
} from "@/lib/gmail/incoming-html";

describe("incoming Gmail HTML projection", () => {
  it("keeps operational layout and safe links without provider CSS", () => {
    const html = sanitizeIncomingGmailHtml(`
      <div class="gmail_quote" style="position:fixed" onclick="steal()">
        <h2>Load 42</h2>
        <table style="background:url(https://tracker.test/pixel)">
          <tr><th colspan="2">Stop</th></tr>
          <tr><td rowspan="999">Pickup</td><td>Chicago</td></tr>
        </table>
        <a href="https://broker.test/load/42" title="Open load">Open</a>
        <a href="mailto:ops@carrier.test">Email ops</a>
      </div>
    `);

    expect(html).toContain("<h2>Load 42</h2>");
    expect(html).toContain("<table>");
    expect(html).toContain('<th colspan="2">Stop</th>');
    expect(html).toContain("<td>Pickup</td>");
    expect(html).toContain(
      'href="https://broker.test/load/42" title="Open load" target="_blank" rel="noopener noreferrer nofollow"'
    );
    expect(html).toContain('href="mailto:ops@carrier.test"');
    expect(html).not.toMatch(/class=|style=|onclick|rowspan=/i);
  });

  it("strips active content, forms, remote images, and unsafe URLs", () => {
    const html = sanitizeIncomingGmailHtml(`
      <style>body { display:none }</style>
      <script>alert("script")</script>
      <form action="https://evil.test">
        <input name="token" value="secret">
        <button>Submit secret</button>
      </form>
      <img src="https://tracker.test/open.gif" width="1" height="1">
      <picture><source srcset="https://tracker.test/a"><img src="cid:inline"></picture>
      <iframe src="https://evil.test">frame</iframe>
      <svg onload="steal()"><a href="https://evil.test">svg link</a></svg>
      <a href="jav&#x61;script:alert(1)">javascript</a>
      <a href="data:text/html,bad">data</a>
      <a href="//evil.test/path">protocol relative</a>
      <a href="/internal/admin">origin relative</a>
      <a href="cid:tracking">cid</a>
    `);

    expect(html).not.toMatch(
      /<(?:script|style|form|input|button|img|picture|source|iframe|svg)\b|onload=|src=|srcset=/i
    );
    expect(html).not.toMatch(
      /javascript:|data:|\/\/evil\.test|\/internal\/admin|cid:/i
    );
    expect(html).toContain("<a>javascript</a>");
    expect(html).toContain("<a>protocol relative</a>");
  });

  it("derives readable bounded text from sanitized tables and lists", () => {
    const safe = sanitizeIncomingGmailHtml(`
      <p>Hello&nbsp;dispatch</p>
      <table><tr><th>Stop</th><th>ETA</th></tr>
      <tr><td>Pickup</td><td>10:30</td></tr></table>
      <ul><li>Call driver</li><li>Reply to broker</li></ul>
    `);

    expect(incomingGmailHtmlToText(safe)).toBe(
      "Hello dispatch\nStop\tETA\nPickup\t10:30\n• Call driver\n• Reply to broker"
    );
    expect(incomingGmailHtmlToText(safe, 12)).toBe("Hello dispat");
  });
});
