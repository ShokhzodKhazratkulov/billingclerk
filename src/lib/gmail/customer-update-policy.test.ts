import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tx: null as unknown,
  canUse: vi.fn(),
  logAction: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, run: (tx: unknown) => unknown) =>
    run(state.tx),
}));
vi.mock("@/lib/gmail/access", () => ({
  GMAIL_ACCESS_MODES: ["Everyone", "Roles", "Users", "Private"],
  canUseGmailConnection: (...args: unknown[]) => state.canUse(...args),
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => state.logAction(...args),
}));

import {
  readGmailCustomerUpdateWorkspace,
  upsertGmailCustomerUpdatePolicy,
} from "@/lib/gmail/customer-update-policy";

const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "dispatcher@example.com",
  role: "dispatcher",
};
const now = new Date("2026-07-19T16:00:00.000Z");
const nextRunAt = new Date("2026-07-19T18:00:00.000Z");

function connection(id: string) {
  return {
    id,
    orgId: "org-a",
    emailAddress: `${id}@example.com`,
    status: "Active",
    connectedByUserId: "user-a",
    accessMode: "Private",
    settingsVersion: 1,
    signatureHtml: null,
    signatureText: null,
    signatureEnabled: false,
    inboxGrants: [],
  };
}

function delivery(id: string, connectionId: string) {
  return {
    id,
    gmailConnectionId: connectionId,
    status: "Sent",
    scheduledFor: now,
    toAddresses: ["customer@example.com"],
    ccAddresses: [],
    subject: `Subject ${id}`,
    body: `Body ${id}`,
    sourceCheckinAt: null,
    attachmentManifest: [],
    attempts: 1,
    lastErrorCode: null,
    gmailMessageId: `message-${id}`,
    gmailThreadId: `thread-${id}`,
    sentAt: now,
    resolution: null,
    resolvedAt: null,
    createdAt: now,
    connection: connection(connectionId),
  };
}

function policyRow() {
  return {
    id: "policy-a",
    orgId: "org-a",
    loadId: "load-a",
    gmailConnectionId: "mailbox-b",
    enabled: true,
    toAddresses: ["customer@example.com"],
    ccAddresses: [],
    intervalMinutes: 120,
    inTransitOnly: true,
    suppressWhenDelayed: true,
    includeLatestGps: true,
    attachRateConfirmations: false,
    nextRunAt,
    attentionCode: null,
    attentionAt: null,
    settingsVersion: 4,
    authorizedByUserId: actor.userId,
    authorizedByEmail: actor.email,
    authorizedByRole: actor.role,
    createdAt: now,
    updatedAt: now,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.canUse.mockImplementation(
    (_actor, mailbox: { id: string }) => mailbox.id !== "mailbox-a"
  );
  state.logAction.mockResolvedValue(undefined);
});

describe("customer update policy", () => {
  it("filters history using each frozen mailbox grant", async () => {
    const policy = {
      ...policyRow(),
      connection: connection("mailbox-b"),
      deliveries: [
        delivery("old-private", "mailbox-a"),
        delivery("current-visible", "mailbox-b"),
      ],
    };
    state.tx = {
      load: { findFirst: vi.fn().mockResolvedValue({ id: "load-a" }) },
      gmailCustomerUpdatePolicy: {
        findUnique: vi.fn().mockResolvedValue(policy),
      },
    };

    const result = await readGmailCustomerUpdateWorkspace(actor, "load-a");

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("workspace not returned");
    expect(result.workspace.deliveries.map((row) => row.id)).toEqual([
      "current-visible",
    ]);
    expect(result.workspace.deliveries[0]?.body).toBe(
      "Body current-visible"
    );
  });

  it("preserves the next scheduled send on an ordinary active save", async () => {
    const existing = policyRow();
    const update = vi.fn().mockImplementation(
      ({ data }: { data: { nextRunAt: Date | null } }) => ({
        ...existing,
        ...data,
        settingsVersion: 5,
        updatedAt: now,
      })
    );
    state.tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ id: "load-a", status: "InTransit" }])
        .mockResolvedValueOnce([{ id: "mailbox-b" }]),
      gmailCustomerUpdatePolicy: {
        findUnique: vi.fn().mockResolvedValue(existing),
        update,
      },
      gmailCustomerUpdateDelivery: {
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const result = await upsertGmailCustomerUpdatePolicy({
      actor,
      loadId: "load-a",
      now,
      input: {
        gmailConnectionId: "mailbox-b",
        enabled: true,
        toAddresses: ["customer@example.com"],
        ccAddresses: [],
        intervalMinutes: 120,
        inTransitOnly: true,
        suppressWhenDelayed: true,
        includeLatestGps: true,
        attachRateConfirmations: false,
        settingsVersion: 4,
      },
    });

    expect(result.kind).toBe("ok");
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ nextRunAt }),
      })
    );
  });
});
