import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    mcpGrant: {
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
    },
    mcpAuthorizationCode: { create: vi.fn(), deleteMany: vi.fn() },
    oauthAccessToken: { deleteMany: vi.fn() },
    oauthApplication: { findUnique: vi.fn() },
    oauthConsent: { create: vi.fn(), deleteMany: vi.fn() },
    verification: { updateMany: vi.fn(), deleteMany: vi.fn() },
  };
  return {
    verificationFindFirst: vi.fn(),
    applicationFindUnique: vi.fn(),
    membershipsFindMany: vi.fn(),
    transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    captureError: vi.fn(),
    logActionCritical: vi.fn(),
    tx,
  };
});

vi.mock("@/lib/db", () => ({
  default: {
    verification: { findFirst: mocks.verificationFindFirst },
    oauthApplication: { findUnique: mocks.applicationFindUnique },
    userOrganization: { findMany: mocks.membershipsFindMany },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/audit-critical", () => ({
  logActionCritical: mocks.logActionCritical,
}));

import {
  acceptMcpConsent,
  denyMcpConsent,
  getMcpConsentContext,
  McpConsentError,
} from "./consent";

const PKCE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

function verification(overrides: Record<string, unknown> = {}) {
  return {
    value: JSON.stringify({
      clientId: "client-1",
      redirectURI: "https://client.example/cb",
      scope: ["offline_access"],
      userId: "user-1",
      requireConsent: true,
      state: "state-1",
      codeChallenge: PKCE_CHALLENGE,
      codeChallengeMethod: "S256",
      ...overrides,
    }),
    id: "verification-1",
  };
}

function acceptConsent(
  overrides: Partial<Parameters<typeof acceptMcpConsent>[0]> = {}
) {
  return acceptMcpConsent({
    userId: "user-1",
    consentCode: "code-1",
    clientId: "client-1",
    orgId: "org-1",
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verificationFindFirst.mockResolvedValue(verification());
  mocks.applicationFindUnique.mockResolvedValue({ name: "Untrusted client name" });
  mocks.membershipsFindMany.mockResolvedValue([
    { orgId: "org-1", role: "accountant", org: { name: "Acme Transport" } },
  ]);
  mocks.tx.$queryRaw.mockResolvedValue([
    { id: "membership-1", role: "accountant", email: "accountant@example.com" },
  ]);
  mocks.tx.$executeRaw.mockResolvedValue(1);
  mocks.logActionCritical.mockResolvedValue(undefined);
  mocks.tx.mcpGrant.findFirst.mockResolvedValue(null);
  mocks.tx.mcpGrant.create.mockResolvedValue({ id: "grant-1" });
  mocks.tx.mcpGrant.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.oauthAccessToken.deleteMany.mockResolvedValue({ count: 0 });
  mocks.tx.mcpAuthorizationCode.deleteMany.mockResolvedValue({ count: 0 });
  mocks.tx.oauthApplication.findUnique.mockResolvedValue({
    name: "Untrusted client name",
    disabled: false,
  });
  mocks.tx.oauthConsent.create.mockResolvedValue({ id: "consent-1" });
  mocks.tx.oauthConsent.deleteMany.mockResolvedValue({ count: 0 });
  mocks.tx.mcpAuthorizationCode.create.mockResolvedValue({ id: "code-binding-1" });
  mocks.tx.verification.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.verification.deleteMany.mockResolvedValue({ count: 1 });
});

describe("MCP consent binding", () => {
  it("derives client and scopes from the verification, not posted display data", async () => {
    const context = await getMcpConsentContext("user-1", "code-1", "client-1");
    expect(context).toEqual({
      clientId: "client-1",
      clientName: "Untrusted client name",
      // Surfaced so the only human gate can see where the code will be sent.
      redirectUri: "https://client.example/cb",
      scopes: ["offline_access"],
      organizations: [
        { id: "org-1", name: "Acme Transport", role: "accountant" },
      ],
    });
  });

  it("rejects a consent code belonging to another user", async () => {
    mocks.verificationFindFirst.mockResolvedValue(verification({ userId: "user-2" }));
    await expect(
      getMcpConsentContext("user-1", "code-1", "client-1")
    ).rejects.toMatchObject({ status: 403 });
  });

  it.each([
    [null, 404],
    [{ value: "not-json" }, 403],
    [verification({ requireConsent: false }), 403],
    [verification({ clientId: "client-2" }), 403],
  ])("fails closed for invalid verification state", async (row, status) => {
    mocks.verificationFindFirst.mockResolvedValue(row);
    await expect(
      getMcpConsentContext("user-1", "code-1", "client-1")
    ).rejects.toMatchObject({ status });
  });

  it("validates the posted org against active memberships server-side", async () => {
    await expect(
      acceptMcpConsent({
        userId: "user-1",
        consentCode: "code-1",
        clientId: "client-1",
        orgId: "org-attacker",
      })
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("creates one live grant for the selected active org", async () => {
    const result = await acceptConsent();
    expect(result.grantId).toBe("grant-1");
    const redirect = new URL(result.redirectURI);
    const authorizationCode = redirect.searchParams.get("code");
    expect(authorizationCode).toHaveLength(32);
    expect(authorizationCode).not.toBe("code-1");
    expect(redirect.searchParams.get("state")).toBe("state-1");
    expect(mocks.tx.mcpGrant.create).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        orgId: "org-1",
        clientId: "client-1",
        clientName: "Untrusted client name",
        capabilities: ["read"],
      },
      select: { id: true },
    });
    expect(mocks.tx.verification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "verification-1" }),
        data: expect.objectContaining({
          identifier: authorizationCode,
          value: expect.stringContaining('"requireConsent":false'),
          expiresAt: expect.any(Date),
        }),
      })
    );
    const taggedValue = JSON.parse(
      mocks.tx.verification.updateMany.mock.calls[0]?.[0].data.value
    );
    expect(taggedValue).toMatchObject({
      codeChallenge: PKCE_CHALLENGE,
      codeChallengeMethod: "S256",
      mcpGrantId: "grant-1",
    });
    expect(mocks.tx.mcpAuthorizationCode.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        codeHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        mcpGrantId: "grant-1",
        clientId: "client-1",
        redirectUri: "https://client.example/cb",
        codeChallenge: PKCE_CHALLENGE,
        codeChallengeMethod: "S256",
        expiresAt: expect.any(Date),
      }),
    });
    expect(mocks.tx.oauthConsent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientId: "client-1",
        userId: "user-1",
        scopes: "offline_access",
        consentGiven: true,
      }),
    });
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1" },
    });
    expect(mocks.logActionCritical).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        email: "accountant@example.com",
        orgId: "org-1",
        role: "accountant",
      }),
      expect.objectContaining({
        action: "mcp.grant.consent.accept",
        entityType: "McpGrant",
        entityId: "grant-1",
        changes: {
          after: {
            accessLevel: "view",
            capabilities: ["read"],
            disposition: "created",
          },
        },
      }),
      mocks.tx
    );
    const auditPayload = JSON.stringify(mocks.logActionCritical.mock.calls[0]?.[1]);
    expect(auditPayload).not.toContain("code-1");
    expect(auditPayload).not.toContain(PKCE_CHALLENGE);
    expect(auditPayload).not.toContain("client.example");
    expect(auditPayload).not.toContain("state-1");
  });

  it("fails closed when the consent receipt cannot be persisted", async () => {
    mocks.logActionCritical.mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(
      acceptConsent()
    ).rejects.toThrow("audit unavailable");
    expect(mocks.tx.mcpGrant.create).toHaveBeenCalled();
    expect(mocks.tx.mcpAuthorizationCode.create).toHaveBeenCalled();
    expect(mocks.tx.oauthConsent.create).toHaveBeenCalled();
  });

  it("locks and rechecks the active membership before writing", async () => {
    mocks.tx.$queryRaw.mockResolvedValue([]);
    await expect(
      acceptConsent()
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.tx.mcpGrant.create).not.toHaveBeenCalled();
  });

  it("rechecks that the OAuth client is still enabled before writing", async () => {
    mocks.tx.oauthApplication.findUnique.mockResolvedValue({
      name: "Untrusted client name",
      disabled: true,
    });
    await expect(
      acceptConsent()
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.tx.mcpGrant.create).not.toHaveBeenCalled();
  });

  it("fails closed if the consent verification is consumed concurrently", async () => {
    mocks.tx.verification.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      acceptConsent()
    ).rejects.toMatchObject({ status: 409 });
  });

  it("keeps grant, code activation, and OAuth consent in one transaction", async () => {
    mocks.tx.oauthConsent.create.mockRejectedValue(new Error("consent insert failed"));
    await expect(
      acceptConsent()
    ).rejects.toThrow("consent insert failed");
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.tx.mcpGrant.create).toHaveBeenCalled();
    expect(mocks.tx.verification.updateMany).toHaveBeenCalled();
    expect(mocks.tx.mcpAuthorizationCode.create).toHaveBeenCalled();
    expect(mocks.tx.oauthConsent.create).toHaveBeenCalled();
  });

  it("maps Neon raw unique violations to a stable consent conflict", async () => {
    mocks.tx.mcpGrant.create.mockRejectedValue({
      code: "23505",
      message: "duplicate key value violates unique constraint",
    });
    await expect(
      acceptConsent()
    ).rejects.toMatchObject({ status: 409 });
  });

  it("denies with one well-formed redirect and preserves empty OAuth state", async () => {
    mocks.verificationFindFirst.mockResolvedValue(
      verification({
        redirectURI: "https://client.example/cb?tenant=acme",
        state: "",
      })
    );
    const result = await denyMcpConsent({
      userId: "user-1",
      consentCode: "code-1",
      clientId: "client-1",
    });
    const redirect = new URL(result.redirectURI);
    expect(redirect.searchParams.get("tenant")).toBe("acme");
    expect(redirect.searchParams.get("error")).toBe("access_denied");
    expect(redirect.searchParams.get("state")).toBe("");
    expect(redirect.toString()).not.toContain("?tenant=acme?error=");
    expect(mocks.tx.verification.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "verification-1" }),
      })
    );
  });

  it("is retry-safe for the same org but refuses an in-place org switch", async () => {
    mocks.tx.$queryRaw
      .mockResolvedValueOnce([{ id: "membership-1", role: "accountant", email: "accountant@example.com" }])
      .mockResolvedValueOnce([{ id: "grant-1", orgId: "org-1" }])
      .mockResolvedValueOnce([{ id: "membership-1", role: "accountant", email: "accountant@example.com" }])
      .mockResolvedValueOnce([{ id: "grant-1", orgId: "org-2" }]);
    mocks.tx.mcpGrant.findFirst.mockResolvedValueOnce({ id: "grant-1", orgId: "org-1" });
    await expect(
      acceptConsent()
    ).resolves.toMatchObject({ grantId: "grant-1" });
    expect(mocks.tx.mcpGrant.create).not.toHaveBeenCalled();

    mocks.tx.mcpGrant.findFirst.mockResolvedValueOnce({ id: "grant-1", orgId: "org-2" });
    await expect(
      acceptConsent()
    ).rejects.toBeInstanceOf(McpConsentError);
  });

  it("refuses to bind a code when revoke wins before the grant lock", async () => {
    mocks.tx.mcpGrant.findFirst.mockResolvedValue({
      id: "grant-1",
      orgId: "org-1",
    });
    mocks.tx.$queryRaw
      .mockResolvedValueOnce([{ id: "membership-1", role: "accountant", email: "accountant@example.com" }])
      .mockResolvedValueOnce([]);

    await expect(
      acceptConsent()
    ).rejects.toMatchObject({ status: 409 });
    expect(mocks.tx.verification.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.mcpAuthorizationCode.create).not.toHaveBeenCalled();
    expect(mocks.tx.oauthConsent.create).not.toHaveBeenCalled();
  });

  describe("write-capability re-consent (plan §14 rule 13)", () => {
    it("reuses the live grant when the requested scope EXACTLY matches what is already held", async () => {
      // Default `verification()` scope is read-only; the live grant is also
      // read-only. This is the one case reuse is allowed: no capability
      // difference in either direction.
      mocks.tx.mcpGrant.findFirst.mockResolvedValueOnce({
        id: "grant-1",
        orgId: "org-1",
        capabilities: ["read"],
      });
      mocks.tx.$queryRaw
        .mockResolvedValueOnce([{ id: "membership-1", role: "accountant", email: "accountant@example.com" }])
        .mockResolvedValueOnce([
          { id: "grant-1", orgId: "org-1", capabilities: ["read"] },
        ]);

      await expect(
        acceptConsent()
      ).resolves.toMatchObject({ grantId: "grant-1" });
      expect(mocks.tx.mcpGrant.create).not.toHaveBeenCalled();
      expect(mocks.tx.mcpGrant.updateMany).not.toHaveBeenCalled();
    });

    it("supersedes a live write-capable grant when reconnecting through a NARROWER (read-only) consent screen", async () => {
      // The consent screen this transaction is completing promised read-only
      // access (default `verification()` scope). Reuse must NOT leave a
      // write-capable grant alive under that promise: a subset check would
      // wrongly reuse it (requested read ⊆ existing read+write), which is
      // exactly the bug this test guards against.
      mocks.tx.mcpGrant.findFirst.mockResolvedValueOnce({
        id: "grant-1",
        orgId: "org-1",
        capabilities: ["read", "write"],
      });
      mocks.tx.$queryRaw
        .mockResolvedValueOnce([{ id: "membership-1", role: "accountant", email: "accountant@example.com" }])
        .mockResolvedValueOnce([
          { id: "grant-1", orgId: "org-1", capabilities: ["read", "write"] },
        ]);
      mocks.tx.mcpGrant.create.mockResolvedValueOnce({ id: "grant-2" });

      const result = await acceptConsent();

      // A NEW row, minted read-only — never the old write-capable one.
      expect(result.grantId).toBe("grant-2");
      expect(mocks.tx.mcpGrant.create).toHaveBeenCalledWith({
        data: {
          userId: "user-1",
          orgId: "org-1",
          clientId: "client-1",
          clientName: "Untrusted client name",
          capabilities: ["read"],
        },
        select: { id: true },
      });

      // The old write-capable row is killed: revoked and its tokens deleted.
      expect(mocks.tx.mcpGrant.updateMany).toHaveBeenCalledWith({
        where: { id: "grant-1", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(mocks.tx.oauthAccessToken.deleteMany).toHaveBeenCalledWith({
        where: { mcpGrantId: "grant-1" },
      });
      expect(mocks.tx.mcpAuthorizationCode.deleteMany).toHaveBeenCalledWith({
        where: { mcpGrantId: "grant-1" },
      });
    });

    it("narrows a connector's write request to View only in both the grant and issued OAuth scope", async () => {
      mocks.verificationFindFirst.mockResolvedValue(
        verification({ scope: ["offline_access", "write"] })
      );

      await acceptMcpConsent({
        userId: "user-1",
        consentCode: "code-1",
        clientId: "client-1",
        orgId: "org-1",
        accessLevel: "view",
      });

      expect(mocks.tx.mcpGrant.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ capabilities: ["read"] }),
        select: { id: true },
      });
      const taggedValue = JSON.parse(
        mocks.tx.verification.updateMany.mock.calls[0]?.[0].data.value
      );
      expect(taggedValue.scope).toEqual(["offline_access"]);
      expect(mocks.tx.oauthConsent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ scopes: "offline_access" }),
      });
    });

    it("mints a proposal-only grant without operational write authority", async () => {
      mocks.verificationFindFirst.mockResolvedValue(
        verification({ scope: ["offline_access", "write"] })
      );

      await acceptMcpConsent({
        userId: "user-1",
        consentCode: "code-1",
        clientId: "client-1",
        orgId: "org-1",
        accessLevel: "propose",
      });

      expect(mocks.tx.mcpGrant.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ capabilities: ["read", "propose"] }),
        select: { id: true },
      });
      const taggedValue = JSON.parse(
        mocks.tx.verification.updateMany.mock.calls[0]?.[0].data.value
      );
      expect(taggedValue.scope).toEqual(["offline_access", "write"]);
    });

    it("rejects a forged proposal level when the client requested read-only access", async () => {
      await expect(
        acceptMcpConsent({
          userId: "user-1",
          consentCode: "code-1",
          clientId: "client-1",
          orgId: "org-1",
          accessLevel: "propose",
        })
      ).rejects.toMatchObject({ status: 403 });
      expect(mocks.tx.mcpGrant.create).not.toHaveBeenCalled();
      expect(mocks.tx.verification.updateMany).not.toHaveBeenCalled();
    });

    it("mints a NEW grant when re-consent asks for write beyond an existing read-only grant, and never rewrites the old row's capabilities", async () => {
      mocks.verificationFindFirst.mockResolvedValue(
        verification({ scope: ["offline_access", "write"] })
      );
      mocks.tx.mcpGrant.findFirst.mockResolvedValueOnce({
        id: "grant-1",
        orgId: "org-1",
        capabilities: ["read"],
      });
      mocks.tx.$queryRaw
        .mockResolvedValueOnce([{ id: "membership-1", role: "accountant", email: "accountant@example.com" }])
        .mockResolvedValueOnce([
          { id: "grant-1", orgId: "org-1", capabilities: ["read"] },
        ]);
      mocks.tx.mcpGrant.create.mockResolvedValueOnce({ id: "grant-2" });

      const result = await acceptMcpConsent({
        userId: "user-1",
        consentCode: "code-1",
        clientId: "client-1",
        orgId: "org-1",
        accessLevel: "operate",
      });

      // A NEW row, not the old one.
      expect(result.grantId).toBe("grant-2");
      expect(mocks.tx.mcpGrant.create).toHaveBeenCalledWith({
        data: {
          userId: "user-1",
          orgId: "org-1",
          clientId: "client-1",
          clientName: "Untrusted client name",
          capabilities: ["read", "propose", "write"],
        },
        select: { id: true },
      });

      // The old row is superseded (revoked), but there is no code path that
      // ever writes its `capabilities` — the only mutation touching grant-1
      // is the revoke, and its `data` carries nothing but `revokedAt`.
      expect(mocks.tx.mcpGrant.updateMany).toHaveBeenCalledTimes(1);
      expect(mocks.tx.mcpGrant.updateMany).toHaveBeenCalledWith({
        where: { id: "grant-1", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      const updateManyCall = mocks.tx.mcpGrant.updateMany.mock.calls[0]?.[0];
      expect(Object.keys(updateManyCall.data)).toEqual(["revokedAt"]);
      expect(mocks.tx.oauthAccessToken.deleteMany).toHaveBeenCalledWith({
        where: { mcpGrantId: "grant-1" },
      });
      expect(mocks.tx.mcpAuthorizationCode.deleteMany).toHaveBeenCalledWith({
        where: { mcpGrantId: "grant-1" },
      });
      // The fresh authorization code and consent bind to the NEW grant.
      expect(mocks.tx.mcpAuthorizationCode.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ mcpGrantId: "grant-2" }),
        })
      );
    });

    it("still refuses an org switch when the capability-insufficient grant belongs to another org", async () => {
      mocks.verificationFindFirst.mockResolvedValue(
        verification({ scope: ["offline_access", "write"] })
      );
      mocks.tx.mcpGrant.findFirst.mockResolvedValueOnce({
        id: "grant-1",
        orgId: "org-2",
        capabilities: ["read"],
      });
      mocks.tx.$queryRaw
        .mockResolvedValueOnce([{ id: "membership-1", role: "accountant", email: "accountant@example.com" }])
        .mockResolvedValueOnce([
          { id: "grant-1", orgId: "org-2", capabilities: ["read"] },
        ]);

      await expect(
        acceptMcpConsent({
          userId: "user-1",
          consentCode: "code-1",
          clientId: "client-1",
          orgId: "org-1",
          accessLevel: "operate",
        })
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.tx.mcpGrant.create).not.toHaveBeenCalled();
      expect(mocks.tx.mcpGrant.updateMany).not.toHaveBeenCalled();
    });

    it("rejects a scope value outside the offline_access/write vocabulary", async () => {
      mocks.verificationFindFirst.mockResolvedValue(
        verification({ scope: ["offline_access", "delete"] })
      );
      await expect(
        getMcpConsentContext("user-1", "code-1", "client-1")
      ).rejects.toMatchObject({ status: 403 });
    });
  });
});
