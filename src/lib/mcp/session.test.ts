import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OAuthAccessToken } from "better-auth/plugins";

const mocks = vi.hoisted(() => ({
  grantFindFirst: vi.fn(),
  grantUpdateMany: vi.fn(),
  applicationFindUnique: vi.fn(),
  membershipFindFirst: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: {
    mcpGrant: {
      findFirst: mocks.grantFindFirst,
      updateMany: mocks.grantUpdateMany,
    },
    oauthApplication: { findUnique: mocks.applicationFindUnique },
    userOrganization: { findFirst: mocks.membershipFindFirst },
  },
}));

import {
  isMcpSessionError,
  requireMcpMutationCapability,
  requireMcpWriteCapability,
  resolveMcpSession,
  type McpSession,
} from "./session";

type BoundToken = OAuthAccessToken & { mcpGrantId: string };

function token(overrides: Partial<BoundToken> = {}): BoundToken {
  return {
    accessToken: "access",
    refreshToken: "refresh",
    accessTokenExpiresAt: new Date(Date.now() + 60_000),
    refreshTokenExpiresAt: new Date(Date.now() + 120_000),
    userId: "user-1",
    clientId: "client-1",
    mcpGrantId: "grant-1",
    scopes: "offline_access",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.grantFindFirst.mockResolvedValue({ id: "grant-1", orgId: "org-1" });
  mocks.applicationFindUnique.mockResolvedValue({ disabled: false });
  mocks.membershipFindFirst.mockResolvedValue({
    id: "membership-1",
    role: "accountant",
    user: { email: "owner@example.com" },
    org: { name: "JKX Logistics LLC" },
  });
  mocks.grantUpdateMany.mockResolvedValue({ count: 1 });
});

