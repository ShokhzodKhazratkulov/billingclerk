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
    transaction: vi.fn(
      async (callback: (client: typeof tx) => unknown) => callback(tx)
    ),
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
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/audit-critical", () => ({
  logActionCritical: mocks.logActionCritical,
}));

import { acceptMcpConsent } from "./consent";

const PKCE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

function verification(scope: string[]) {
  return {
    id: "verification-1",
    value: JSON.stringify({
      clientId: "client-1",
      redirectURI: "https://client.example/cb",
      scope,
      userId: "user-1",
      requireConsent: true,
      state: "state-1",
      codeChallenge: PKCE_CHALLENGE,
      codeChallengeMethod: "S256",
    }),
  };
}

function acceptFull(fullAccessAcknowledged?: boolean) {
  return acceptMcpConsent({
    userId: "user-1",
    consentCode: "code-1",
    clientId: "client-1",
    orgId: "org-1",
    accessLevel: "full",
    ...(fullAccessAcknowledged === undefined
      ? {}
      : { fullAccessAcknowledged }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verificationFindFirst.mockResolvedValue(
    verification(["offline_access", "write"])
  );
  mocks.applicationFindUnique.mockResolvedValue({ name: "Connector" });
  mocks.membershipsFindMany.mockResolvedValue([
    { orgId: "org-1", role: "owner", org: { name: "Acme Transport" } },
  ]);
  mocks.tx.$queryRaw.mockResolvedValue([
    { id: "membership-1", role: "owner", email: "owner@example.com" },
  ]);
  mocks.tx.$executeRaw.mockResolvedValue(1);
  mocks.tx.mcpGrant.findFirst.mockResolvedValue(null);
  mocks.tx.mcpGrant.create.mockResolvedValue({ id: "grant-1" });
  mocks.tx.oauthApplication.findUnique.mockResolvedValue({
    name: "Connector",
    disabled: false,
  });
  mocks.tx.verification.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.mcpAuthorizationCode.create.mockResolvedValue({ id: "binding-1" });
  mocks.tx.oauthConsent.deleteMany.mockResolvedValue({ count: 0 });
  mocks.tx.oauthConsent.create.mockResolvedValue({ id: "consent-1" });
  mocks.logActionCritical.mockResolvedValue(undefined);
});

describe("MCP Full access consent", () => {
  it("refuses Full access unless its separate warning was acknowledged", async () => {
    await expect(acceptFull()).rejects.toMatchObject({ status: 403 });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.tx.mcpGrant.create).not.toHaveBeenCalled();
  });

  it("mints and audits the versioned capability after acknowledgement", async () => {
    await acceptFull(true);

    const capabilities = [
      "read",
      "propose",
      "write",
      "full_inbox_v1",
    ];
    expect(mocks.tx.mcpGrant.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ capabilities }),
      select: { id: true },
    });
    expect(mocks.logActionCritical).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        changes: {
          after: {
            accessLevel: "full",
            capabilities,
            fullAccessAcknowledged: true,
            disposition: "created",
          },
        },
      }),
      mocks.tx
    );
  });

  it("cannot forge Full access through a read-only OAuth request", async () => {
    mocks.verificationFindFirst.mockResolvedValue(
      verification(["offline_access"])
    );

    await expect(acceptFull(true)).rejects.toMatchObject({ status: 403 });
    expect(mocks.tx.mcpGrant.create).not.toHaveBeenCalled();
    expect(mocks.tx.verification.updateMany).not.toHaveBeenCalled();
  });
});
