import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { sha256Hex } from "@/lib/content-hash";

const mocks = vi.hoisted(() => ({
  withOrg: vi.fn(),
  gmailFetch: vi.fn(),
  getDocumentStream: vi.fn(),
  isOrgNamespacedKey: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => mocks.withOrg(...args),
}));
vi.mock("@/lib/gmail/client", () => ({
  gmailFetch: (...args: unknown[]) => mocks.gmailFetch(...args),
}));
vi.mock("@/lib/storage", () => ({
  getDocumentStream: (...args: unknown[]) => mocks.getDocumentStream(...args),
  isOrgNamespacedKey: (...args: unknown[]) => mocks.isOrgNamespacedKey(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => mocks.captureError(...args),
}));

import {
  backfillGmailDocumentSources,
  GmailDocumentSourceConflictError,
  recordGmailDocumentSource,
  rfcMessageIdSearchToken,
} from "./document-source";

const raw = Buffer.from(
  "From: payer@example.com\r\n" +
    "Message-ID: <payment-1@example.com>\r\n" +
    "Subject: Payment\r\n\r\nPaid."
);

function transaction(overrides: {
  documentSha?: string;
  inserted?: number;
  persisted?: Record<string, unknown> | null;
  candidates?: readonly Record<string, unknown>[];
  remaining?: number;
} = {}): Prisma.TransactionClient {
  const documentSha = overrides.documentSha ?? sha256Hex(raw);
  return {
    document: {
      findFirst: vi.fn().mockResolvedValue({
        id: "document-a",
        createdAt: new Date("2026-08-19T00:00:00.000Z"),
        sha256: documentSha,
      }),
      findMany: vi.fn().mockResolvedValue(overrides.candidates ?? []),
      count: vi.fn().mockResolvedValue(overrides.remaining ?? 0),
    },
    gmailDocumentSource: {
      createMany: vi.fn().mockResolvedValue({ count: overrides.inserted ?? 1 }),
      findFirst: vi.fn().mockResolvedValue(
        overrides.persisted === undefined
          ? {
              gmailConnectionId: "connection-a",
              gmailMessageId: "message-a",
              gmailThreadId: "thread-a",
              documentSha256: documentSha,
              gmailRawSha256: documentSha,
            }
          : overrides.persisted
      ),
    },
  } as unknown as Prisma.TransactionClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isOrgNamespacedKey.mockReturnValue(true);
});

