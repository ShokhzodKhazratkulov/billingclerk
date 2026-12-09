import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { resolveViewableGmailSources } from "./verified-document-source";

const actor = {
  orgId: "org-a",
  userId: "reader-a",
  email: "reader@example.com",
  role: "admin",
};

function tx(overrides: {
  documentSources?: readonly Record<string, unknown>[];
  receipts?: readonly Record<string, unknown>[];
  connections?: readonly Record<string, unknown>[];
} = {}): Prisma.TransactionClient {
  return {
    gmailDocumentSource: {
      findMany: vi.fn().mockResolvedValue(overrides.documentSources ?? []),
    },
    gmailReconIngestion: {
      findMany: vi.fn().mockResolvedValue(overrides.receipts ?? []),
    },
    gmailConnection: {
      findMany: vi.fn().mockResolvedValue(overrides.connections ?? []),
    },
  } as unknown as Prisma.TransactionClient;
}

const request = {
  key: "card-a",
  documentId: "document-a",
  claimedSource: null,
};

describe("verified Gmail document sources", () => {
  it("renders a byte-verified document source for a reader allowed to view the mailbox", async () => {
    const result = await resolveViewableGmailSources(
      tx({
        documentSources: [
          {
            documentId: "document-a",
            gmailConnectionId: "connection-a",
            gmailMessageId: "message-a",
            gmailThreadId: "thread-a",
            documentSha256: "a".repeat(64),
            gmailRawSha256: "a".repeat(64),
            document: { sha256: "a".repeat(64) },
          },
        ],
        connections: [
          {
            id: "connection-a",
            connectedByUserId: "connector-a",
            accessMode: "Everyone",
            inboxGrants: [],
          },
        ],
      }),
      actor,
      [request]
    );

    expect(result.get("card-a")).toEqual({
      connectionId: "connection-a",
      messageId: "message-a",
      threadId: "thread-a",
    });
  });

  it("does not expose a private mailbox source to another org member", async () => {
    const result = await resolveViewableGmailSources(
      tx({
        documentSources: [
          {
            documentId: "document-a",
            gmailConnectionId: "connection-a",
            gmailMessageId: "message-a",
            gmailThreadId: "thread-a",
            documentSha256: "a".repeat(64),
            gmailRawSha256: "a".repeat(64),
            document: { sha256: "a".repeat(64) },
          },
        ],
        connections: [
          {
            id: "connection-a",
            connectedByUserId: "different-user",
            accessMode: "Private",
            inboxGrants: [],
          },
        ],
      }),
      actor,
      [request]
    );

    expect(result.size).toBe(0);
  });

  it("keeps the exact ingestion-receipt fallback for pre-migration JSON pointers", async () => {
    const claimedSource = {
      connectionId: "connection-a",
      messageId: "message-a",
      threadId: "thread-a",
    };
    const result = await resolveViewableGmailSources(
      tx({
        receipts: [
          {
            gmailConnectionId: "connection-a",
            gmailMessageId: "message-a",
            gmailThreadId: "thread-a",
          },
        ],
        connections: [
          {
            id: "connection-a",
            connectedByUserId: "connector-a",
            accessMode: "Everyone",
            inboxGrants: [],
          },
        ],
      }),
      actor,
      [{ key: "card-a", documentId: null, claimedSource }]
    );

    expect(result.get("card-a")).toEqual(claimedSource);
  });

  it("fails closed if a drifted proof row carries unequal hashes", async () => {
    const result = await resolveViewableGmailSources(
      tx({
        documentSources: [
          {
            documentId: "document-a",
            gmailConnectionId: "connection-a",
            gmailMessageId: "message-a",
            gmailThreadId: "thread-a",
            documentSha256: "a".repeat(64),
            gmailRawSha256: "b".repeat(64),
            document: { sha256: "a".repeat(64) },
          },
        ],
      }),
      actor,
      [request]
    );

    expect(result.size).toBe(0);
  });

  it("fails closed if equal proof hashes no longer match the archived document", async () => {
    const result = await resolveViewableGmailSources(
      tx({
        documentSources: [
          {
            documentId: "document-a",
            gmailConnectionId: "connection-a",
            gmailMessageId: "message-a",
            gmailThreadId: "thread-a",
            documentSha256: "a".repeat(64),
            gmailRawSha256: "a".repeat(64),
            document: { sha256: "b".repeat(64) },
          },
        ],
      }),
      actor,
      [request]
    );

    expect(result.size).toBe(0);
  });
});
