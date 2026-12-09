import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailSendAttempt: {
        create: typeof mocks.create;
        findUnique: typeof mocks.findUnique;
        updateMany: typeof mocks.updateMany;
      };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({
      gmailSendAttempt: {
        create: mocks.create,
        findUnique: mocks.findUnique,
        updateMany: mocks.updateMany,
      },
    });
  },
}));

import {
  claimGmailSend,
  finishGmailSendAttempt,
  hashGmailSendPayload,
} from "@/lib/gmail/send-attempt";

const claimInput = {
  orgId: "org-a",
  userId: "user-a",
  connectionId: "conn-a",
  requestId: "6e36f0cb-244d-4ff4-9c3c-9b9572dc2f3b",
  payloadHash: "hash-a",
  mode: "Reply" as const,
};

function duplicate() {
  return Object.assign(new Error("duplicate"), { code: "P2002" });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.create.mockResolvedValue({ id: "attempt-a" });
  mocks.findUnique.mockResolvedValue(null);
  mocks.updateMany.mockResolvedValue({ count: 1 });
});

describe("hashGmailSendPayload", () => {
  const payload = {
    connectionId: "conn-a",
    mode: "New" as const,
    to: ["broker@test.example"],
    cc: ["ops@test.example"],
    subject: "Load 42",
    body: "Driver arrived.",
    includeSignature: true,
    attachments: [
      {
        filename: "rate.pdf",
        contentType: "application/pdf",
        bytes: new Uint8Array([1, 2, 3]),
      },
    ],
  };

  it("is deterministic and includes attachment content, not only metadata", () => {
    const first = hashGmailSendPayload(payload);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(hashGmailSendPayload(payload)).toBe(first);
    expect(
      hashGmailSendPayload({
        ...payload,
        attachments: [
          {
            ...payload.attachments[0],
            bytes: new Uint8Array([1, 2, 4]),
          },
        ],
      })
    ).not.toBe(first);
  });

  it("treats recipient order, send mode, and signature choice as payload facts", () => {
    const baseline = hashGmailSendPayload(payload);
    expect(
      hashGmailSendPayload({
        ...payload,
        to: ["second@test.example", ...payload.to],
      })
    ).not.toBe(baseline);
    expect(
      hashGmailSendPayload({ ...payload, mode: "Forward" })
    ).not.toBe(baseline);
    expect(
      hashGmailSendPayload({ ...payload, includeSignature: false })
    ).not.toBe(baseline);
  });
});

