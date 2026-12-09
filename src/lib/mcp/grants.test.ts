import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    mcpGrant: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    mcpAuthorizationCode: { deleteMany: vi.fn() },
    oauthAccessToken: { deleteMany: vi.fn() },
    oauthConsent: { deleteMany: vi.fn() },
  };
  return {
    transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    captureError: vi.fn(),
    grantFindMany: vi.fn(),
    membershipFindMany: vi.fn(),
    tx,
  };
});

vi.mock("@/lib/db", () => ({
  default: {
    $transaction: mocks.transaction,
    mcpGrant: { findMany: mocks.grantFindMany },
    userOrganization: { findMany: mocks.membershipFindMany },
  },
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import {
  listLiveMcpGrants,
  revokeCompromisedMcpGrant,
  revokeMcpGrant,
  revokeReplayedMcpCredentialFamily,
} from "./grants";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tx.mcpGrant.findFirst.mockResolvedValue({
    id: "grant-1",
    orgId: "org-1",
    clientId: "client-1",
  });
  mocks.tx.mcpGrant.findUnique.mockResolvedValue({
    id: "grant-1",
    userId: "user-1",
    orgId: "org-1",
    clientId: "client-1",
    revokedAt: null,
  });
  mocks.tx.mcpGrant.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.oauthAccessToken.deleteMany.mockResolvedValue({ count: 2 });
  mocks.tx.mcpAuthorizationCode.deleteMany.mockResolvedValue({ count: 1 });
  mocks.tx.oauthConsent.deleteMany.mockResolvedValue({ count: 1 });
  mocks.membershipFindMany.mockResolvedValue([
    { id: "membership-1", orgId: "org_default", role: "owner" },
  ]);
});

describe("revokeMcpGrant", () => {
  it("scopes revocation to the session user and performs all three writes", async () => {
    const result = await revokeMcpGrant("user-1", "grant-1");
    expect(result).toMatchObject({
      id: "grant-1",
      orgId: "org-1",
      clientId: "client-1",
    });
    expect(mocks.tx.mcpGrant.updateMany).toHaveBeenCalledWith({
      where: { id: "grant-1", userId: "user-1", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(mocks.tx.oauthAccessToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1" },
    });
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1" },
    });
    expect(mocks.tx.mcpAuthorizationCode.deleteMany).toHaveBeenCalledWith({
      where: { mcpGrantId: "grant-1" },
    });
  });

  it("does nothing when the grant is absent or belongs to another user", async () => {
    mocks.tx.mcpGrant.findFirst.mockResolvedValue(null);
    await expect(revokeMcpGrant("user-2", "grant-1")).resolves.toBeNull();
    expect(mocks.tx.mcpGrant.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.oauthAccessToken.deleteMany).not.toHaveBeenCalled();
  });

  it("does not claim success after losing a concurrent revoke race", async () => {
    mocks.tx.mcpGrant.updateMany.mockResolvedValue({ count: 0 });
    mocks.tx.mcpGrant.findFirst
      .mockResolvedValueOnce({ id: "grant-1", orgId: "org-1", clientId: "client-1" })
      .mockResolvedValueOnce(null);
    await expect(revokeMcpGrant("user-1", "grant-1")).resolves.toBeNull();
    expect(mocks.tx.oauthAccessToken.deleteMany).not.toHaveBeenCalled();
  });

  it("is idempotent after a committed revoke or concurrent winner", async () => {
    const revokedAt = new Date();
    mocks.tx.mcpGrant.findFirst.mockResolvedValue({
      id: "grant-1", orgId: "org-1", clientId: "client-1", revokedAt,
    });
    await expect(revokeMcpGrant("user-1", "grant-1")).resolves.toMatchObject({
      revokedAt, alreadyRevoked: true,
    });
    expect(mocks.tx.mcpGrant.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.oauthAccessToken.deleteMany).toHaveBeenCalledWith({
      where: { mcpGrantId: "grant-1" },
    });
    expect(mocks.tx.mcpAuthorizationCode.deleteMany).toHaveBeenCalledWith({
      where: { mcpGrantId: "grant-1" },
    });
    expect(mocks.tx.oauthConsent.deleteMany).not.toHaveBeenCalled();
  });
});

describe("listLiveMcpGrants destination sourcing", () => {
  function row(overrides: Record<string, unknown> = {}) {
    return {
      id: "grant-1",
      clientId: "client-1",
      clientName: "Claude",
      orgId: "org_default",
      org: { name: "JKX Logistics LLC" },
      createdAt: new Date("2026-08-01T02:58:06.000Z"),
      lastUsedAt: null,
      authorizationCodes: [{ redirectUri: "https://claude.ai/api/mcp/auth_callback" }],
      ...overrides,
    };
  }

  it("returns where this grant's codes were actually sent", async () => {
    mocks.grantFindMany.mockResolvedValue([row()]);
    const [grant] = await listLiveMcpGrants("user-1");
    expect(grant.redirectUris).toEqual(["https://claude.ai/api/mcp/auth_callback"]);
  });

  it("returns the live organization membership and role that bound the grant", async () => {
    mocks.grantFindMany.mockResolvedValue([row()]);
    const [grant] = await listLiveMcpGrants("user-1");
    expect(grant).toMatchObject({
      orgId: "org_default",
      membershipId: "membership-1",
      role: "owner",
    });
    expect(mocks.membershipFindMany).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        orgId: { in: ["org_default"] },
        status: "active",
      },
      select: { id: true, orgId: true, role: true },
    });
  });

  it("shows an inactive or removed membership as unavailable", async () => {
    mocks.grantFindMany.mockResolvedValue([row()]);
    mocks.membershipFindMany.mockResolvedValue([]);
    const [grant] = await listLiveMcpGrants("user-1");
    expect(grant).toMatchObject({ membershipId: null, role: null });
  });

  it("returns EVERY distinct destination, not just the newest binding", async () => {
    // Re-consent REUSES a live grant without deleting its prior access tokens,
    // and a client may register up to ten redirect URIs — so one grant can hold
    // codes bound to several origins, each with a still-refreshable token
    // generation behind it. Truncating to the newest would hide exactly the
    // destination an owner opened this screen to find.
    mocks.grantFindMany.mockResolvedValue([
      row({
        authorizationCodes: [
          { redirectUri: "https://claude.ai/api/mcp/auth_callback" },
          { redirectUri: "https://evil.example/cb" },
          { redirectUri: "https://claude.ai/api/mcp/auth_callback" },
        ],
      }),
    ]);
    const [grant] = await listLiveMcpGrants("user-1");
    expect(grant.redirectUris).toEqual([
      "https://claude.ai/api/mcp/auth_callback",
      "https://evil.example/cb",
    ]);
  });

  it("reads the destination from recorded code evidence, newest first", async () => {
    // Guards the sourcing decision itself. Dropping this relation select is a
    // silent regression: every connector would render "Unknown" while the
    // component tests, which take redirectUri as a prop, all still pass.
    mocks.grantFindMany.mockResolvedValue([row()]);
    await listLiveMcpGrants("user-1");
    const args = mocks.grantFindMany.mock.calls[0][0];
    expect(args.where).toEqual({ userId: "user-1", revokedAt: null });
    expect(args.select.authorizationCodes).toEqual({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      // Bounded, but NOT 1 — see the sibling test above. A regression to take:1
      // would under-report a re-consented grant's other live destinations.
      take: 25,
      select: { redirectUri: true },
    });
    expect(args.select.authorizationCodes.take).toBeGreaterThan(1);
  });

  it("never sources the destination from the client's re-registerable redirect URLs", async () => {
    // OauthApplication.redirectUrls is the client's own current claim and can
    // be re-registered after the fact — exactly what would launder a grant the
    // owner is inspecting. The code binding is evidence; that claim is not.
    mocks.grantFindMany.mockResolvedValue([row()]);
    await listLiveMcpGrants("user-1");
    const args = mocks.grantFindMany.mock.calls[0][0];
    expect(JSON.stringify(args.select)).not.toContain("redirectUrls");
    expect(args.select.oauthApplication).toBeUndefined();
  });

  it("reports an unknown destination as an empty array rather than omitting the field", async () => {
    // The settings list must render a warning, never a blank row, so the
    // absence has to arrive as an explicit empty list.
    mocks.grantFindMany.mockResolvedValue([row({ authorizationCodes: [] })]);
    const [grant] = await listLiveMcpGrants("user-1");
    expect(grant.redirectUris).toEqual([]);
    expect("redirectUris" in grant).toBe(true);
  });
});

