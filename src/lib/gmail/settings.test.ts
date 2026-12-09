import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAccess: vi.fn(),
  membershipFindMany: vi.fn(),
  connectionFindFirst: vi.fn(),
  connectionUpdateMany: vi.fn(),
  grantDeleteMany: vi.fn(),
  grantCreateMany: vi.fn(),
}));

vi.mock("@/lib/gmail/access", async () => {
  const actual = await vi.importActual<typeof import("@/lib/gmail/access")>(
    "@/lib/gmail/access"
  );
  return {
    ...actual,
    requireGmailConnectionAccess: mocks.requireAccess,
  };
});

vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      userOrganization: { findMany: typeof mocks.membershipFindMany };
      gmailConnection: {
        findFirst: typeof mocks.connectionFindFirst;
        updateMany: typeof mocks.connectionUpdateMany;
      };
      gmailInboxGrant: {
        deleteMany: typeof mocks.grantDeleteMany;
        createMany: typeof mocks.grantCreateMany;
      };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({
      userOrganization: { findMany: mocks.membershipFindMany },
      gmailConnection: {
        findFirst: mocks.connectionFindFirst,
        updateMany: mocks.connectionUpdateMany,
      },
      gmailInboxGrant: {
        deleteMany: mocks.grantDeleteMany,
        createMany: mocks.grantCreateMany,
      },
    });
  },
}));

import type { OrgSession } from "@/lib/require-auth";
import {
  getGmailConnectionSettings,
  gmailSettingsPatchSchema,
  sanitizeGmailSignature,
  updateGmailConnectionSettings,
  type GmailSettingsPatch,
} from "@/lib/gmail/settings";

const org: OrgSession = {
  orgId: "org-a",
  userId: "user-admin",
  email: "admin@test.example",
  role: "admin",
};

const basePreferences = {
  signatureOnNew: true,
  signatureOnReply: true,
  intakeMode: "AllExcept" as const,
  intakeLabelIds: [] as string[],
  sendConfirmationMode: "Never" as const,
  replyCcMode: "Never" as const,
};

const basePatch: GmailSettingsPatch = {
  settingsVersion: 1,
  accessMode: "Everyone",
  roleGrants: [],
  userGrants: [],
  signatureHtml: null,
  signatureEnabled: false,
  ...basePreferences,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: {
      id: "conn-a",
      orgId: "org-a",
      emailAddress: "dispatch@test.example",
      status: "Active",
      connectedByUserId: "user-owner",
      accessMode: "Everyone",
      settingsVersion: 1,
      signatureHtml: null,
      signatureText: null,
      signatureEnabled: false,
    },
  });
  mocks.membershipFindMany.mockResolvedValue([]);
  mocks.connectionUpdateMany.mockResolvedValue({ count: 1 });
  mocks.grantDeleteMany.mockResolvedValue({ count: 0 });
  mocks.grantCreateMany.mockResolvedValue({ count: 0 });
  mocks.connectionFindFirst.mockResolvedValue({
    id: "conn-a",
    emailAddress: "dispatch@test.example",
    accessMode: "Everyone",
    signatureHtml: null,
    signatureText: null,
    signatureEnabled: false,
    ...basePreferences,
    settingsVersion: 2,
    inboxGrants: [],
  });
});

it("does not offer legacy Driver or former-member grants when editing settings", async () => {
  mocks.connectionFindFirst.mockResolvedValueOnce({
    id: "conn-a", emailAddress: "dispatch@test.example", accessMode: "Roles",
    signatureHtml: null, signatureText: null, signatureEnabled: false,
    ...basePreferences, settingsVersion: 2,
    inboxGrants: [{ role: "driver", userId: null }, { role: "dispatcher", userId: null }, { role: null, userId: "former-member" }],
  });
  const result = await getGmailConnectionSettings(org, "conn-a");
  expect(result).toMatchObject({ ok: true, settings: { roleGrants: ["dispatcher"], userGrants: [] } });
  expect(gmailSettingsPatchSchema.safeParse({ ...basePatch, accessMode: "Roles", roleGrants: ["driver"] }).success).toBe(false);
});

describe("Gmail settings validation and signature boundary", () => {
  it("enforces grant shapes for every access mode", () => {
    expect(
      gmailSettingsPatchSchema.safeParse({
        ...basePatch,
        accessMode: "Roles",
      }).success
    ).toBe(false);
    expect(
      gmailSettingsPatchSchema.safeParse({
        ...basePatch,
        accessMode: "Users",
        userGrants: ["user-a"],
      }).success
    ).toBe(true);
    expect(
      gmailSettingsPatchSchema.safeParse({
        ...basePatch,
        accessMode: "Private",
        userGrants: ["user-a"],
      }).success
    ).toBe(false);
  });

  it("accepts Gmail category presets and rejects duplicate intake label IDs", () => {
    expect(
      gmailSettingsPatchSchema.safeParse({
        ...basePatch,
        intakeLabelIds: ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL"],
        sendConfirmationMode: "Replies",
        replyCcMode: "Ask",
      }).success
    ).toBe(true);
    expect(
      gmailSettingsPatchSchema.safeParse({
        ...basePatch,
        intakeLabelIds: ["CATEGORY_SOCIAL", "CATEGORY_SOCIAL"],
      }).success
    ).toBe(false);
  });

  it("removes executable markup and derives a bounded plain-text alternative", () => {
    const result = sanitizeGmailSignature(
      '<p onclick="steal()" style="text-align:center;color:red">Ops <strong>Team</strong><script>alert(1)</script></p><a href="javascript:steal()">Portal</a>'
    );
    expect(result).not.toBeNull();
    expect(result?.html).toContain("Ops <strong>Team</strong>");
    expect(result?.html).toContain("text-align:center");
    expect(result?.html).not.toMatch(/script|onclick|javascript|color:/i);
    expect(result?.text).toBe("Ops Team\nPortal");

    expect(
      sanitizeGmailSignature(`<p>${"🚛".repeat(6_000)}</p>`)
    ).toBeNull();
  });
});