describe("claimGmailSend", () => {
  it("creates a tenant/user scoped Processing claim before provider delivery", async () => {
    await expect(claimGmailSend(claimInput)).resolves.toEqual({
      kind: "claimed",
      attemptId: "attempt-a",
      payloadHash: "hash-a",
    });
    expect(mocks.create).toHaveBeenCalledWith({
      data: {
        orgId: "org-a",
        userId: "user-a",
        gmailConnectionId: "conn-a",
        requestId: claimInput.requestId,
        payloadHash: "hash-a",
        mode: "Reply",
      },
      select: { id: true },
    });
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it("replays a completed send without calling Gmail again", async () => {
    mocks.create.mockRejectedValueOnce(duplicate());
    mocks.findUnique.mockResolvedValueOnce({
      id: "attempt-a",
      payloadHash: "hash-a",
      status: "Sent",
      gmailMessageId: "message-a",
      gmailThreadId: "thread-a",
    });

    await expect(claimGmailSend(claimInput)).resolves.toEqual({
      kind: "sent",
      // The replayed row's own id travels with the provider ids: a caller that
      // records which ledger row proves the send must not lose that evidence on
      // the very path taken to avoid re-sending.
      attemptId: "attempt-a",
      gmailMessageId: "message-a",
      gmailThreadId: "thread-a",
      payloadHash: "hash-a",
    });
    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: {
        gmailConnectionId_userId_requestId: {
          gmailConnectionId: "conn-a",
          userId: "user-a",
          requestId: claimInput.requestId,
        },
      },
      select: {
        id: true,
        payloadHash: true,
        status: true,
        gmailMessageId: true,
        gmailThreadId: true,
      },
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("returns conflict when a request ID is reused for different content", async () => {
    mocks.create.mockRejectedValueOnce(duplicate());
    mocks.findUnique.mockResolvedValueOnce({
      id: "attempt-a",
      payloadHash: "different-hash",
      status: "Sent",
      gmailMessageId: "message-a",
      gmailThreadId: "thread-a",
    });
    await expect(claimGmailSend(claimInput)).resolves.toEqual({
      kind: "conflict",
      payloadHash: "hash-a",
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it.each(["Processing", "Unknown", "Sent"])(
    "keeps an incomplete %s attempt delivery-ambiguous",
    async (status) => {
      mocks.create.mockRejectedValueOnce(duplicate());
      mocks.findUnique.mockResolvedValueOnce({
        id: "attempt-a",
        payloadHash: "hash-a",
        status,
        gmailMessageId: status === "Sent" ? "message-a" : null,
        gmailThreadId: null,
      });
      await expect(claimGmailSend(claimInput)).resolves.toEqual({
        kind: "unknown",
        payloadHash: "hash-a",
      });
      expect(mocks.updateMany).not.toHaveBeenCalled();
    }
  );

  it("reclaims a definite Failed attempt with a status-and-hash CAS", async () => {
    mocks.create.mockRejectedValueOnce(duplicate());
    mocks.findUnique.mockResolvedValueOnce({
      id: "attempt-a",
      payloadHash: "hash-a",
      status: "Failed",
      gmailMessageId: null,
      gmailThreadId: null,
    });

    await expect(claimGmailSend(claimInput)).resolves.toEqual({
      kind: "claimed",
      attemptId: "attempt-a",
      payloadHash: "hash-a",
    });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: "attempt-a",
        orgId: "org-a",
        status: "Failed",
        payloadHash: "hash-a",
      },
      data: {
        status: "Processing",
        gmailMessageId: null,
        gmailThreadId: null,
      },
    });
  });

  it("returns unknown when another worker wins the Failed reclaim CAS", async () => {
    mocks.create.mockRejectedValueOnce(duplicate());
    mocks.findUnique.mockResolvedValueOnce({
      id: "attempt-a",
      payloadHash: "hash-a",
      status: "Failed",
      gmailMessageId: null,
      gmailThreadId: null,
    });
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(claimGmailSend(claimInput)).resolves.toEqual({
      kind: "unknown",
      payloadHash: "hash-a",
    });
  });

  it("does not disguise non-unique database failures as duplicates", async () => {
    const databaseError = new Error("database unavailable");
    mocks.create.mockRejectedValueOnce(databaseError);
    await expect(claimGmailSend(claimInput)).rejects.toBe(databaseError);
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
});

describe("finishGmailSendAttempt", () => {
  it("finalizes only a Processing row and stores provider IDs only for Sent", async () => {
    await expect(
      finishGmailSendAttempt({
        orgId: "org-a",
        attemptId: "attempt-a",
        status: "Sent",
        gmailMessageId: "message-a",
        gmailThreadId: "thread-a",
      })
    ).resolves.toBe(true);
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: "attempt-a",
        orgId: "org-a",
        status: "Processing",
      },
      data: {
        status: "Sent",
        gmailMessageId: "message-a",
        gmailThreadId: "thread-a",
      },
    });

    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      finishGmailSendAttempt({
        orgId: "org-a",
        attemptId: "attempt-a",
        status: "Unknown",
        gmailMessageId: "must-not-persist",
        gmailThreadId: "must-not-persist",
      })
    ).resolves.toBe(false);
    expect(mocks.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          status: "Unknown",
          gmailMessageId: null,
          gmailThreadId: null,
        },
      })
    );
  });
});
