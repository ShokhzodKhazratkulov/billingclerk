import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    organization: { create: vi.fn() },
    graphSchedule: { findUnique: vi.fn(), upsert: vi.fn() },
    driver: { findUnique: vi.fn() },
    userOrganization: { upsert: vi.fn() },
    invitation: { updateMany: vi.fn() },
  };
  return {
    tx,
    inviteFindFirst: vi.fn(),
    inviteFindUnique: vi.fn(),
    membershipFindUnique: vi.fn(),
    transaction: vi.fn(async (callback: (value: typeof tx) => unknown) =>
      callback(tx)
    ),
  };
});

vi.mock("better-auth", () => ({ betterAuth: vi.fn(() => ({})) }));
vi.mock("better-auth/adapters/prisma", () => ({ prismaAdapter: vi.fn(() => ({})) }));
vi.mock("@better-auth/expo", () => ({ expo: vi.fn(() => ({})) }));
vi.mock("./db", () => ({
  default: {
    invitation: {
      findFirst: mocks.inviteFindFirst,
      findUnique: mocks.inviteFindUnique,
    },
    userOrganization: { findUnique: mocks.membershipFindUnique },
    $transaction: mocks.transaction,
  },
}));
vi.mock("./app-url", () => ({ appBaseUrl: () => "https://app.example.test" }));
vi.mock("./mcp/auth-plugin", () => ({ billingClerkMcp: () => ({}) }));
vi.mock("./mcp/authorize-hook", () => ({ protectMcpOAuthBoundary: vi.fn() }));
vi.mock("./mcp/grants", () => ({ revokeReplayedMcpCredentialFamily: vi.fn() }));
vi.mock("./mcp/token-generation", () => ({
  bindMcpTokenGeneration: (adapter: unknown) => adapter,
}));
vi.mock("./observe", () => ({ captureError: vi.fn() }));
vi.mock("./auth-trusted-origins", () => ({ authTrustedOrigins: () => [] }));

import {
  provisionFromInviteToken,
  provisionFromPendingInvite,
} from "./auth";

const driverInvite = {
  id: "invite-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
  newOrgName: null,
  acceptedAt: null,
  expiresAt: new Date("2026-09-01T00:00:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(new Date("2026-08-24T12:00:00.000Z"));
  mocks.tx.driver.findUnique.mockResolvedValue({ status: "Active" });
  mocks.tx.graphSchedule.findUnique.mockResolvedValue(null);
  mocks.tx.graphSchedule.upsert.mockResolvedValue({ id: "schedule-1" });
  mocks.tx.userOrganization.upsert.mockResolvedValue({ id: "membership-1" });
  mocks.tx.invitation.updateMany.mockResolvedValue({ count: 1 });
});

/**
 * Driver is RLS-governed (deny-by-default on the app.current_org GUC). The
 * provisioning tx runs from better-auth's hooks with no request-scoped withOrg,
 * so it must bind the GUC on the SAME tx BEFORE the Driver read — otherwise
 * rls_app sees 0 rows and every driver signup fails closed (D-2026-0903-1).
 * Asserts both the bound value and the ordering, since a bind that lands after
 * the read is exactly as broken as no bind at all.
 */
function expectTenantGucBoundBefore(
  read: { mock: { invocationCallOrder: number[] } },
  orgId: string
) {
  const bind = mocks.tx.$executeRaw;
  expect(bind).toHaveBeenCalledTimes(1);
  const [strings, value] = bind.mock.calls[0] as [TemplateStringsArray, unknown];
  expect(strings.join("?")).toContain("set_config('app.current_org', ?, true)");
  expect(value).toBe(orgId);
  expect(bind.mock.invocationCallOrder[0]).toBeLessThan(
    read.mock.invocationCallOrder[0]
  );
}

describe("explicit driver invitation provisioning", () => {
  it("binds the tenant GUC on the provisioning tx for a freshly created org", async () => {
    mocks.inviteFindFirst.mockResolvedValue({
      ...driverInvite,
      orgId: null,
      role: "owner",
      driverId: null,
      newOrgName: "New Carrier",
    });
    mocks.tx.organization.create.mockResolvedValue({ id: "org-new" });

    await expect(
      provisionFromPendingInvite("user-1", driverInvite.email, "invite-1")
    ).resolves.toBe("org-new");

    expectTenantGucBoundBefore(mocks.tx.userOrganization.upsert, "org-new");
    expect(mocks.tx.graphSchedule.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.graphSchedule.findUnique.mock.invocationCallOrder[0]
    );
    expect(mocks.tx.driver.findUnique).not.toHaveBeenCalled();
  });

  it("binds the membership to the exact same-org active Driver", async () => {
    mocks.inviteFindFirst.mockResolvedValue(driverInvite);

    await expect(
      provisionFromPendingInvite(
        "user-1",
        "DRIVER@example.com",
        "invite-1"
      )
    ).resolves.toBe("org-1");

    expect(mocks.tx.driver.findUnique).toHaveBeenCalledWith({
      where: { orgId_id: { orgId: "org-1", id: "driver-1" } },
      select: { status: true },
    });
    expectTenantGucBoundBefore(mocks.tx.driver.findUnique, "org-1");
    expect(mocks.tx.graphSchedule.upsert).not.toHaveBeenCalled();
    expect(mocks.tx.userOrganization.upsert).toHaveBeenCalledWith({
      where: { userId_orgId: { userId: "user-1", orgId: "org-1" } },
      create: {
        userId: "user-1",
        orgId: "org-1",
        role: "driver",
        driverId: "driver-1",
      },
      update: { role: "driver", driverId: "driver-1", status: "active" },
    });
  });

  it("fails closed for a missing, inactive, or cross-tenant Driver link", async () => {
    mocks.inviteFindFirst.mockResolvedValue({ ...driverInvite, driverId: null });
    await expect(
      provisionFromPendingInvite("user-1", driverInvite.email, "invite-1")
    ).rejects.toThrow("missing its explicit driver link");
    expect(mocks.tx.userOrganization.upsert).not.toHaveBeenCalled();

    mocks.inviteFindFirst.mockResolvedValue(driverInvite);
    mocks.tx.driver.findUnique.mockResolvedValue(null);
    await expect(
      provisionFromPendingInvite("user-1", driverInvite.email, "invite-1")
    ).rejects.toThrow("no longer targets an active driver");
    expect(mocks.tx.userOrganization.upsert).not.toHaveBeenCalled();
  });

  it("never accepts a tokened cross-org invite through email-only self-heal", async () => {
    mocks.inviteFindFirst.mockResolvedValue(null);

    await expect(
      provisionFromPendingInvite("user-1", driverInvite.email)
    ).resolves.toBeNull();
    expect(mocks.inviteFindFirst).toHaveBeenCalledWith({
      where: {
        email: "driver@example.com",
        acceptedAt: null,
        token: null,
      },
      orderBy: { createdAt: "asc" },
    });
  });

  it("requires token ownership and replays an already accepted membership safely", async () => {
    mocks.inviteFindUnique.mockResolvedValue({
      ...driverInvite,
      acceptedAt: new Date("2026-08-24T11:00:00.000Z"),
    });
    mocks.membershipFindUnique.mockResolvedValue({ status: "active" });

    await expect(
      provisionFromInviteToken("user-1", driverInvite.email, "token-1")
    ).resolves.toBe("org-1");
    await expect(
      provisionFromInviteToken("user-1", "other@example.com", "token-1")
    ).resolves.toBeNull();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
