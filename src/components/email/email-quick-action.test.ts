import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connections: vi.fn(),
}));

vi.mock("@/lib/hooks/use-gmail", () => ({
  useGmailConnections: (...args: unknown[]) => mocks.connections(...args),
}));

import { EmailQuickAction } from "@/components/email/email-quick-action";

const sender = {
  id: "conn-a",
  emailAddress: "dispatch@carrier.example",
  status: "Active",
  scopes: [],
  signatureEnabled: false,
  signatureOnNew: false,
  signatureOnReply: false,
  sendConfirmationMode: "Never",
  replyCcMode: "None",
  lastSyncAt: null,
  lastErrorCode: null,
  lastErrorAt: null,
  failedClassificationCount: 0,
  connectedAt: "2026-07-01T00:00:00.000Z",
  accessMode: "Team",
  canView: true,
  canSend: true,
  canManage: true,
};

describe("EmailQuickAction", () => {
  it("renders the mailto: fallback + a Connect your email affordance when there is no connection", () => {
    mocks.connections.mockReturnValue({ data: { configured: false, connections: [] } });

    const html = renderToStaticMarkup(
      createElement(EmailQuickAction, {
        email: "broker@example.com",
        subject: "Load 12345",
      })
    );

    expect(html).toContain('href="mailto:broker@example.com?subject=Load%2012345"');
    expect(html).toContain("Connect your email");
    expect(html).toContain('href="/emails"');
  });

  it("does not encodeURIComponent the mailto addr-spec (RFC 6068 — literal @)", () => {
    mocks.connections.mockReturnValue({ data: { configured: false, connections: [] } });

    const html = renderToStaticMarkup(
      createElement(EmailQuickAction, { email: "broker+ar@example.com" })
    );

    expect(html).toContain('href="mailto:broker+ar@example.com"');
    expect(html).not.toContain("%40");
    expect(html).not.toContain("%2B");
  });

  it("renders a compose trigger (not mailto:) when a send-capable connection exists", () => {
    mocks.connections.mockReturnValue({
      data: { configured: true, connections: [sender] },
    });

    const html = renderToStaticMarkup(
      createElement(EmailQuickAction, {
        email: "broker@example.com",
        subject: "Load 12345",
      })
    );

    expect(html).not.toContain("mailto:");
    expect(html).not.toContain("Connect your email");
    expect(html).toContain("<button");
  });

  it("ignores a connection that is not send-capable (Active but canSend=false) and falls back to mailto", () => {
    mocks.connections.mockReturnValue({
      data: {
        configured: true,
        connections: [{ ...sender, canSend: false }],
      },
    });

    const html = renderToStaticMarkup(
      createElement(EmailQuickAction, { email: "broker@example.com" })
    );

    expect(html).toContain('href="mailto:broker@example.com"');
    expect(html).toContain("Connect your email");
  });

  it("offers a sender picker only when there is more than one send-capable account", () => {
    mocks.connections.mockReturnValue({
      data: { configured: true, connections: [sender] },
    });
    const single = renderToStaticMarkup(
      createElement(EmailQuickAction, { email: "broker@example.com" })
    );
    expect(single).not.toContain('role="combobox"');

    mocks.connections.mockReturnValue({
      data: {
        configured: true,
        connections: [sender, { ...sender, id: "conn-b", emailAddress: "ops@carrier.example" }],
      },
    });
    const multi = renderToStaticMarkup(
      createElement(EmailQuickAction, { email: "broker@example.com" })
    );
    // antd Select (BD-9/BD-20 territory — kit adapters) renders a
    // role="combobox" input rather than a native <select>; the sender list is
    // rendered into an options prop, not into static markup (the popup
    // portals on open), so we assert the selected value's label is present
    // (via the combobox's title/value display) plus the a11y wiring.
    expect(multi).toContain('role="combobox"');
    expect(multi).toContain(`aria-label="Send broker@example.com from"`);
    expect(multi).toContain("dispatch@carrier.example");
  });
});
