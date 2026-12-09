import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireAccess: vi.fn(),
  readWorkspace: vi.fn(),
  upsertPolicy: vi.fn(),
  resolveDelivery: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/require-role", () => ({
  requireRole: (...args: unknown[]) => mocks.requireRole(...args),
}));
vi.mock("@/lib/gmail/access", () => ({
  requireGmailConnectionAccess: (...args: unknown[]) =>
    mocks.requireAccess(...args),
}));
vi.mock("@/lib/gmail/customer-update-policy", () => ({
  readGmailCustomerUpdateWorkspace: (...args: unknown[]) =>
    mocks.readWorkspace(...args),
  upsertGmailCustomerUpdatePolicy: (...args: unknown[]) =>
    mocks.upsertPolicy(...args),
}));
vi.mock("@/lib/gmail/customer-update-resolution", () => ({
  resolveGmailCustomerUpdateDelivery: (...args: unknown[]) =>
    mocks.resolveDelivery(...args),
}));
vi.mock("@/lib/client-ip", () => ({ clientIp: () => "127.0.0.1" }));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));

import {
  PUT,
} from "@/app/api/loads/[id]/customer-updates/route";
import { POST as RESOLVE } from "@/app/api/loads/[id]/customer-updates/resolve/route";

const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.com",
  role: "dispatcher",
};
const params = { params: Promise.resolve({ id: "load-a" }) };
const policy = {
  id: "policy-a",
  loadId: "load-a",
  gmailConnectionId: "connection-a",
  enabled: false,
  toAddresses: ["customer@example.com"],
  ccAddresses: [],
  intervalMinutes: 120 as const,
  inTransitOnly: true,
  suppressWhenDelayed: true,
  includeLatestGps: true,
  attachRateConfirmations: false,
  nextRunAt: null,
  attentionCode: "send_unknown",
  attentionAt: "2026-07-19T16:00:00.000Z",
  settingsVersion: 2,
  updatedAt: "2026-07-19T16:00:00.000Z",
};
const workspace = {
  policy,
  deliveries: [
    {
      id: "delivery-a",
      gmailConnectionId: "connection-a",
      gmailConnectionEmail: "carrier@example.com",
      status: "Unknown",
      scheduledFor: "2026-07-19T16:00:00.000Z",
      toAddresses: ["customer@example.com"],
      ccAddresses: [],
      subject: "Status update",
      body: "In Transit",
      sourceCheckinAt: null,
      attachmentCount: 0,
      attempts: 1,
      lastErrorCode: "send_unknown",
      gmailMessageId: null,
      gmailThreadId: null,
      sentAt: null,
      resolution: null,
      resolvedAt: null,
      createdAt: "2026-07-19T16:00:00.000Z",
    },
  ],
};

function policyRequest(enabled: boolean): NextRequest {
  return new NextRequest("https://app.test/api/loads/load-a/customer-updates", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      gmailConnectionId: "connection-a",
      enabled,
      toAddresses: ["customer@example.com"],
      ccAddresses: [],
      intervalMinutes: 120,
      inTransitOnly: true,
      suppressWhenDelayed: true,
      includeLatestGps: true,
      attachRateConfirmations: false,
      settingsVersion: 2,
    }),
  });
}

function resolutionRequest(
  action: "acknowledge-sent" | "retry-anyway"
): NextRequest {
  return new NextRequest(
    "https://app.test/api/loads/load-a/customer-updates/resolve",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deliveryId: "delivery-a", action }),
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue(actor);
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    connection: { id: "connection-a", status: "Active" },
  });
  mocks.readWorkspace.mockResolvedValue({ kind: "ok", workspace });
  mocks.upsertPolicy.mockResolvedValue({ kind: "ok", policy });
  mocks.resolveDelivery.mockResolvedValue({ kind: "ok" });
});

describe("customer update routes", () => {
  it("allows a safe pause while Gmail needs reauthorization", async () => {
    mocks.requireAccess.mockResolvedValueOnce({
      ok: true,
      connection: { id: "connection-a", status: "ReauthRequired" },
    });

    const response = await PUT(policyRequest(false), params);

    expect(response.status).toBe(200);
    expect(mocks.upsertPolicy).toHaveBeenCalledOnce();
  });

  it("rejects activation while Gmail is not Active", async () => {
    mocks.requireAccess.mockResolvedValueOnce({
      ok: true,
      connection: { id: "connection-a", status: "Error" },
    });

    const response = await PUT(policyRequest(true), params);

    expect(response.status).toBe(409);
    expect(mocks.upsertPolicy).not.toHaveBeenCalled();
  });

  it("acknowledges an Unknown delivery without requiring Active Gmail", async () => {
    const response = await RESOLVE(
      resolutionRequest("acknowledge-sent"),
      params
    );

    expect(response.status).toBe(200);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.resolveDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ action: "acknowledge-sent" })
    );
  });

  it("requires the original Gmail account to be Active before retry", async () => {
    mocks.requireAccess.mockResolvedValueOnce({
      ok: true,
      connection: { id: "connection-a", status: "ReauthRequired" },
    });

    const response = await RESOLVE(
      resolutionRequest("retry-anyway"),
      params
    );

    expect(response.status).toBe(409);
    expect(mocks.resolveDelivery).not.toHaveBeenCalled();
  });

  it("rejects retry when the immutable delivery mailbox no longer matches policy", async () => {
    mocks.readWorkspace.mockResolvedValueOnce({
      kind: "ok",
      workspace: {
        ...workspace,
        policy: { ...policy, gmailConnectionId: "connection-b" },
      },
    });

    const response = await RESOLVE(
      resolutionRequest("retry-anyway"),
      params
    );

    expect(response.status).toBe(409);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ code: "delivery_mailbox_changed" })
    );
  });
});
