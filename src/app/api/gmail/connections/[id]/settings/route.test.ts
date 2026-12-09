import { beforeEach, describe, expect, it, vi } from "vitest";

const session = {
  orgId: "org-a",
  userId: "user-admin",
  role: "admin",
  email: "admin@test.example",
};

const mocks = vi.hoisted(() => ({
  requireOrgSession: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  logAction: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: mocks.requireOrgSession,
}));
vi.mock("@/lib/gmail/settings", async () => {
  const actual = await vi.importActual<typeof import("@/lib/gmail/settings")>(
    "@/lib/gmail/settings"
  );
  return {
    ...actual,
    getGmailConnectionSettings: mocks.getSettings,
    updateGmailConnectionSettings: mocks.updateSettings,
  };
});
vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: Record<string, unknown>) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({ auditLog: {} });
  },
}));
vi.mock("@/lib/audit", () => ({ logAction: mocks.logAction }));
vi.mock("@/lib/client-ip", () => ({ clientIp: () => "192.0.2.10" }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import { NextRequest, NextResponse } from "next/server";
import {
  GET,
  PATCH,
} from "@/app/api/gmail/connections/[id]/settings/route";

const settings = {
  connectionId: "conn-a",
  emailAddress: "dispatch@test.example",
  accessMode: "Roles" as const,
  roleGrants: ["dispatcher" as const],
  userGrants: [],
  eligibleUsers: [
    {
      id: "user-dispatcher",
      name: "Dispatcher",
      email: "dispatcher@test.example",
    },
  ],
  signatureHtml: "<p>Dispatch</p>",
  signatureText: "Dispatch",
  signatureEnabled: true,
  signatureOnNew: true,
  signatureOnReply: true,
  intakeMode: "AllExcept" as const,
  intakeLabelIds: ["CATEGORY_PROMOTIONS"],
  sendConfirmationMode: "Replies" as const,
  replyCcMode: "Ask" as const,
  settingsVersion: 2,
};

const preferencePatch = {
  signatureOnNew: true,
  signatureOnReply: true,
  intakeMode: "AllExcept" as const,
  intakeLabelIds: ["CATEGORY_PROMOTIONS"],
  sendConfirmationMode: "Replies" as const,
  replyCcMode: "Ask" as const,
};

function request(body?: unknown) {
  return new NextRequest(
    "https://app.test/api/gmail/connections/conn-a/settings",
    body === undefined
      ? undefined
      : {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "gmail-settings-test",
          },
          body: JSON.stringify(body),
        }
  );
}

const params = { params: Promise.resolve({ id: "conn-a" }) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireOrgSession.mockResolvedValue(session);
  mocks.getSettings.mockResolvedValue({ ok: true, settings });
  mocks.updateSettings.mockResolvedValue({ ok: true, settings });
  mocks.logAction.mockResolvedValue(undefined);
});

describe("Gmail connection settings route", () => {
  it("short-circuits an unauthenticated request before settings access", async () => {
    mocks.requireOrgSession.mockResolvedValueOnce(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    );
    const response = await GET(request(), params);
    expect(response.status).toBe(401);
    expect(mocks.getSettings).not.toHaveBeenCalled();
  });

  it("loads only the managed connection and maps typed denial", async () => {
    const success = await GET(request(), params);
    expect(success.status).toBe(200);
    await expect(success.json()).resolves.toEqual(settings);
    expect(mocks.getSettings).toHaveBeenCalledWith(session, "conn-a");

    mocks.getSettings.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: "forbidden",
    });
    const denied = await GET(request(), params);
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toEqual({
      error: "Forbidden",
      code: "forbidden",
    });
  });

  it("rejects malformed IDs and grant shapes before mutation", async () => {
    const invalidId = await PATCH(request({}), {
      params: Promise.resolve({ id: "../other-org" }),
    });
    expect(invalidId.status).toBe(400);

    const invalidBody = await PATCH(
      request({
        settingsVersion: 1,
        accessMode: "Roles",
        roleGrants: [],
        userGrants: [],
        signatureHtml: null,
        signatureEnabled: false,
      }),
      params
    );
    expect(invalidBody.status).toBe(400);
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("updates through the service and audits metadata without signature content", async () => {
    const body = {
      settingsVersion: 1,
      accessMode: "Roles",
      roleGrants: ["dispatcher"],
      userGrants: [],
      signatureHtml: "<p>Dispatch</p>",
      signatureEnabled: true,
      ...preferencePatch,
    };
    const response = await PATCH(request(body), params);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(settings);
    expect(mocks.updateSettings).toHaveBeenCalledWith(
      session,
      "conn-a",
      body
    );
    expect(mocks.logAction).toHaveBeenCalledWith(
      session,
      {
        action: "gmail.settings.update",
        entityType: "GmailConnection",
        entityId: "conn-a",
        route: "PATCH /api/gmail/connections/conn-a/settings",
        ip: "192.0.2.10",
        userAgent: "gmail-settings-test",
        changes: {
          after: {
            accessMode: "Roles",
            roleGrantCount: 1,
            userGrantCount: 0,
            signatureEnabled: true,
            signatureOnNew: true,
            signatureOnReply: true,
            intakeMode: "AllExcept",
            intakeLabelCount: 1,
            sendConfirmationMode: "Replies",
            replyCcMode: "Ask",
            settingsVersion: 2,
          },
        },
      },
      expect.any(Object)
    );
    expect(JSON.stringify(mocks.logAction.mock.calls)).not.toContain(
      "<p>Dispatch</p>"
    );
  });

  it("returns conflict and preserves success when only audit fails", async () => {
    mocks.updateSettings.mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "version_conflict",
    });
    const conflict = await PATCH(
      request({
        settingsVersion: 1,
        accessMode: "Everyone",
        roleGrants: [],
        userGrants: [],
        signatureHtml: null,
        signatureEnabled: false,
        ...preferencePatch,
      }),
      params
    );
    expect(conflict.status).toBe(409);
    expect(mocks.logAction).not.toHaveBeenCalled();

    mocks.updateSettings.mockResolvedValueOnce({ ok: true, settings });
    mocks.logAction.mockRejectedValueOnce(new Error("audit unavailable"));
    const success = await PATCH(
      request({
        settingsVersion: 1,
        accessMode: "Everyone",
        roleGrants: [],
        userGrants: [],
        signatureHtml: null,
        signatureEnabled: false,
        ...preferencePatch,
      }),
      params
    );
    expect(success.status).toBe(200);
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), {
      scope: "api.gmail.connection-settings.audit",
      extra: { orgId: "org-a", connectionId: "conn-a" },
    });
  });
});