describe("updateGmailConnectionSettings", () => {
  it("lists only active same-org members as eligible users", async () => {
    mocks.membershipFindMany.mockResolvedValueOnce([
      {
        userId: "user-z",
        user: { name: null, email: "z@test.example" },
      },
      {
        userId: "user-a",
        user: { name: "Alice", email: "alice@test.example" },
      },
    ]);

    const result = await getGmailConnectionSettings(org, "conn-a");

    expect(result).toEqual({
      ok: true,
      settings: {
        connectionId: "conn-a",
        emailAddress: "dispatch@test.example",
        accessMode: "Everyone",
        roleGrants: [],
        userGrants: [],
        eligibleUsers: [
          {
            id: "user-a",
            name: "Alice",
            email: "alice@test.example",
          },
          { id: "user-z", name: null, email: "z@test.example" },
        ],
        signatureHtml: null,
        signatureText: null,
        signatureEnabled: false,
        ...basePreferences,
        settingsVersion: 2,
      },
    });
    expect(mocks.membershipFindMany).toHaveBeenCalledWith({
      where: { orgId: "org-a", status: "active", role: { in: ["owner", "admin", "dispatcher", "accountant", "readonly"] } },
      select: {
        userId: true,
        user: { select: { name: true, email: true } },
      },
    });
  });

  it("claims the expected version and replaces grants in the same transaction", async () => {
    mocks.connectionFindFirst.mockResolvedValueOnce({
      id: "conn-a",
      emailAddress: "dispatch@test.example",
      accessMode: "Roles",
      signatureHtml: "<p>Dispatch</p>",
      signatureText: "Dispatch",
      signatureEnabled: true,
      ...basePreferences,
      settingsVersion: 2,
      inboxGrants: [{ role: "dispatcher", userId: null }],
    });

    const result = await updateGmailConnectionSettings(org, "conn-a", {
      ...basePatch,
      accessMode: "Roles",
      roleGrants: ["dispatcher"],
      signatureHtml: "<p>Dispatch</p>",
      signatureEnabled: true,
    });

    expect(result).toEqual({
      ok: true,
      settings: {
        connectionId: "conn-a",
        emailAddress: "dispatch@test.example",
        accessMode: "Roles",
        roleGrants: ["dispatcher"],
        userGrants: [],
        eligibleUsers: [],
        signatureHtml: "<p>Dispatch</p>",
        signatureText: "Dispatch",
        signatureEnabled: true,
        ...basePreferences,
        settingsVersion: 2,
      },
    });
    expect(mocks.connectionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "conn-a",
        orgId: "org-a",
        status: { not: "Revoked" },
        settingsVersion: 1,
      },
      data: {
        accessMode: "Roles",
        signatureHtml: "<p>Dispatch</p>",
        signatureText: "Dispatch",
        signatureEnabled: true,
        ...basePreferences,
        settingsVersion: { increment: 1 },
      },
    });
    expect(mocks.grantDeleteMany).toHaveBeenCalledWith({
      where: { orgId: "org-a", gmailConnectionId: "conn-a" },
    });
    expect(mocks.grantCreateMany).toHaveBeenCalledWith({
      data: [
        {
          orgId: "org-a",
          gmailConnectionId: "conn-a",
          role: "dispatcher",
        },
      ],
    });
  });

  it("rejects suspended/cross-org explicit users before changing settings", async () => {
    mocks.membershipFindMany.mockResolvedValue([{ userId: "user-active" }]);
    const result = await updateGmailConnectionSettings(org, "conn-a", {
      ...basePatch,
      accessMode: "Users",
      userGrants: ["user-active", "user-suspended"],
    });

    expect(result).toEqual({
      ok: false,
      status: 400,
      code: "invalid_users",
      invalidUserIds: ["user-suspended"],
    });
    expect(mocks.membershipFindMany).toHaveBeenCalledWith({
      where: {
        orgId: "org-a",
        userId: { in: ["user-active", "user-suspended"] },
        status: "active",
        role: { in: ["owner", "admin", "dispatcher", "accountant", "readonly"] },
      },
      select: { userId: true },
    });
    expect(mocks.connectionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.grantDeleteMany).not.toHaveBeenCalled();
  });

  it("returns a conflict without touching grants when the CAS loses", async () => {
    mocks.connectionUpdateMany.mockResolvedValueOnce({ count: 0 });
    mocks.connectionFindFirst.mockResolvedValueOnce({ id: "conn-a" });
    const result = await updateGmailConnectionSettings(
      org,
      "conn-a",
      basePatch
    );
    expect(result).toEqual({
      ok: false,
      status: 409,
      code: "version_conflict",
    });
    expect(mocks.grantDeleteMany).not.toHaveBeenCalled();
    expect(mocks.grantCreateMany).not.toHaveBeenCalled();
  });
});
