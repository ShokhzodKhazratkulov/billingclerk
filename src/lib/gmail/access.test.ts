import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailConnection: { findFirst: typeof mocks.findFirst };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({ gmailConnection: { findFirst: mocks.findFirst } });
  },
}));

import type { OrgSession } from "@/lib/require-auth";
import {
  canUseGmailConnection,
  requireGmailConnectionAccess,
  type GmailAccessMode,
} from "@/lib/gmail/access";

const session = (
  role: string,
  userId = `user-${role}`
): OrgSession => ({
  orgId: "org-a",
  userId,
  role,
  email: `${userId}@test.example`,
});

function connection(
  accessMode: GmailAccessMode,
  grants: { role: string | null; userId: string | null }[] = []
) {
  return {
    id: "conn-a",
    orgId: "org-a",
    emailAddress: "dispatch@test.example",
    status: "Active",
    connectedByUserId: "user-owner",
    accessMode,
    settingsVersion: 1,
    signatureHtml: null,
    signatureText: null,
    signatureEnabled: false,
    sendConfirmationMode: "Never" as const,
    inboxGrants: grants,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findFirst.mockResolvedValue(connection("Everyone"));
});

describe("Gmail inbox access policy", () => {
  it("lets office viewers read Everyone but keeps send on send roles", () => {
    expect(
      canUseGmailConnection(session("readonly"), connection("Everyone"), "view")
    ).toBe(true);
    expect(
      canUseGmailConnection(session("readonly"), connection("Everyone"), "send")
    ).toBe(false);
    expect(
      canUseGmailConnection(
        session("dispatcher"),
        connection("Everyone"),
        "send"
      )
    ).toBe(true);
  });

  it.each(["driver", "legacy-superuser", "", "Owner"])("denies %s before all mailbox ACL modes and capabilities", (role) => {
    for (const mode of ["Everyone", "Roles", "Users", "Private"] as const) {
      const inbox = connection(mode, [{ role, userId: "user-owner" }]);
      for (const capability of ["view", "send", "sync", "manage"] as const) {
        expect(canUseGmailConnection(session(role, "user-owner"), inbox, capability), `${mode}/${capability}`).toBe(false);
      }
    }
  });

  it("evaluates role and explicit-user grants without an owner content bypass", () => {
    const roles = connection("Roles", [
      { role: "accountant", userId: null },
    ]);
    expect(canUseGmailConnection(session("accountant"), roles, "view")).toBe(
      true
    );
    expect(canUseGmailConnection(session("owner"), roles, "view")).toBe(false);

    const users = connection("Users", [
      { role: null, userId: "user-dispatcher" },
    ]);
    expect(
      canUseGmailConnection(
        session("dispatcher", "user-dispatcher"),
        users,
        "view"
      )
    ).toBe(true);
    expect(
      canUseGmailConnection(session("dispatcher", "user-other"), users, "view")
    ).toBe(false);
  });

  it("makes Private content connector-only while owner/admin retain manage", () => {
    const privateInbox = connection("Private");
    expect(
      canUseGmailConnection(
        session("owner", "user-owner"),
        privateInbox,
        "view"
      )
    ).toBe(true);
    expect(
      canUseGmailConnection(
        session("admin", "user-admin"),
        privateInbox,
        "view"
      )
    ).toBe(false);
    expect(
      canUseGmailConnection(
        session("admin", "user-admin"),
        privateInbox,
        "manage"
      )
    ).toBe(true);
    expect(
      canUseGmailConnection(
        session("admin", "user-admin"),
        privateInbox,
        "sync"
      )
    ).toBe(false);
    expect(
      canUseGmailConnection(
        session("owner", "user-owner"),
        privateInbox,
        "sync"
      )
    ).toBe(true);
    expect(
      canUseGmailConnection(
        session("dispatcher"),
        privateInbox,
        "manage"
      )
    ).toBe(false);
  });

  it("requires both mailbox visibility and a manage role for sync", () => {
    const roleInbox = connection("Roles", [
      { role: "admin", userId: null },
      { role: "dispatcher", userId: null },
    ]);
    expect(
      canUseGmailConnection(session("admin"), roleInbox, "sync")
    ).toBe(true);
    expect(
      canUseGmailConnection(session("dispatcher"), roleInbox, "sync")
    ).toBe(false);
  });
});

describe("requireGmailConnectionAccess", () => {
  it("queries one non-revoked connection under explicit tenant scope", async () => {
    const result = await requireGmailConnectionAccess(
      session("dispatcher"),
      "conn-a",
      "view"
    );
    expect(result).toEqual({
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
        sendConfirmationMode: "Never",
      },
    });
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: {
        id: "conn-a",
        orgId: "org-a",
        status: { not: "Revoked" },
      },
      select: expect.objectContaining({
        inboxGrants: {
          select: { role: true, userId: true },
        },
      }),
    });
    expect(mocks.findFirst.mock.calls[0]?.[0]?.select).not.toEqual(
      expect.objectContaining({
        accessTokenEnc: expect.anything(),
        refreshTokenEnc: expect.anything(),
      })
    );
  });

  it("returns typed not-found and forbidden results", async () => {
    mocks.findFirst.mockResolvedValueOnce(null);
    await expect(
      requireGmailConnectionAccess(session("owner"), "conn-a", "view")
    ).resolves.toEqual({
      ok: false,
      status: 404,
      code: "not_found",
    });

    mocks.findFirst.mockResolvedValueOnce(connection("Private"));
    await expect(
      requireGmailConnectionAccess(
        session("admin", "user-admin"),
        "conn-a",
        "view"
      )
    ).resolves.toEqual({
      ok: false,
      status: 403,
      code: "forbidden",
    });
  });
});
