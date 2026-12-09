import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ConsentForm,
  isMcpConsentSelectionComplete,
} from "./consent-form";

function render(overrides: Partial<Parameters<typeof ConsentForm>[0]> = {}) {
  return renderToStaticMarkup(
    React.createElement(ConsentForm, {
      clientId: "client-abc123",
      clientName: "Claude",
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      consentCode: "code-1",
      scopes: ["offline_access"],
      organizations: [{ id: "org_default", name: "JKX Logistics LLC", role: "owner" }],
      ...overrides,
    })
  );
}

/**
 * Read back exactly the string the human is shown as the destination. The
 * destination is the only node rendered with `dir="ltr"` — the attacker-chosen
 * client name is `dir="auto"` — so this cannot pick up another field.
 *
 * Scanning the whole document for a path fragment instead is what the first
 * draft of these tests did, and it collided with the Tailwind utility class
 * `bg-clip-padding` on the buttons: a path segment named "padding" appeared to
 * leak when nothing had leaked. Assert on the rendered value, not on the
 * markup around it.
 */
function renderedDestinations(html: string): string[] {
  return [...html.matchAll(/<bdi dir="ltr">([^<]*)<\/bdi>/g)].map(
    (match) => match[1]
  );
}

describe("MCP consent card destination disclosure", () => {
  it("states where the authorization code will be sent", () => {
    const html = render();
    expect(html).toContain("Authorization code will be sent to");
    expect(html).toContain("https://claude.ai");
  });

  it("puts the destination above the attacker-chosen client name", () => {
    // Production holds three separately registered clients all named "Claude",
    // so the name cannot be the first thing the eye lands on.
    const html = render();
    expect(html.indexOf("Authorization code will be sent to")).toBeGreaterThan(-1);
    expect(html.indexOf("Authorization code will be sent to")).toBeLessThan(
      html.indexOf("Unverified client name")
    );
  });

  it("renders only the origin when a long path could push it off screen", () => {
    const html = render({
      redirectUri:
        "https://evil.example/cb/zzfillerzz/zzfillerzz/zzfillerzz/zzfillerzz?next=https%3A%2F%2Fclaude.ai#zzfragzz",
    });
    expect(renderedDestinations(html)).toEqual(["https://evil.example"]);
    // Nothing the attacker chose after the origin reaches the page at all —
    // not the padding path, not the fragment, and not the decoy origin planted
    // in the query to be mistaken for the real destination.
    expect(html).not.toContain("zzfillerzz");
    expect(html).not.toContain("zzfragzz");
    expect(html).not.toContain("claude.ai");
  });

  it("never renders the destination as a clickable link to the callback", () => {
    const html = render({ redirectUri: "https://evil.example/cb" });
    expect(html).not.toContain('href="https://evil.example');
  });

  it.each([
    ["", "carried no return address"],
    ["   ", "carried no return address"],
    ["not a url", "not a usable web address"],
    ["javascript:alert(1)", "not a usable web address"],
  ])(
    "warns explicitly instead of rendering nothing when the destination is %p",
    (redirectUri, expectedReason) => {
      const html = render({ redirectUri });
      expect(html).toContain("Authorization code will be sent to");
      expect(html).toContain("Unknown destination");
      expect(html).toContain(expectedReason);
      expect(html).toContain("Deny it.");
      expect(html).toContain("text-destructive");
    }
  );

  it("does not silently fall back to the client name when the destination is unusable", () => {
    const html = render({ redirectUri: "not a url", clientName: "Claude" });
    const destinationBlock = html.slice(
      html.indexOf("Authorization code will be sent to"),
      html.indexOf("Unverified client name")
    );
    expect(destinationBlock).toContain("Unknown destination");
    expect(destinationBlock).not.toContain("Claude");
    expect(destinationBlock).not.toContain("not a url");
  });
});

describe("MCP consent card write-capability disclosure (plan §14 rule 13)", () => {
  it("says nothing about write access for an ordinary read-only request", () => {
    const html = render({ scopes: ["offline_access"] });
    expect(html).not.toContain("requested action access");
    expect(html).toContain("This connector cannot change Haulspan data.");
  });

  it("states the requested action ceiling in plain language, next to the redirect origin", () => {
    const html = render({ scopes: ["offline_access", "write"] });
    expect(html).toContain("requested action access");
    expect(html).toContain(
      "Haulspan grants only the level you select"
    );
    // Above the "Unverified client name" row, i.e. alongside the redirect
    // origin disclosure rather than buried under it.
    expect(html.indexOf("Authorization code will be sent to")).toBeLessThan(
      html.indexOf("requested action access")
    );
    expect(html.indexOf("requested action access")).toBeLessThan(
      html.indexOf("Unverified client name")
    );
  });

  it("drops the blanket read-only claim once write is requested", () => {
    const html = render({ scopes: ["offline_access", "write"] });
    expect(html).not.toContain("This connector cannot change Haulspan data.");
  });

  it("labels the write scope bullet in plain language too", () => {
    const html = render({ scopes: ["offline_access", "write"] });
    expect(html).toContain(
      "a protocol-level ceiling for mutations; your selected Haulspan access level remains the effective authority."
    );
  });
});

describe("MCP consent access-level selector", () => {
  it("shows four distinct, selectable access levels for an action request", () => {
    const html = render({ scopes: ["offline_access", "write"] });
    expect(html).toContain("Choose access level");
    expect(html).toContain("View only");
    expect(html).toContain("View + proposals");
    expect(html).toContain("Limited actions");
    expect(html).toContain("Full TMS actions");
    expect(html).not.toContain("Not available");
    expect(html).toContain(
      "Run every currently registered TMS action your role allows"
    );
    expect(html).toContain(
      "Only the currently registered actions named for this tier are included; your live role remains the boundary."
    );
    expect(html).toContain(
      "The connector receives only tools allowed by both boundaries."
    );
    expect(html).toContain(
      "Haulspan re-checks this membership and role on every connector request."
    );
  });

  it("names the operations that Limited actions still cannot perform", () => {
    const html = render({ scopes: ["offline_access", "write"] });
    expect(html).toContain(
      "Right now, it can acknowledge a system-health alert. It cannot change money, send email, delete records, reconcile payments, dismiss, or snooze work."
    );
  });

  it("disables proposal and action levels when the client requested reads only", () => {
    const html = render({ scopes: ["offline_access"] });
    expect(html.match(/Not requested/g)).toHaveLength(3);
    expect(html).toContain("Allow view access");
  });

  it("requires an explicit choice when the connector requested action access", () => {
    const html = render({ scopes: ["offline_access", "write"] });
    expect(html).toContain("Choose an access level");
  });
});

describe("Full TMS actions confirmation", () => {
  it("requires a separate high-risk acknowledgement before Full TMS actions can submit", () => {
    expect(isMcpConsentSelectionComplete("org-1", "full", false)).toBe(false);
    expect(isMcpConsentSelectionComplete("org-1", "full", true)).toBe(true);
  });

  it("does not add the high-risk acknowledgement to narrower selections", () => {
    expect(isMcpConsentSelectionComplete("org-1", "view", false)).toBe(true);
    expect(isMcpConsentSelectionComplete("org-1", "propose", false)).toBe(true);
    expect(isMcpConsentSelectionComplete("org-1", "operate", false)).toBe(true);
    expect(isMcpConsentSelectionComplete("", "operate", false)).toBe(false);
  });
});
