import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logAction: vi.fn(),
  checkRateLimit: vi.fn(),
  createJob: vi.fn(),
}));
const tx = { ingestionJob: { create: mocks.createJob } };

vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
  systemActor: (orgId: string, label: string, telegramId?: number) => ({
    orgId,
    userId: `system:${label}:${telegramId}`,
    email: `${label}@system.local`,
    role: "system",
  }),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, run: (client: typeof tx) => unknown) => run(tx),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => mocks.checkRateLimit(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/ai/intent", () => ({ extractIntent: vi.fn() }));
vi.mock("@/lib/telegram/intents", () => ({ executeIntent: vi.fn() }));
vi.mock("@/lib/telegram/idempotency", () => ({ claimUpdate: vi.fn() }));
vi.mock("@/lib/telegram/send", () => ({ sendWorkingDraft: vi.fn() }));
vi.mock("@/lib/telegram/ingest", () => ({
  MAX_FILE_BYTES: 10 * 1024 * 1024,
  downloadByFileId: vi.fn(),
  ingestDocument: vi.fn(),
}));

import { handleDocument } from "@/lib/telegram/handlers";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.createJob.mockResolvedValue({ id: "job-a" });
});

describe("Telegram document queue audit receipt", () => {
  it("receipts the persistent queue row in the same tenant transaction", async () => {
    const reply = vi.fn(async () => ({}));
    await handleDocument({
      orgId: "org-a",
      tgRole: "owner",
      from: { id: 555 },
      chat: { id: 777 },
      update: { update_id: 42 },
      message: {
        document: {
          file_id: "provider-file-a",
          file_unique_id: "unique-a",
          file_name: "rate-con.pdf",
          mime_type: "application/pdf",
          file_size: 2048,
        },
      },
      reply,
    } as never);

    expect(mocks.createJob).toHaveBeenCalledWith({
      data: {
        orgId: "org-a",
        updateId: BigInt(42),
        fileId: "provider-file-a",
        chatId: "777",
        kind: "document",
        mimeType: "application/pdf",
        filename: "rate-con.pdf",
        status: "Pending",
        mediaGroupId: null,
      },
      select: { id: true },
    });
    expect(mocks.logAction).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "system:telegram:555" }),
      {
        action: "ingestionJob.enqueue.telegram",
        entityType: "IngestionJob",
        entityId: "job-a",
        changes: {
          after: {
            kind: "document",
            status: "Pending",
            albumMember: false,
          },
        },
        route: "telegram document upload",
      },
      tx
    );
  });
});
