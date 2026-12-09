import { beforeEach, describe, expect, it, vi } from "vitest";
import { inboxDedupeKey } from "@/lib/inbox/contract";
import {
  ledgerKey,
  matchesStatus,
  ref,
  rawResponse,
  type LedgerRow,
} from "@/lib/gmail/recon-bridge.test-harness";

const mocks = vi.hoisted(() => {
  const ledgers = new Map<string, LedgerRow>();
  const actions: Array<Record<string, unknown>> = [];
  return {
    ledgers,
    actions,
    withOrg: vi.fn(),
    gmailFetch: vi.fn(),
    processEmail: vi.fn(),
    buildAllowlist: vi.fn(),
    getNoiseSenders: vi.fn(),
    executeRaw: vi.fn(),
    partitionIntake: vi.fn(),
  };
});

const tx = {
  gmailReconIngestion: {
    findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
      if (typeof where.id === "string") {
        const row =
          [...mocks.ledgers.values()].find(
            (row) => row.id === where.id && row.orgId === where.orgId
          ) ?? null;
        return row ? { ...row } : null;
      }
      const row =
        mocks.ledgers.get(
          ledgerKey(
            String(where.gmailConnectionId),
            String(where.gmailMessageId)
          )
        ) ?? null;
      return row ? { ...row } : null;
    }),
    findMany: vi.fn(
      async ({
        where,
      }: {
        where: {
          orgId: string;
          gmailConnectionId: string;
          gmailMessageId: { in: string[] };
        };
      }) =>
        where.gmailMessageId.in.flatMap((messageId) => {
          const row = mocks.ledgers.get(
            ledgerKey(where.gmailConnectionId, messageId)
          );
          return row?.orgId === where.orgId ? [{ ...row }] : [];
        })
    ),
    createMany: vi.fn(
      async ({
        data,
      }: {
        data: Omit<
          LedgerRow,
          "id" | "lastErrorCode" | "processedAt" | "updatedAt"
        >;
      }) => {
        const key = ledgerKey(data.gmailConnectionId, data.gmailMessageId);
        if (mocks.ledgers.has(key)) return { count: 0 };
        mocks.ledgers.set(key, {
          ...data,
          id: `ledger-${data.gmailMessageId}`,
          lastErrorCode: null,
          processedAt: null,
          updatedAt: new Date(),
        });
        return { count: 1 };
      }
    ),
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: {
          id: string;
          orgId: string;
          status?: string | { in: string[] };
          attempts?: number;
        };
        data: Record<string, unknown>;
      }) => {
        const row = [...mocks.ledgers.values()].find(
          (candidate) =>
            candidate.id === where.id &&
            candidate.orgId === where.orgId &&
            matchesStatus(candidate.status, where.status) &&
            (where.attempts === undefined ||
              candidate.attempts === where.attempts)
        );
        if (!row) return { count: 0 };
        if (
          data.attempts &&
          typeof data.attempts === "object" &&
          "increment" in data.attempts
        ) {
          row.attempts += Number(
            (data.attempts as { increment: number }).increment
          );
        }
        for (const [key, value] of Object.entries(data)) {
          if (key === "attempts") continue;
          Object.assign(row, { [key]: value });
        }
        row.updatedAt = new Date();
        return { count: 1 };
      }
    ),
  },
  // R11: the exhausted-message card is an `InboxItem`. The fake keeps
  // `entityId` as the row's identity because the assertions do, and translates
  // the spine's `sourceId` onto it.
  inboxItem: {
    findFirst: vi.fn(
      async ({ where }: { where: { dedupeKey?: string; sourceId?: string } }) =>
        mocks.actions.find(
          (action) =>
            action.entityId === where.sourceId ||
            (where.dedupeKey !== undefined &&
              inboxDedupeKey.reconNeedsReview(String(action.entityId)) === where.dedupeKey)
        ) ?? null
    ),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: `action-${mocks.actions.length + 1}`,
        ...data,
        entityId: data.sourceId,
      };
      mocks.actions.push(row);
      return row;
    }),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  $executeRaw: (...args: unknown[]) => mocks.executeRaw(...args),
  $executeRawUnsafe: (...args: unknown[]) => mocks.executeRaw(...args),
};

vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => mocks.withOrg(...args),
}));
vi.mock("@/lib/gmail/client", () => ({
  gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
}));
vi.mock("@/lib/gmail/intake-policy", () => ({
  partitionGmailMessageRefsByIntake: (...args: unknown[]) =>
    mocks.partitionIntake(...args),
}));
vi.mock("@/lib/prisma-errors", () => ({
  isUniqueViolation: () => false,
}));
vi.mock("@/lib/recon-agent/run", () => ({
  RECON_AGENT: "reconciliation",
  RECON_NEEDS_REVIEW_ACTION: "recon_needs_review",
  RECON_OPEN_STATUS: "Proposed",
}));
vi.mock("@/lib/recon-agent/gmail-message-intake", () => ({
  buildAllowlist: (...args: unknown[]) => mocks.buildAllowlist(...args),
  processGmailMessage: (...args: unknown[]) => mocks.processEmail(...args),
}));
vi.mock("@/lib/recon-agent/config", () => ({
  getReconNoiseSenders: (...args: unknown[]) =>
    mocks.getNoiseSenders(...args),
}));
vi.mock("@/lib/recon-agent/document-media", () => ({
  RECON_AI_TIME_BUDGET_MS: 180_000,
  RECON_DOCUMENT_ATTACHMENTS_PER_RUN: 2,
}));

import {
  drainGmailReconBridge,
  GmailReconBridgeRetryableError,
} from "@/lib/gmail/recon-bridge";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ledgers.clear();
  mocks.actions.splice(0, mocks.actions.length);
  mocks.withOrg.mockImplementation(
    async (orgId: string, run: (value: typeof tx) => unknown) => {
      expect(orgId).toBe("org-a");
      return run(tx);
    }
  );
  mocks.gmailFetch.mockImplementation(
    async (_orgId: string, _connectionId: string, path: string) => {
      const messageId = decodeURIComponent(
        /\/messages\/([^?]+)/.exec(path)?.[1] ?? ""
      );
      const index = Number.parseInt(messageId.replace("message-", ""), 10);
      return rawResponse(ref(index));
    }
  );
  mocks.partitionIntake.mockImplementation(
    async ({ messages }: { messages: { id: string; threadId: string }[] }) => ({
      accepted: messages,
      excluded: [],
      policy: { mode: "AllExcept", labelIds: [] },
    })
  );
  mocks.buildAllowlist.mockReturnValue(new Set(["payer.example"]));
  mocks.getNoiseSenders.mockResolvedValue([]);
  mocks.processEmail.mockResolvedValue({
    tier: 1,
    parsed: 1,
    needsReview: false,
  });
});

