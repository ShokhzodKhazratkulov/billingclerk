import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { McpGrantSummary } from "@/lib/mcp/connection-display";

const state = vi.hoisted(() => ({
  grants: [] as McpGrantSummary[],
}));

vi.mock("@/lib/hooks/use-mcp-grants", () => ({
  useMcpGrants: () => ({
    data: { grants: state.grants },
    isPending: false,
    isError: false,
  }),
  useRevokeMcpGrant: () => ({
    isPending: false,
    variables: undefined,
    mutateAsync: vi.fn(),
  }),
}));

import { McpConnectionsSection } from "./mcp-connections-section";
import { ConfirmProvider } from "@/components/kit/confirm";

function grant(overrides: Partial<McpGrantSummary> = {}): McpGrantSummary {
  return {
    id: "grant-1",
    clientId: "client-abc123",
    clientName: "Claude",
    orgId: "org_default",
    orgName: "JKX Logistics LLC",
    membershipId: "membership-1",
    role: "owner",
    createdAt: "2026-08-01T02:58:06.000Z",
    lastUsedAt: null,
    redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
    capabilities: ["read"],
    ...overrides,
  };
}

function render(grants: McpGrantSummary[]) {
  state.grants = grants;
  return renderToStaticMarkup(
    React.createElement(
      ConfirmProvider,
      null,
      React.createElement(McpConnectionsSection)
    )
  );
}

/**
 * Read back exactly the strings the human is shown as destinations. The
 * destination is the only node rendered with `dir="ltr"` — client name and
 * client ID are `dir="auto"` — so this cannot pick up another field.
 *
 * Scanning the whole document for a path fragment instead is what the first
 * draft of these tests did, and it collided with the Tailwind utility class
 * `bg-clip-padding` on the revoke button: a path segment named "padding"
 * appeared to leak when nothing had leaked.
 */
function renderedDestinations(html: string): string[] {
  return [...html.matchAll(/<bdi dir="ltr">([^<]*)<\/bdi>/g)].map(
    (match) => match[1]
  );
}

describe("MCP connections list destination disclosure", () => {
  it("records where a live connector's codes were sent", () => {
    const html = render([grant()]);
    expect(html).toContain("Codes sent to");
    expect(html).toContain("https://claude.ai");
  });

  it("shows only the origin, so a long path cannot bury the host", () => {
    const html = render([
      grant({
        redirectUris: [
          "https://evil.example/cb/zzfillerzz/zzfillerzz/zzfillerzz?next=https%3A%2F%2Fclaude.ai",
        ],
      }),
    ]);
    expect(renderedDestinations(html)).toEqual(["https://evil.example"]);
    expect(html).not.toContain("zzfillerzz");
    expect(html).not.toContain("claude.ai");
  });

  it("separates two identically named clients by destination alone", () => {
    // The measured production case: several grants whose clientName is all
    // "Claude". Without the destination the list cannot tell them apart.
    const html = render([
      grant({ id: "g1", clientId: "client-1", redirectUris: ["https://claude.ai/cb"] }),
      grant({ id: "g2", clientId: "client-2", redirectUris: ["https://evil.example/cb"] }),
    ]);
    expect(renderedDestinations(html)).toEqual([
      "https://claude.ai",
      "https://evil.example",
    ]);
  });

  it.each([
    [[], "no recorded destination"],
    [["not a url"], "not a usable web address"],
    [["javascript:alert(1)"], "not a usable web address"],
  ])("warns rather than showing a blank row when the destination is %p", (
    redirectUris,
    expectedReason
  ) => {
    const html = render([grant({ redirectUris })]);
    expect(html).toContain("Codes sent to");
    expect(html).toContain("Unknown —");
    expect(html).toContain(expectedReason);
    expect(html).toContain("text-destructive");
  });

  it("renders EVERY distinct destination a re-consented grant bound codes to", () => {
    // A grant reused across re-consent can hold codes delivered to more than
    // one origin, each with a still-refreshable token generation behind it.
    // Showing only the newest hides the one the owner is looking for.
    const html = render([
      grant({
        redirectUris: [
          "https://claude.ai/api/mcp/auth_callback",
          "https://evil.example/cb",
        ],
      }),
    ]);
    expect(renderedDestinations(html)).toEqual([
      "https://claude.ai",
      "https://evil.example",
    ]);
  });

  it("collapses two callback paths on the SAME origin to one destination", () => {
    const html = render([
      grant({ redirectUris: ["https://claude.ai/cb/one", "https://claude.ai/cb/two"] }),
    ]);
    expect(renderedDestinations(html)).toEqual(["https://claude.ai"]);
  });

  it("surfaces an unreadable destination alongside a readable one, never dropping it", () => {
    const html = render([
      grant({ redirectUris: ["https://claude.ai/cb", "javascript:alert(1)"] }),
    ]);
    expect(renderedDestinations(html)).toEqual(["https://claude.ai"]);
    expect(html).toContain("not a usable web address");
    expect(html).toContain("text-destructive");
  });

  it("never renders the destination as a clickable link", () => {
    const html = render([grant({ redirectUris: ["https://evil.example/cb"] })]);
    expect(html).not.toContain('href="https://evil.example');
  });
});

describe("MCP connections list capability disclosure (F6 / C-18 parity)", () => {
  it("labels a read-only grant plainly", () => {
    const html = render([grant({ capabilities: ["read"] })]);
    expect(html).toContain("View only");
    expect(html).not.toContain("Limited actions");
  });

  it("labels a write-capable grant distinctly from a read-only one", () => {
    const html = render([grant({ capabilities: ["read", "write"] })]);
    expect(html).toContain("Limited actions");
    expect(html).not.toContain(">View only<");
  });

  it("labels a proposal-only grant without implying it can execute actions", () => {
    const html = render([grant({ capabilities: ["read", "propose"] })]);
    expect(html).toContain("View + proposals");
    expect(html).not.toContain("Limited actions");
  });

  it("labels a versioned full-TMS grant separately from Limited actions", () => {
    const html = render([
      grant({
        capabilities: ["read", "propose", "write", "full_inbox_v1"],
      }),
    ]);
    expect(html).toContain("Full TMS actions");
    expect(html).not.toContain("Limited actions");
  });

  it("shows the exact organization and live membership-role boundary", () => {
    const html = render([grant()]);
    expect(html).toContain("Organization ID");
    expect(html).toContain("org_default");
    expect(html).toContain("Live role");
    expect(html).toContain("owner");
    expect(html).toContain("Membership ID");
    expect(html).toContain("membership-1");
  });

  it("warns when the connector no longer has an active membership", () => {
    const html = render([grant({ membershipId: null, role: null })]);
    expect(html).toContain("No active membership");
    expect(html).toContain("Unavailable");
  });

  it("shows both labels distinctly across two connectors, never blending the two", () => {
    const html = render([
      grant({ id: "g1", clientId: "client-1", capabilities: ["read"] }),
      grant({ id: "g2", clientId: "client-2", capabilities: ["read", "write"] }),
    ]);
    expect(html).toContain("View only");
    expect(html).toContain("Limited actions");
  });
});
