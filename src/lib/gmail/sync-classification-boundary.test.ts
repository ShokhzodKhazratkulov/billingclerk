import { beforeEach, describe, expect, it, vi } from "vitest";

interface ClassificationUpdateArgs {
  data?: { status?: string };
  [key: string]: unknown;
}

const mocks = vi.hoisted(() => {
  const rows = new Map<
    string,
    { id: string; status: string; attempts: number; updatedAt: Date }
  >();
  const tx = {
    gmailClassification: {
      findFirst: vi.fn(
        async ({ where }: { where: { gmailMessageId: string } }) =>
          rows.get(where.gmailMessageId) ?? null
      ),
      createMany: vi.fn(
        async ({ data }: { data: { gmailMessageId: string } }) => {
          rows.set(data.gmailMessageId, {
            id: `claim-${data.gmailMessageId}`,
            status: "Processing",
            attempts: 1,
            updatedAt: new Date(),
          });
          return { count: 1 };
        }
      ),
      updateMany: vi.fn(async (args: ClassificationUpdateArgs) => {
        void args;
        return { count: 1 };
      }),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  return {
    rows,
    tx,
    classify: vi.fn(),
    applyLabel: vi.fn(),
    getMessage: vi.fn(),
    readPolicy: vi.fn(),
    readLabels: vi.fn(),
    captureError: vi.fn(),
  };
});

vi.mock("@/lib/with-org", () => ({
  withOrg: async (_orgId: string, run: (tx: typeof mocks.tx) => unknown) =>
    run(mocks.tx),
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/gmail/client", () => ({ gmailFetch: vi.fn() }));
vi.mock("@/lib/gmail/classify", () => ({
  classifyGmailMessage: mocks.classify,
}));
vi.mock("@/lib/gmail/labels", () => ({
  ensureGmailCategoryLabels: vi.fn(),
  applyGmailCategoryLabel: mocks.applyLabel,
}));
vi.mock("@/lib/gmail/messages", () => ({
  getGmailMessageForClassification: mocks.getMessage,
}));
vi.mock("@/lib/gmail/intake-policy", () => ({
  readGmailIntakePolicy: mocks.readPolicy,
  readGmailMessageLabels: mocks.readLabels,
  partitionGmailMessageRefsByIntake: vi.fn(),
}));
vi.mock("@/lib/gmail/sync-health", () => ({
  updateGmailSyncHealth: vi.fn(),
}));

import { classifyGmailMessageRef } from "@/lib/gmail/sync";

const policy = { mode: "AllExcept" as const, labelIds: [] };
const labels = new Map([["billing" as const, "label-billing"]]);

function classify(message = { id: "message-a", threadId: "thread-a" }) {
  return classifyGmailMessageRef({
    orgId: "org-a",
    connectionId: "connection-a",
    message,
    labels,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows.clear();
  mocks.getMessage.mockResolvedValue({
    id: "message-a",
    threadId: "thread-a",
    subject: "Payment",
    from: "broker@example.test",
    bodyText: "ACH sent",
    labelIds: ["INBOX"],
  });
  mocks.readPolicy.mockResolvedValue(policy);
  mocks.readLabels.mockResolvedValue(["INBOX"]);
  mocks.classify.mockResolvedValue({
    category: "billing",
    confidence: 0.95,
    reasoning: "Payment confirmation.",
  });
  mocks.applyLabel.mockResolvedValue("label-billing");
});

describe("Gmail classification side-effect boundary", () => {
  it("revalidates authoritative labels and policy after AI before applying", async () => {
    await expect(classify()).resolves.toEqual({
      outcome: "classified",
      terminal: true,
    });
    expect(mocks.readPolicy).toHaveBeenCalledTimes(2);
    expect(mocks.readLabels).toHaveBeenCalledWith(
      "org-a",
      "connection-a",
      { id: "message-a", threadId: "thread-a" }
    );
    expect(mocks.applyLabel).toHaveBeenCalledTimes(1);
  });

  it("keeps a tenant-policy read failure retryable without a Gmail label", async () => {
    const failure = new Error("tenant settings unavailable");
    mocks.readPolicy.mockRejectedValueOnce(failure);

    await expect(classify()).rejects.toBe(failure);
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.applyLabel).not.toHaveBeenCalled();
    expect(mocks.tx.gmailClassification.updateMany).toHaveBeenCalledWith({
      where: {
        id: "claim-message-a",
        orgId: "org-a",
        status: "Processing",
      },
      data: {
        status: "Failed",
        lastErrorCode: "classification_intake_unverified",
      },
    });
  });

  it("honors policy narrowing during AI and releases the unmodified claim", async () => {
    mocks.readPolicy
      .mockResolvedValueOnce(policy)
      .mockResolvedValueOnce({ mode: "OnlySelected", labelIds: [] });

    await expect(classify()).resolves.toEqual({
      outcome: "skipped",
      terminal: true,
    });
    expect(mocks.classify).toHaveBeenCalledTimes(1);
    expect(mocks.applyLabel).not.toHaveBeenCalled();
    expect(mocks.tx.gmailClassification.deleteMany).toHaveBeenCalledWith({
      where: {
        id: "claim-message-a",
        orgId: "org-a",
        status: "Processing",
      },
    });
  });

  it("fails closed when the final policy revalidation is unavailable", async () => {
    const failure = new Error("policy changed but cannot be read");
    mocks.readPolicy
      .mockResolvedValueOnce(policy)
      .mockRejectedValueOnce(failure);

    await expect(classify()).rejects.toBe(failure);
    expect(mocks.classify).toHaveBeenCalledTimes(1);
    expect(mocks.applyLabel).not.toHaveBeenCalled();
    expect(mocks.tx.gmailClassification.updateMany).toHaveBeenCalledWith({
      where: {
        id: "claim-message-a",
        orgId: "org-a",
        status: "Processing",
      },
      data: {
        status: "Failed",
        lastErrorCode: "classification_intake_revalidation_failed",
      },
    });
  });

  it.each([
    ["message id", { id: "message-b", threadId: "thread-a" }],
    ["thread id", { id: "message-a", threadId: "thread-b" }],
  ])("rejects a mismatched provider %s without terminal side effects", async (
    _name,
    providerMessage
  ) => {
    mocks.getMessage.mockResolvedValueOnce({
      ...providerMessage,
      subject: "Payment",
      from: "broker@example.test",
      bodyText: "ACH sent",
      labelIds: ["INBOX"],
    });

    await expect(classify()).rejects.toThrow(
      "Gmail message identity changed before classification"
    );
    expect(mocks.classify).not.toHaveBeenCalled();
    expect(mocks.applyLabel).not.toHaveBeenCalled();
    const terminalWrites = mocks.tx.gmailClassification.updateMany.mock.calls
      .map(([args]) => args)
      .filter(
        (args) =>
          args.data?.status === "Applied" || args.data?.status === "Review"
      );
    expect(terminalWrites).toEqual([]);
  });

  it("turns an unexpected model failure into a revalidated AI Review result", async () => {
    mocks.classify.mockRejectedValueOnce(new Error("model transport failed"));

    await expect(classify()).resolves.toEqual({
      outcome: "review",
      terminal: true,
    });
    expect(mocks.readPolicy).toHaveBeenCalledTimes(2);
    expect(mocks.applyLabel).toHaveBeenCalledWith(
      expect.objectContaining({ category: "ai-review" })
    );
    expect(mocks.tx.gmailClassification.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "Review" }),
      })
    );
  });
});
