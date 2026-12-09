import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tx: null as unknown,
  canUse: vi.fn(),
  loadAttachments: vi.fn(),
  claimSend: vi.fn(),
  finishAttempt: vi.fn(),
  hashPayload: vi.fn(),
  sendMessage: vi.fn(),
  ambiguous: vi.fn(),
  finishCancelled: vi.fn(),
  finishFailed: vi.fn(),
  finishSent: vi.fn(),
  finishUnknown: vi.fn(),
  renewLease: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, run: (tx: unknown) => unknown) =>
    run(mocks.tx),
}));
vi.mock("@/lib/gmail/access", () => ({
  canUseGmailConnection: (...args: unknown[]) => mocks.canUse(...args),
}));
vi.mock("@/lib/gmail/customer-update-attachment", () => ({
  CustomerUpdateAttachmentError: class extends Error {
    constructor(
      readonly code: string,
      readonly permanent: boolean
    ) {
      super(code);
    }
  },
  loadCustomerUpdateAttachments: (...args: unknown[]) =>
    mocks.loadAttachments(...args),
}));
vi.mock("@/lib/gmail/send-attempt", () => ({
  claimGmailSend: (...args: unknown[]) => mocks.claimSend(...args),
  finishGmailSendAttempt: (...args: unknown[]) =>
    mocks.finishAttempt(...args),
  hashGmailSendPayload: (...args: unknown[]) => mocks.hashPayload(...args),
}));
vi.mock("@/lib/gmail/send-message", () => ({
  sendGmailMessage: (...args: unknown[]) => mocks.sendMessage(...args),
  isAmbiguousGmailSendFailure: (...args: unknown[]) =>
    mocks.ambiguous(...args),
}));
vi.mock("@/lib/gmail/customer-update-settlement", () => ({
  finishGmailCustomerUpdateCancelled: (...args: unknown[]) =>
    mocks.finishCancelled(...args),
  finishGmailCustomerUpdateFailed: (...args: unknown[]) =>
    mocks.finishFailed(...args),
  finishGmailCustomerUpdateSent: (...args: unknown[]) =>
    mocks.finishSent(...args),
  finishGmailCustomerUpdateUnknown: (...args: unknown[]) =>
    mocks.finishUnknown(...args),
  renewGmailCustomerUpdateDeliveryLease: (...args: unknown[]) =>
    mocks.renewLease(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));

import { deliverGmailCustomerUpdate } from "@/lib/gmail/customer-update-delivery";
import type { GmailCustomerUpdateWorkItem } from "@/lib/gmail/customer-update-outbox";

const work: GmailCustomerUpdateWorkItem = {
  orgId: "org-a",
  deliveryId: "delivery-a",
  policyId: "policy-a",
  loadId: "load-a",
  gmailConnectionId: "connection-a",
  authorizedByUserId: "user-a",
  authorizedByEmail: "dispatcher@example.com",
  authorizedByRole: "dispatcher",
  policySettingsVersion: 3,
  toAddresses: ["customer@example.com"],
  ccAddresses: [],
  subject: "Load 123: status update",
  body: "Status: In Transit",
  attachmentManifest: [],
  attempts: 1,
  leaseExpiresAt: new Date("2026-07-19T16:10:00.000Z"),
};

function policy(status = "InTransit") {
  return {
    id: "policy-a",
    orgId: "org-a",
    loadId: "load-a",
    gmailConnectionId: "connection-a",
    enabled: true,
    settingsVersion: 3,
    inTransitOnly: true,
    suppressWhenDelayed: true,
    load: { status, delayReason: null },
    connection: {
      id: "connection-a",
      orgId: "org-a",
      emailAddress: "carrier@example.com",
      status: "Active",
      connectedByUserId: "user-a",
      accessMode: "Everyone",
      settingsVersion: 1,
      signatureHtml: null,
      signatureText: null,
      signatureEnabled: false,
      inboxGrants: [],
    },
  };
}

const membership = { role: "dispatcher" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canUse.mockReturnValue(true);
  mocks.loadAttachments.mockResolvedValue([]);
  mocks.claimSend.mockResolvedValue({
    kind: "claimed",
    attemptId: "attempt-a",
  });
  mocks.finishAttempt.mockResolvedValue(true);
  mocks.hashPayload.mockReturnValue("a".repeat(64));
  mocks.finishCancelled.mockResolvedValue(undefined);
  mocks.finishFailed.mockResolvedValue(undefined);
  mocks.finishSent.mockResolvedValue(true);
  mocks.finishUnknown.mockResolvedValue(undefined);
  mocks.renewLease.mockReset();
  mocks.renewLease.mockResolvedValue(
    new Date("2026-07-19T16:20:00.000Z")
  );
  mocks.ambiguous.mockReturnValue(false);
});

describe("customer update delivery boundary", () => {
  it("closes both ledgers and never sends when authorization changes after claim", async () => {
    mocks.tx = {
      gmailCustomerUpdatePolicy: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(policy())
          .mockResolvedValueOnce(policy()),
      },
      userOrganization: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(membership)
          .mockResolvedValueOnce(null),
      },
    };

    const result = await deliverGmailCustomerUpdate(work);

    expect(result).toEqual({
      status: "failed",
      code: "automation_authorization_revoked",
    });
    expect(mocks.finishAttempt).toHaveBeenCalledWith({
      orgId: "org-a",
      attemptId: "attempt-a",
      status: "Failed",
    });
    expect(mocks.finishFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: "delivery-a",
        code: "automation_authorization_revoked",
        permanent: true,
      })
    );
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it("makes an ambiguous Gmail response Unknown in both ledgers", async () => {
    mocks.tx = {
      gmailCustomerUpdatePolicy: {
        findFirst: vi.fn().mockResolvedValue(policy()),
      },
      userOrganization: {
        findFirst: vi.fn().mockResolvedValue(membership),
      },
    };
    mocks.sendMessage.mockRejectedValue(new Error("transport interrupted"));
    mocks.ambiguous.mockReturnValue(true);

    const result = await deliverGmailCustomerUpdate(work);

    expect(result).toEqual({
      status: "unknown",
      code: "gmail_send_ambiguous",
    });
    expect(mocks.finishAttempt).toHaveBeenCalledWith({
      orgId: "org-a",
      attemptId: "attempt-a",
      status: "Unknown",
    });
    expect(mocks.finishUnknown).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: "delivery-a",
        code: "gmail_send_ambiguous",
      })
    );
    expect(mocks.finishFailed).not.toHaveBeenCalled();
  });

  it("fences a frozen stale worker after a newer generation is reclaimed", async () => {
    let releaseStaleAttachments!: (value: []) => void;
    const staleAttachments = new Promise<[]>((resolve) => {
      releaseStaleAttachments = resolve;
    });
    mocks.loadAttachments
      .mockImplementationOnce(() => staleAttachments)
      .mockResolvedValueOnce([]);
    mocks.renewLease.mockReset();
    mocks.renewLease.mockImplementation(
      (args: { attempts: number; expectedLeaseExpiresAt: Date }) =>
        args.attempts === 1
          ? null
          : new Date(args.expectedLeaseExpiresAt.getTime() + 60_000)
    );
    mocks.tx = {
      gmailCustomerUpdatePolicy: {
        findFirst: vi.fn().mockResolvedValue(policy()),
      },
      userOrganization: {
        findFirst: vi.fn().mockResolvedValue(membership),
      },
    };
    mocks.sendMessage.mockResolvedValue({
      id: "message-b",
      threadId: "thread-b",
    });

    const stale = deliverGmailCustomerUpdate(work);
    await vi.waitFor(() => expect(mocks.loadAttachments).toHaveBeenCalledTimes(1));
    const reclaimedWork = {
      ...work,
      attempts: 2,
      leaseExpiresAt: new Date("2026-07-19T16:40:00.000Z"),
    };
    const current = deliverGmailCustomerUpdate(reclaimedWork);
    await expect(current).resolves.toEqual({
      status: "sent",
      replayed: false,
    });

    releaseStaleAttachments([]);
    await expect(stale).resolves.toEqual({
      status: "cancelled",
      code: "stale_delivery_claim",
    });

    expect(mocks.claimSend).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.finishUnknown).not.toHaveBeenCalled();
    expect(mocks.finishSent).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryId: "delivery-a",
        attempts: 2,
        gmailMessageId: "message-b",
      })
    );
  });
});