describe("listLiveMcpGrants capability disclosure (F6 / C-18 parity)", () => {
  function row(overrides: Record<string, unknown> = {}) {
    return {
      id: "grant-1",
      clientId: "client-1",
      clientName: "Claude",
      orgId: "org_default",
      org: { name: "JKX Logistics LLC" },
      createdAt: new Date("2026-08-01T02:58:06.000Z"),
      lastUsedAt: null,
      capabilities: ["read"],
      authorizationCodes: [],
      ...overrides,
    };
  }

  it("selects the capabilities column", async () => {
    mocks.grantFindMany.mockResolvedValue([row()]);
    await listLiveMcpGrants("user-1");
    const args = mocks.grantFindMany.mock.calls[0][0];
    expect(args.select.capabilities).toBe(true);
  });

  it("passes a write-capable grant's effective capabilities through", async () => {
    mocks.grantFindMany.mockResolvedValue([row({ capabilities: ["read", "write"] })]);
    const [grant] = await listLiveMcpGrants("user-1");
    expect(grant.capabilities).toEqual(["read", "propose", "write"]);
  });

  it("defaults a pre-migration/corrupted row to read-only, never omitting the field", async () => {
    mocks.grantFindMany.mockResolvedValue([
      row({ capabilities: null }),
      row({ id: "grant-2", capabilities: ["admin"] }),
    ]);
    const [readOnlyRow, corruptedRow] = await listLiveMcpGrants("user-1");
    expect(readOnlyRow.capabilities).toEqual(["read"]);
    expect(corruptedRow.capabilities).toEqual(["read"]);
  });
});

