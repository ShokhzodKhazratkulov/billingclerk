import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectionFindFirst: vi.fn(),
  gmailFetch: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailConnection: { findFirst: typeof mocks.connectionFindFirst };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({
      gmailConnection: { findFirst: mocks.connectionFindFirst },
    });
  },
}));

vi.mock("@/lib/gmail/client", () => ({
  gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
}));

import {
  partitionGmailMessageRefsByIntake,
  readGmailIntakePolicy,
} from "@/lib/gmail/intake-policy";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connectionFindFirst.mockResolvedValue({
    intakeMode: "AllExcept",
    intakeLabelIds: ["CATEGORY_PROMOTIONS"],
    settingsVersion: 3,
  });
});

describe("server Gmail intake policy", () => {
  it("reads and normalizes one tenant-scoped connection policy", async () => {
    await expect(readGmailIntakePolicy("org-a", "conn-a")).resolves.toEqual({
      mode: "AllExcept",
      labelIds: ["CATEGORY_PROMOTIONS"],
    });
    expect(mocks.connectionFindFirst).toHaveBeenCalledWith({
      where: { id: "conn-a", orgId: "org-a" },
      select: {
        intakeMode: true,
        intakeLabelIds: true,
        settingsVersion: true,
      },
    });
  });

  it("partitions provider-supplied labels before downstream work", async () => {
    const result = await partitionGmailMessageRefsByIntake({
      orgId: "org-a",
      connectionId: "conn-a",
      messages: [
        {
          id: "allowed",
          threadId: "thread-a",
          labelIds: ["INBOX"],
        },
        {
          id: "blocked",
          threadId: "thread-b",
          labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
        },
      ],
    });
    expect(result.accepted.map((message) => message.id)).toEqual(["allowed"]);
    expect(result.excluded.map((message) => message.id)).toEqual(["blocked"]);
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
  });

  it("fetches minimal labels when list/history references omit them", async () => {
    mocks.gmailFetch.mockResolvedValue({
      id: "message-a",
      threadId: "thread-a",
      labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
    });
    const result = await partitionGmailMessageRefsByIntake({
      orgId: "org-a",
      connectionId: "conn-a",
      messages: [{ id: "message-a", threadId: "thread-a" }],
    });
    expect(result.accepted).toHaveLength(0);
    expect(result.excluded).toHaveLength(1);
    expect(mocks.gmailFetch).toHaveBeenCalledWith(
      "org-a",
      "conn-a",
      "/messages/message-a?format=minimal&fields=id%2CthreadId%2ClabelIds"
    );
  });

  it("does not spend Gmail label reads for the default policy on a known inbox page", async () => {
    mocks.connectionFindFirst.mockResolvedValueOnce({
      intakeMode: "AllExcept",
      intakeLabelIds: [],
      settingsVersion: 3,
    });
    const result = await partitionGmailMessageRefsByIntake({
      orgId: "org-a",
      connectionId: "conn-a",
      messages: [{ id: "message-a", threadId: "thread-a" }],
      knownInbox: true,
    });
    expect(result.accepted).toEqual([
      {
        id: "message-a",
        threadId: "thread-a",
        labelIds: ["INBOX"],
      },
    ]);
    expect(result.excluded).toEqual([]);
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
  });

  it("fails closed on malformed provider label metadata", async () => {
    mocks.gmailFetch.mockResolvedValue({
      id: "different-message",
      threadId: "thread-a",
      labelIds: ["INBOX"],
    });
    await expect(
      partitionGmailMessageRefsByIntake({
        orgId: "org-a",
        connectionId: "conn-a",
        messages: [{ id: "message-a", threadId: "thread-a" }],
      })
    ).rejects.toThrow("invalid message labels");
  });
});