describe("Gmail archived-document provenance", () => {
  it("extracts one conservative RFC Message-ID search token", () => {
    expect(rfcMessageIdSearchToken(raw)).toBe("payment-1@example.com");
    expect(
      rfcMessageIdSearchToken(
        Buffer.from("Message-ID: injected value\r\n\r\nbody")
      )
    ).toBeNull();
  });

  it("records an exact-byte source with an atomic first-writer insert", async () => {
    const tx = transaction();
    mocks.withOrg.mockImplementation(
      (_orgId: string, work: (client: Prisma.TransactionClient) => unknown) => work(tx)
    );

    await expect(
      recordGmailDocumentSource({
        orgId: "org-a",
        documentId: "document-a",
        gmailSource: {
          connectionId: "connection-a",
          messageId: "message-a",
          threadId: "thread-a",
        },
        gmailRawSha256: sha256Hex(raw),
        verificationMethod: "gmail-api-intake",
        verifiedAt: new Date("2026-08-19T00:00:00.000Z"),
      })
    ).resolves.toBe("created");
    expect(tx.gmailDocumentSource.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true })
    );
  });

  it("rejects a SHA mismatch before any provenance write", async () => {
    const tx = transaction();
    mocks.withOrg.mockImplementation(
      (_orgId: string, work: (client: Prisma.TransactionClient) => unknown) => work(tx)
    );

    await expect(
      recordGmailDocumentSource({
        orgId: "org-a",
        documentId: "document-a",
        gmailSource: {
          connectionId: "connection-a",
          messageId: "message-a",
          threadId: "thread-a",
        },
        gmailRawSha256: "b".repeat(64),
        verificationMethod: "gmail-api-raw-sha256",
        verifiedAt: new Date(),
      })
    ).rejects.toThrow("do not match");
    expect(tx.gmailDocumentSource.createMany).not.toHaveBeenCalled();
  });

  it("never overwrites a conflicting winner of the provenance race", async () => {
    const tx = transaction({
      inserted: 0,
      persisted: {
        gmailConnectionId: "connection-a",
        gmailMessageId: "different-message",
        gmailThreadId: "different-thread",
        documentSha256: sha256Hex(raw),
        gmailRawSha256: sha256Hex(raw),
      },
    });
    mocks.withOrg.mockImplementation(
      (_orgId: string, work: (client: Prisma.TransactionClient) => unknown) => work(tx)
    );

    await expect(
      recordGmailDocumentSource({
        orgId: "org-a",
        documentId: "document-a",
        gmailSource: {
          connectionId: "connection-a",
          messageId: "message-a",
          threadId: "thread-a",
        },
        gmailRawSha256: sha256Hex(raw),
        verificationMethod: "gmail-api-raw-sha256",
        verifiedAt: new Date(),
      })
    ).rejects.toBeInstanceOf(GmailDocumentSourceConflictError);
  });

  it("backfills only after the Gmail candidate raw bytes match the archive", async () => {
    const tx = transaction({
      candidates: [
        {
          id: "document-a",
          key: "documents/org-a/2026/08/source.eml",
          sha256: sha256Hex(raw),
          sizeBytes: raw.length,
        },
      ],
    });
    mocks.withOrg.mockImplementation(
      (_orgId: string, work: (client: Prisma.TransactionClient) => unknown) => work(tx)
    );
    mocks.getDocumentStream.mockResolvedValue(Readable.from([raw]));
    mocks.gmailFetch
      .mockResolvedValueOnce({
        messages: [{ id: "message-a", threadId: "thread-a" }],
      })
      .mockResolvedValueOnce({
        id: "message-a",
        threadId: "thread-a",
        raw: raw.toString("base64url"),
      });

    await expect(
      backfillGmailDocumentSources({
        orgId: "org-a",
        connectionId: "connection-a",
        now: new Date("2026-08-19T00:00:00.000Z"),
      })
    ).resolves.toMatchObject({ scanned: 1, linked: 1, notFound: 0, failed: 0 });
    expect(tx.gmailDocumentSource.createMany).toHaveBeenCalledTimes(1);
  });

  it("does not write when Message-ID search finds different raw bytes", async () => {
    const tx = transaction({
      candidates: [
        {
          id: "document-a",
          key: "documents/org-a/2026/08/source.eml",
          sha256: sha256Hex(raw),
          sizeBytes: raw.length,
        },
      ],
      remaining: 1,
    });
    mocks.withOrg.mockImplementation(
      (_orgId: string, work: (client: Prisma.TransactionClient) => unknown) => work(tx)
    );
    mocks.getDocumentStream.mockResolvedValue(Readable.from([raw]));
    mocks.gmailFetch
      .mockResolvedValueOnce({
        messages: [{ id: "message-a", threadId: "thread-a" }],
      })
      .mockResolvedValueOnce({
        id: "message-a",
        threadId: "thread-a",
        raw: Buffer.from("different bytes").toString("base64url"),
      });

    await expect(
      backfillGmailDocumentSources({
        orgId: "org-a",
        connectionId: "connection-a",
        now: new Date(),
      })
    ).resolves.toMatchObject({ scanned: 1, linked: 0, notFound: 1, failed: 0 });
    expect(tx.gmailDocumentSource.createMany).not.toHaveBeenCalled();
  });

  it("fails closed when Gmail has more candidates than the bounded search inspects", async () => {
    const tx = transaction({
      candidates: [
        {
          id: "document-a",
          key: "documents/org-a/2026/08/source.eml",
          sha256: sha256Hex(raw),
          sizeBytes: raw.length,
        },
      ],
      remaining: 1,
    });
    mocks.withOrg.mockImplementation(
      (_orgId: string, work: (client: Prisma.TransactionClient) => unknown) => work(tx)
    );
    mocks.getDocumentStream.mockResolvedValue(Readable.from([raw]));
    mocks.gmailFetch.mockImplementation(
      (_orgId: string, _connectionId: string, path: string) =>
        path.startsWith("/messages?")
          ? Promise.resolve({
              messages: Array.from({ length: 10 }, (_, index) => ({
                id: `message-${index}`,
                threadId: `thread-${index}`,
              })),
              nextPageToken: "more",
            })
          : Promise.resolve({
              id: "different-message",
              threadId: "different-thread",
              raw: Buffer.from("different bytes").toString("base64url"),
            })
    );

    await expect(
      backfillGmailDocumentSources({
        orgId: "org-a",
        connectionId: "connection-a",
        now: new Date(),
      })
    ).resolves.toMatchObject({ scanned: 1, linked: 0, notFound: 0, failed: 1 });
    expect(tx.gmailDocumentSource.createMany).not.toHaveBeenCalled();
  });
});