describe("revokeCompromisedMcpGrant", () => {
  it("revokes the exact replayed generation and deletes its token family", async () => {
    await expect(revokeCompromisedMcpGrant("grant-1")).resolves.toMatchObject({
      id: "grant-1",
      newlyRevoked: true,
    });
    expect(mocks.tx.oauthAccessToken.deleteMany).toHaveBeenCalledWith({
      where: { mcpGrantId: "grant-1" },
    });
    expect(mocks.tx.mcpAuthorizationCode.deleteMany).toHaveBeenCalledWith({
      where: { mcpGrantId: "grant-1" },
    });
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1" },
    });
  });

  it("reports refresh replay only for the transaction that revokes the family", async () => {
    await revokeReplayedMcpCredentialFamily("grant-1", "refresh-token");
    expect(mocks.captureError).toHaveBeenCalledOnce();
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), {
      scope: "better-auth.mcp.refresh-token-replay",
      extra: { grantId: "grant-1", kind: "refresh-token" },
    });

    mocks.tx.mcpGrant.findUnique.mockResolvedValue({
      id: "grant-1",
      userId: "user-1",
      orgId: "org-1",
      clientId: "client-1",
      revokedAt: new Date(),
    });
    mocks.tx.mcpGrant.updateMany.mockResolvedValue({ count: 0 });
    await revokeReplayedMcpCredentialFamily("grant-1", "refresh-token");
    expect(mocks.captureError).toHaveBeenCalledOnce();
  });
});