describe("drainGmailReconBridge", () => {
  it("rechecks intake before creating a Recon claim or fetching raw MIME", async () => {
    mocks.partitionIntake.mockResolvedValueOnce({
      accepted: [],
      excluded: [
        {
          id: "message-1",
          threadId: "thread-1",
          labelIds: ["INBOX", "CATEGORY_SOCIAL"],
        },
      ],
      policy: {
        mode: "AllExcept",
        labelIds: ["CATEGORY_SOCIAL"],
      },
    });

    await expect(
      drainGmailReconBridge({
        orgId: "org-a",
        connectionId: "connection-a",
        historyId: "101",
        messages: [ref(1)],
      })
    ).resolves.toBeUndefined();
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
    expect(mocks.processEmail).not.toHaveBeenCalled();
    expect(mocks.ledgers).toHaveProperty("size", 0);
  });

  it("skips Recon when policy narrows during the authoritative raw fetch", async () => {
    const message = { ...ref(1), labelIds: ["INBOX"] };
    let blockedLabelIds: string[] = [];
    mocks.partitionIntake.mockImplementation(
      async ({
        messages,
      }: {
        messages: Array<{
          id: string;
          threadId: string;
          labelIds?: string[];
        }>;
      }) => {
        const resolved = messages.map((item) => ({
          ...item,
          labelIds: item.labelIds ?? ["INBOX"],
        }));
        const excluded = resolved.filter((item) =>
          item.labelIds.some((labelId) => blockedLabelIds.includes(labelId))
        );
        return {
          accepted: resolved.filter((item) => !excluded.includes(item)),
          excluded,
          policy: { mode: "AllExcept", labelIds: blockedLabelIds },
        };
      }
    );
    mocks.gmailFetch.mockImplementationOnce(async () => {
      blockedLabelIds = ["CATEGORY_PROMOTIONS"];
      return {
        ...rawResponse(message),
        labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
      };
    });

    await expect(
      drainGmailReconBridge({
        orgId: "org-a",
        connectionId: "connection-a",
        historyId: "101",
        messages: [message],
      })
    ).resolves.toBeUndefined();

    expect(mocks.partitionIntake).toHaveBeenCalledTimes(2);
    expect(mocks.partitionIntake).toHaveBeenLastCalledWith({
      orgId: "org-a",
      connectionId: "connection-a",
      messages: [{
        ...message,
        labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
      }],
    });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);
    expect(mocks.processEmail).not.toHaveBeenCalled();
    expect(
      mocks.ledgers.get(ledgerKey("connection-a", message.id))
    ).toMatchObject({
      status: "Skipped",
      attempts: 1,
      processedAt: expect.any(Date),
    });
  });

  it("fails closed when final intake policy revalidation is unavailable", async () => {
    mocks.partitionIntake
      .mockResolvedValueOnce({
        accepted: [{ ...ref(1), labelIds: ["INBOX"] }],
        excluded: [],
        policy: { mode: "AllExcept", labelIds: [] },
      })
      .mockRejectedValueOnce(new Error("policy read unavailable"));

    await expect(
      drainGmailReconBridge({
        orgId: "org-a",
        connectionId: "connection-a",
        historyId: "101",
        messages: [ref(1)],
      })
    ).rejects.toMatchObject({ code: "processing_failed" });

    expect(mocks.processEmail).not.toHaveBeenCalled();
    expect(
      mocks.ledgers.get(ledgerKey("connection-a", "message-1"))
    ).toMatchObject({ status: "Failed", attempts: 1 });
  });

  it("uses the resolved tenant OAuth connection and makes a replay a no-op", async () => {
    const message = ref(1);
    await drainGmailReconBridge({
      orgId: "org-a",
      connectionId: "connection-a",
      historyId: "101",
      messages: [message],
    });

    expect(mocks.gmailFetch).toHaveBeenCalledWith(
      "org-a",
      "connection-a",
      "/messages/message-1?format=raw&fields=id%2CthreadId%2ClabelIds%2Craw"
    );
    expect(mocks.processEmail).toHaveBeenCalledWith(
      "org-a",
      expect.any(Buffer),
      expect.any(Set),
      [],
      { remaining: 2 },
      expect.any(Date),
      "gmail:connection-a:message-1",
      {
        agentFailureMode: "throw",
        aiTimeBudget: { remainingMs: 180_000 },
        gmailSource: {
          connectionId: "connection-a",
          messageId: "message-1",
          threadId: "thread-1",
        },
      }
    );
    expect(
      mocks.ledgers.get(ledgerKey("connection-a", "message-1"))
    ).toMatchObject({
      orgId: "org-a",
      gmailHistoryId: "101",
      status: "Processed",
      attempts: 1,
    });

    await drainGmailReconBridge({
      orgId: "org-a",
      connectionId: "connection-a",
      historyId: "101",
      messages: [message],
    });
    expect(mocks.gmailFetch).toHaveBeenCalledTimes(1);
    expect(mocks.processEmail).toHaveBeenCalledTimes(1);
  });

  it("drains a large history prefix in bounded, idempotent deliveries", async () => {
    const messages = [ref(1), ref(2), ref(3), ref(4)];
    await expect(
      drainGmailReconBridge({
        orgId: "org-a",
        connectionId: "connection-a",
        historyId: "104",
        messages,
      })
    ).rejects.toMatchObject({ code: "delivery_limit" });
    expect(mocks.processEmail).toHaveBeenCalledTimes(3);
    const deliveryBudgets = mocks.processEmail.mock.calls
      .slice(0, 3)
      .map((args) => (args[7] as { aiTimeBudget: object }).aiTimeBudget);
    expect(new Set(deliveryBudgets)).toHaveProperty("size", 1);
    const documentBudgets = mocks.processEmail.mock.calls
      .slice(0, 3)
      .map((args) => args[4]);
    expect(new Set(documentBudgets)).toHaveProperty("size", 1);

    await expect(
      drainGmailReconBridge({
        orgId: "org-a",
        connectionId: "connection-a",
        historyId: "104",
        messages,
      })
    ).resolves.toBeUndefined();
    expect(mocks.processEmail).toHaveBeenCalledTimes(4);
    expect(
      [...mocks.ledgers.values()].map((row) => row.status)
    ).toEqual(["Processed", "Processed", "Processed", "Processed"]);
  });

  it("does not claim another message when the route-wide deadline cannot cover it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-14T12:00:00.000Z"));
    try {
      const startedAt = Date.now();
      mocks.processEmail.mockImplementationOnce(async () => {
        vi.setSystemTime(new Date(Date.now() + 180_000));
        return {
          uid: 0,
          tier: 1,
          parsed: 1,
          needsReview: false,
        };
      });

      await expect(
        drainGmailReconBridge({
          orgId: "org-a",
          connectionId: "connection-a",
          historyId: "103",
          messages: [ref(1), ref(2), ref(3)],
          deadlineAtMs: startedAt + 270_000,
        })
      ).rejects.toMatchObject({ code: "deadline_reached" });

      expect(mocks.processEmail).toHaveBeenCalledTimes(1);
      expect(mocks.ledgers.has(ledgerKey("connection-a", "message-1"))).toBe(
        true
      );
      expect(mocks.ledgers.has(ledgerKey("connection-a", "message-2"))).toBe(
        false
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces an exhausted message in Agent Inbox without storing its body", async () => {
    const message = ref(9);
    mocks.ledgers.set(ledgerKey("connection-a", message.id), {
      id: "ledger-9",
      orgId: "org-a",
      gmailConnectionId: "connection-a",
      gmailMessageId: message.id,
      gmailThreadId: message.threadId,
      gmailHistoryId: "109",
      status: "Failed",
      attempts: 3,
      lastErrorCode: "Error",
      processedAt: null,
      updatedAt: new Date(),
    });

    await drainGmailReconBridge({
      orgId: "org-a",
      connectionId: "connection-a",
      historyId: "109",
      messages: [message],
    });

    expect(mocks.gmailFetch).not.toHaveBeenCalled();
    expect(mocks.actions).toHaveLength(1);
    // R11: the card is an `InboxItem`, so the assertion names the SPINE's
    // columns. `sourceAgent` is the dedupeKey namespace ("recon"); the legacy
    // "reconciliation" survives only as this agent's `AgentRun` identity. The
    // body-exclusion checks below are the load-bearing ones and are unchanged —
    // the whole point of this card is that it surfaces the message WITHOUT
    // storing its contents.
    expect(mocks.actions[0]).toMatchObject({
      orgId: "org-a",
      sourceAgent: "recon",
      kind: "recon_needs_review",
      entityType: "GmailMessage",
      sourceId: "gmail:connection-a:message-9",
    });
    expect(mocks.actions[0]).not.toHaveProperty("body");
    expect(JSON.stringify(mocks.actions[0]?.proposedArgs)).not.toContain("Payment");
    expect(
      mocks.ledgers.get(ledgerKey("connection-a", message.id))
    ).toMatchObject({ status: "Review", attempts: 3 });
  });

  it("retries transient intake failures and makes the third failure a terminal Review", async () => {
    const message = ref(7);
    mocks.processEmail.mockRejectedValue(
      new Error("reasoning provider unavailable")
    );

    for (const attempt of [1, 2]) {
      await expect(
        drainGmailReconBridge({
          orgId: "org-a",
          connectionId: "connection-a",
          historyId: "107",
          messages: [message],
        })
      ).rejects.toMatchObject({ code: "processing_failed" });
      expect(
        mocks.ledgers.get(ledgerKey("connection-a", message.id))
      ).toMatchObject({
        status: "Failed",
        attempts: attempt,
      });
      expect(mocks.actions).toHaveLength(0);
    }

    await expect(
      drainGmailReconBridge({
        orgId: "org-a",
        connectionId: "connection-a",
        historyId: "107",
        messages: [message],
      })
    ).resolves.toBeUndefined();

    expect(mocks.processEmail).toHaveBeenCalledTimes(3);
    expect(mocks.actions).toHaveLength(1);
    expect(mocks.actions[0]).toMatchObject({
      kind: "recon_needs_review",
      sourceId: "gmail:connection-a:message-7",
    });
    expect(
      mocks.ledgers.get(ledgerKey("connection-a", message.id))
    ).toMatchObject({
      status: "Review",
      attempts: 3,
      lastErrorCode: "attempts_exhausted",
    });
  });

  it("does not process a provider reference that conflicts with its tenant ledger", async () => {
    const message = ref(2);
    mocks.ledgers.set(ledgerKey("connection-a", message.id), {
      id: "ledger-2",
      orgId: "org-a",
      gmailConnectionId: "connection-a",
      gmailMessageId: message.id,
      gmailThreadId: "different-thread",
      gmailHistoryId: "102",
      status: "Processed",
      attempts: 1,
      lastErrorCode: null,
      processedAt: new Date(),
      updatedAt: new Date(),
    });

    await expect(
      drainGmailReconBridge({
        orgId: "org-a",
        connectionId: "connection-a",
        historyId: "102",
        messages: [message],
      })
    ).rejects.toBeInstanceOf(GmailReconBridgeRetryableError);
    expect(mocks.gmailFetch).not.toHaveBeenCalled();
    expect(mocks.processEmail).not.toHaveBeenCalled();
  });
});
