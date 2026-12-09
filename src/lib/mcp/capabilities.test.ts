import { describe, expect, it } from "vitest";
import {
  capabilitiesForAccessLevel,
  capabilitiesForConsentSelection,
  capabilitiesForRequestedScopes,
  isMcpCapability,
  isMcpAccessLevel,
  mcpAccessLevelForCapabilities,
  mcpCapabilitiesEqual,
  mcpCapabilitiesSubsetOf,
  mcpGrantCapabilities,
  mcpGrantHasCapability,
  MCP_CAPABILITIES,
  MCP_ACCESS_LEVELS,
  MCP_FULL_INBOX_V1_CAPABILITY,
  MCP_PROPOSE_CAPABILITY,
  MCP_WRITE_CAPABILITY,
} from "./capabilities";

describe("isMcpCapability", () => {
  it("accepts only the declared vocabulary", () => {
    expect(isMcpCapability("read")).toBe(true);
    expect(isMcpCapability("propose")).toBe(true);
    expect(isMcpCapability("write")).toBe(true);
    expect(isMcpCapability("full_inbox_v1")).toBe(true);
    expect(isMcpCapability("admin")).toBe(false);
    expect(isMcpCapability("")).toBe(false);
    expect(isMcpCapability(null)).toBe(false);
    expect(isMcpCapability(undefined)).toBe(false);
    expect(isMcpCapability(42)).toBe(false);
  });
});

describe("MCP access levels", () => {
  it("accepts only selectable, server-enforced levels", () => {
    expect(MCP_ACCESS_LEVELS).toEqual([
      "view",
      "propose",
      "operate",
      "full",
    ]);
    expect(isMcpAccessLevel("view")).toBe(true);
    expect(isMcpAccessLevel("propose")).toBe(true);
    expect(isMcpAccessLevel("operate")).toBe(true);
    expect(isMcpAccessLevel("full")).toBe(true);
    expect(isMcpAccessLevel("admin")).toBe(false);
  });

  it("maps each level to an exact monotonic capability set", () => {
    expect(capabilitiesForAccessLevel("view")).toEqual(["read"]);
    expect(capabilitiesForAccessLevel("propose")).toEqual([
      "read",
      "propose",
    ]);
    expect(capabilitiesForAccessLevel("operate")).toEqual([
      "read",
      "propose",
      "write",
    ]);
    expect(capabilitiesForAccessLevel("full")).toEqual([
      "read",
      "propose",
      "write",
      "full_inbox_v1",
    ]);
  });

  it("refuses a posted action level when the client requested only reads", () => {
    expect(
      capabilitiesForConsentSelection(["offline_access"], "propose")
    ).toBeNull();
    expect(
      capabilitiesForConsentSelection(["offline_access"], "operate")
    ).toBeNull();
    expect(
      capabilitiesForConsentSelection(["offline_access"], "full")
    ).toBeNull();
    expect(
      capabilitiesForConsentSelection(["offline_access"], "view")
    ).toEqual(["read"]);
  });

  it("lets a write-scope request be narrowed by the owner's selection", () => {
    const scopes = ["offline_access", "write"];
    expect(capabilitiesForConsentSelection(scopes, "view")).toEqual(["read"]);
    expect(capabilitiesForConsentSelection(scopes, "propose")).toEqual([
      "read",
      "propose",
    ]);
    expect(capabilitiesForConsentSelection(scopes, "operate")).toEqual([
      "read",
      "propose",
      "write",
    ]);
    expect(capabilitiesForConsentSelection(scopes, "full")).toEqual([
      "read",
      "propose",
      "write",
      "full_inbox_v1",
    ]);
  });
});

describe("capabilitiesForRequestedScopes", () => {
  it("never adds write unless the OAuth scope explicitly asked for it", () => {
    expect(capabilitiesForRequestedScopes([])).toEqual(["read"]);
    expect(capabilitiesForRequestedScopes(["offline_access"])).toEqual([
      "read",
    ]);
  });

  it("grants write only when the scope carries the literal write token", () => {
    expect(
      capabilitiesForRequestedScopes(["offline_access", "write"])
    ).toEqual(["read", "propose", "write", "full_inbox_v1"]);
  });

  it("does not silently default to write for an unrecognized scope value", () => {
    // A future/unknown scope token must not be interpreted as an escalation
    // path around the exact literal "write" check.
    expect(capabilitiesForRequestedScopes(["writes", "WRITE"])).toEqual([
      "read",
    ]);
  });
});

