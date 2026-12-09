import { describe, expect, it } from "vitest";
import { mcpCapabilityLabel, mcpRedirectOrigin } from "./connection-display";

describe("mcpRedirectOrigin", () => {
  it("reduces a real callback to the origin a human can judge", () => {
    expect(mcpRedirectOrigin("https://claude.ai/api/mcp/auth_callback")).toEqual({
      kind: "origin",
      origin: "https://claude.ai",
    });
  });

  it("keeps only the origin when a deep path, query, and fragment could bury it", () => {
    const display = mcpRedirectOrigin(
      "https://claude.ai/a/very/long/callback/path/that/would/push/the/host/off/screen?state=abc&next=https%3A%2F%2Fevil.example#frag"
    );
    expect(display).toEqual({ kind: "origin", origin: "https://claude.ai" });
    if (display.kind !== "origin") throw new Error("expected an origin");
    expect(display.origin).not.toContain("callback");
    expect(display.origin).not.toContain("evil.example");
    expect(display.origin).not.toContain("?");
    expect(display.origin).not.toContain("#");
  });

  it("keeps a non-default port, which distinguishes two hosts that look alike", () => {
    expect(mcpRedirectOrigin("https://claude.ai:8443/cb")).toEqual({
      kind: "origin",
      origin: "https://claude.ai:8443",
    });
    expect(mcpRedirectOrigin("http://localhost:3000/cb")).toEqual({
      kind: "origin",
      origin: "http://localhost:3000",
    });
  });

  it("shows an attacker origin as itself rather than as the client's name", () => {
    expect(mcpRedirectOrigin("https://evil.example/cb")).toEqual({
      kind: "origin",
      origin: "https://evil.example",
    });
  });

  it("unmasks a homograph host as punycode instead of impersonating the real one", () => {
    // Cyrillic "а" in "аpple.com". IDNA normalization is what makes the
    // substitution visible to the person reading the consent card.
    expect(mcpRedirectOrigin("https://аpple.com/cb")).toEqual({
      kind: "origin",
      origin: "https://xn--pple-43d.com",
    });
  });

  it.each([[null], [undefined], [""], ["   "]])(
    "reports an absent destination as an explicit unknown (%p)",
    (value) => {
      expect(mcpRedirectOrigin(value)).toEqual({
        kind: "unknown",
        reason: "missing",
      });
    }
  );

  it.each([
    ["not a url"],
    ["/relative/cb"],
    ["claude.ai/cb"],
  ])("reports an unparseable destination rather than nothing (%p)", (value) => {
    expect(mcpRedirectOrigin(value)).toEqual({
      kind: "unknown",
      reason: "unparseable",
    });
  });

  it.each([
    ["javascript:alert(1)"],
    ["data:text/html,<script>x</script>"],
    ["foo://bar/baz"],
  ])("refuses non-web schemes whose origin is the literal string null (%p)", (value) => {
    // Trusting URL.origin here would render a destination named "null".
    expect(new URL(value).origin).toBe("null");
    expect(mcpRedirectOrigin(value)).toEqual({
      kind: "unknown",
      reason: "unparseable",
    });
  });
});

describe("mcpCapabilityLabel", () => {
  it("labels a read-only grant plainly", () => {
    expect(mcpCapabilityLabel(["read"])).toBe("View only");
    expect(mcpCapabilityLabel([])).toBe("View only");
  });

  it("labels a write-capable grant distinctly", () => {
    expect(mcpCapabilityLabel(["read", "write"])).toBe("Limited actions");
  });

  it("labels proposal authority without implying execution authority", () => {
    expect(mcpCapabilityLabel(["read", "propose"])).toBe("View + proposals");
  });

  it("labels the versioned high-risk grant as Full TMS actions", () => {
    expect(
      mcpCapabilityLabel([
        "read",
        "propose",
        "write",
        "full_inbox_v1",
      ])
    ).toBe("Full TMS actions");
  });
});