describe("resolveMcpSession", () => {
  it("keys the grant by both token user and client", async () => {
    const result = await resolveMcpSession(token({ clientId: "client-2" }));
    expect(isMcpSessionError(result)).toBe(false);
    expect(mocks.grantFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "grant-1",
          userId: "user-1",
          clientId: "client-2",
          revokedAt: null,
        },
      })
    );
  });

  it("fails closed when the bearer token has no immutable grant generation", async () => {
    const unbound = token() as OAuthAccessToken & { mcpGrantId?: unknown };
    delete unbound.mcpGrantId;
    await expect(resolveMcpSession(unbound)).resolves.toMatchObject({
      ok: false,
      code: "token_generation_missing",
    });
    expect(mocks.grantFindFirst).not.toHaveBeenCalled();
  });

  it("does not retarget an old token through a replacement live grant", async () => {
    mocks.grantFindFirst.mockResolvedValue(null);
    const result = await resolveMcpSession(token({ mcpGrantId: "grant-revoked" }));
    expect(result).toMatchObject({ ok: false, code: "grant_not_found" });
    expect(mocks.grantFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "grant-revoked" }),
      })
    );
  });

  it("fails closed when no live grant exists", async () => {
    mocks.grantFindFirst.mockResolvedValue(null);
    const result = await resolveMcpSession(token());
    expect(result).toMatchObject({ ok: false, code: "grant_not_found" });
    expect(mocks.membershipFindFirst).not.toHaveBeenCalled();
  });

  it("kills existing bearer access when the OAuth client is disabled", async () => {
    mocks.applicationFindUnique.mockResolvedValue({ disabled: true });
    await expect(resolveMcpSession(token())).resolves.toMatchObject({
      ok: false,
      code: "client_disabled",
    });
    expect(mocks.membershipFindFirst).not.toHaveBeenCalled();
  });

  it("re-reads exact active membership every call", async () => {
    await resolveMcpSession(token());
    expect(mocks.membershipFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", orgId: "org-1", status: "active" },
      })
    );

    mocks.membershipFindFirst.mockResolvedValueOnce(null);
    const removed = await resolveMcpSession(token());
    expect(removed).toMatchObject({ ok: false, code: "membership_inactive" });
  });

  it("uses the live downgraded role and rejects corrupt roles", async () => {
    mocks.membershipFindFirst.mockResolvedValueOnce({
      id: "membership-1",
      role: "readonly",
      user: { email: "owner@example.com" },
      org: { name: "JKX Logistics LLC" },
    });
    const downgraded = await resolveMcpSession(token());
    expect(downgraded).toMatchObject({ role: "readonly" });

    mocks.membershipFindFirst.mockResolvedValueOnce({
      id: "membership-1",
      role: "super-admin",
      user: { email: "owner@example.com" },
      org: { name: "JKX Logistics LLC" },
    });
    const corrupt = await resolveMcpSession(token());
    expect(corrupt).toMatchObject({ ok: false, code: "invalid_role" });
  });

  it("does not overwrite a concurrent revoke with last-used activity", async () => {
    mocks.grantUpdateMany.mockResolvedValue({ count: 0 });
    const result = await resolveMcpSession(token());
    expect(result).toMatchObject({ ok: false, code: "grant_revoked" });
    expect(mocks.grantUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "grant-1", revokedAt: null } })
    );
  });

  it("defaults a grant row with no recorded capabilities to read-only", async () => {
    mocks.grantFindFirst.mockResolvedValue({ id: "grant-1", orgId: "org-1" });
    const result = await resolveMcpSession(token());
    expect(result).toMatchObject({ capabilities: ["read"] });
  });

  it("returns the exact live organization membership that bounds the connector", async () => {
    await expect(resolveMcpSession(token())).resolves.toMatchObject({
      orgId: "org-1",
      organizationName: "JKX Logistics LLC",
      membershipId: "membership-1",
      role: "accountant",
    });
    expect(mocks.membershipFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        select: {
          id: true,
          role: true,
          user: { select: { email: true } },
          org: { select: { name: true } },
        },
      })
    );
  });

  it("surfaces a write-capable grant's capabilities on the resolved session", async () => {
    mocks.grantFindFirst.mockResolvedValue({
      id: "grant-1",
      orgId: "org-1",
      capabilities: ["read", "write"],
    });
    const result = await resolveMcpSession(token());
    expect(result).toMatchObject({
      capabilities: ["read", "propose", "write"],
    });
  });

  it("surfaces the versioned Full Inbox capability without widening legacy write grants", async () => {
    mocks.grantFindFirst.mockResolvedValue({
      id: "grant-1",
      orgId: "org-1",
      capabilities: ["full_inbox_v1"],
    });
    const result = await resolveMcpSession(token());
    expect(result).toMatchObject({
      capabilities: ["read", "propose", "write", "full_inbox_v1"],
    });
  });

  it("selects capabilities on the live grant lookup", async () => {
    await resolveMcpSession(token());
    expect(mocks.grantFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { id: true, orgId: true, capabilities: true },
      })
    );
  });
});

describe("requireMcpWriteCapability", () => {
  it("refuses a grant that never consented to write", () => {
    const refusal = requireMcpWriteCapability(
      { capabilities: ["read"] },
      () => new Date("2026-08-05T00:00:00.000Z")
    );
    expect(refusal).toEqual({
      ok: false,
      error: {
        code: "write_capability_required",
        message:
          "This connector cannot run operational actions in Haulspan. Reconnect it and choose Limited actions or Full TMS actions.",
        requiredCapability: "write",
      },
      asOf: "2026-08-05T00:00:00.000Z",
      deepLink: expect.stringContaining("/settings?section=mcp"),
    });
  });

  it("allows a grant whose capabilities include write", () => {
    expect(
      requireMcpWriteCapability({ capabilities: ["read", "write"] })
    ).toBeNull();
  });
});

describe("requireMcpMutationCapability", () => {
  it("allows proposal creation without allowing operational writes", () => {
    const session: Pick<McpSession, "capabilities"> = {
      capabilities: ["read", "propose"],
    };
    expect(requireMcpMutationCapability(session, "propose")).toBeNull();
    expect(requireMcpMutationCapability(session, "write")).toMatchObject({
      ok: false,
      error: {
        code: "write_capability_required",
        requiredCapability: "write",
      },
    });
  });

  it("returns a proposal-specific refusal to a view-only grant", () => {
    expect(
      requireMcpMutationCapability(
        { capabilities: ["read"] },
        "propose",
        () => new Date("2026-08-05T00:00:00.000Z")
      )
    ).toMatchObject({
      ok: false,
      error: {
        code: "proposal_capability_required",
        requiredCapability: "propose",
      },
    });
  });
});