describe("mcpGrantCapabilities", () => {
  it("defaults every unset/malformed value to read-only", () => {
    expect(mcpGrantCapabilities(null)).toEqual(["read"]);
    expect(mcpGrantCapabilities(undefined)).toEqual(["read"]);
    expect(mcpGrantCapabilities([])).toEqual(["read"]);
    // A pre-migration fixture / corrupted row must never fail open into an
    // unrecognized capability, and must never fail open into "no capability"
    // either — both collapse to the safest floor, read-only.
    expect(mcpGrantCapabilities(["admin", "delete-everything"])).toEqual([
      "read",
    ]);
  });

  it("passes through the declared vocabulary and de-duplicates it", () => {
    expect(mcpGrantCapabilities(["read"])).toEqual(["read"]);
    expect(mcpGrantCapabilities(["read", "write", "write"])).toEqual([
      "read",
      "propose",
      "write",
    ]);
  });

  it("drops unrecognized entries rather than propagating them", () => {
    expect(mcpGrantCapabilities(["read", "admin"])).toEqual(["read"]);
  });

  it("makes a versioned full grant imply the lower operational tiers", () => {
    expect(mcpGrantCapabilities(["full_inbox_v1"])).toEqual([
      "read",
      "propose",
      "write",
      "full_inbox_v1",
    ]);
  });
});

describe("mcpAccessLevelForCapabilities", () => {
  it("labels stored grants by their strongest effective capability", () => {
    expect(mcpAccessLevelForCapabilities(["read"])).toBe("view");
    expect(mcpAccessLevelForCapabilities(["read", "propose"])).toBe("propose");
    expect(mcpAccessLevelForCapabilities(["read", "propose", "write"])).toBe(
      "operate"
    );
    // Legacy broad grants implied proposal creation before the explicit tier.
    expect(mcpAccessLevelForCapabilities(["read", "write"])).toBe("operate");
    expect(
      mcpAccessLevelForCapabilities([
        "read",
        "propose",
        "write",
        "full_inbox_v1",
      ])
    ).toBe("full");
  });
});

describe("mcpGrantHasCapability", () => {
  it("checks the effective (defaulted) capability set", () => {
    expect(mcpGrantHasCapability(null, "read")).toBe(true);
    expect(mcpGrantHasCapability(null, "write")).toBe(false);
    expect(mcpGrantHasCapability(["read", "write"], "write")).toBe(true);
    expect(
      mcpGrantHasCapability(["full_inbox_v1"], "full_inbox_v1")
    ).toBe(true);
    expect(mcpGrantHasCapability(["read", "write"], "full_inbox_v1")).toBe(
      false
    );
  });
});

describe("mcpCapabilitiesSubsetOf", () => {
  it("is true for read-only requested against a read-only grant", () => {
    expect(mcpCapabilitiesSubsetOf(["read"], ["read"])).toBe(true);
  });

  it("is false when the request needs write and the grant only has read", () => {
    expect(mcpCapabilitiesSubsetOf(["read", "write"], ["read"])).toBe(false);
  });

  it("is true when the grant already exceeds what is requested", () => {
    expect(mcpCapabilitiesSubsetOf(["read"], ["read", "write"])).toBe(true);
  });

  it("treats the empty request as trivially satisfied", () => {
    expect(mcpCapabilitiesSubsetOf([], [])).toBe(true);
  });
});

describe("mcpCapabilitiesEqual", () => {
  it("is true when both sides hold the identical set", () => {
    expect(mcpCapabilitiesEqual(["read"], ["read"])).toBe(true);
    expect(mcpCapabilitiesEqual(["read", "write"], ["read", "write"])).toBe(true);
  });

  it("ignores order and duplicates", () => {
    expect(mcpCapabilitiesEqual(["write", "read"], ["read", "write"])).toBe(true);
    expect(mcpCapabilitiesEqual(["read", "read"], ["read"])).toBe(true);
  });

  it("is false when the requested set is a strict subset (narrowing)", () => {
    // The reuse bug this guards: a read-only request against a write-capable
    // live grant is NOT equal, so reuse must not happen.
    expect(mcpCapabilitiesEqual(["read"], ["read", "write"])).toBe(false);
  });

  it("is false when the requested set is a strict superset (widening)", () => {
    expect(mcpCapabilitiesEqual(["read", "write"], ["read"])).toBe(false);
  });

  it("treats two empty sets as equal", () => {
    expect(mcpCapabilitiesEqual([], [])).toBe(true);
  });
});

describe("MCP_WRITE_CAPABILITY", () => {
  it("is the exact literal every scope/capability comparison must reuse (F8)", () => {
    expect(MCP_WRITE_CAPABILITY).toBe("write");
    expect(MCP_PROPOSE_CAPABILITY).toBe("propose");
    expect(MCP_FULL_INBOX_V1_CAPABILITY).toBe("full_inbox_v1");
    expect(MCP_CAPABILITIES).toContain(MCP_WRITE_CAPABILITY);
  });
});

describe("MCP_CAPABILITIES", () => {
  it("is the exact declared vocabulary, in order", () => {
    expect(MCP_CAPABILITIES).toEqual([
      "read",
      "propose",
      "write",
      "full_inbox_v1",
    ]);
  });
});
