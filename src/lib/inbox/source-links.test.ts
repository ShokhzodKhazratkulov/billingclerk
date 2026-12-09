import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { inboxSourceLinksForRows } from "./source-links";

const actor = {
  orgId: "org-1",
  userId: "user-1",
  email: "user@example.com",
  role: "admin",
};

function transaction(overrides: {
  evidence?: readonly Record<string, unknown>[];
  financials?: readonly Record<string, unknown>[];
  documents?: readonly Record<string, unknown>[];
  loads?: readonly Record<string, unknown>[];
  gmailReceipts?: readonly Record<string, unknown>[];
  gmailDocumentSources?: readonly Record<string, unknown>[];
  gmailConnections?: readonly Record<string, unknown>[];
} = {}): Prisma.TransactionClient {
  return {
    paymentEvidence: {
      findMany: vi.fn().mockResolvedValue(overrides.evidence ?? []),
    },
    financials: {
      findMany: vi.fn().mockResolvedValue(overrides.financials ?? []),
    },
    document: {
      findMany: vi.fn().mockResolvedValue(overrides.documents ?? []),
    },
    load: {
      findMany: vi.fn().mockResolvedValue(overrides.loads ?? []),
    },
    gmailReconIngestion: {
      findMany: vi.fn().mockResolvedValue(overrides.gmailReceipts ?? []),
    },
    gmailDocumentSource: {
      findMany: vi.fn().mockResolvedValue(overrides.gmailDocumentSources ?? []),
    },
    gmailConnection: {
      findMany: vi.fn().mockResolvedValue(overrides.gmailConnections ?? []),
    },
  } as unknown as Prisma.TransactionClient;
}

describe("inbox source links", () => {
  it("opens the exact load, exact connected Gmail thread, and actual document load", async () => {
    const tx = transaction({
      evidence: [
        {
          id: "evidence-1",
          matchedFinancialsId: "financials-1",
          sourceDocumentId: "email-document",
          rawExtract: {
            gmailConnectionId: "connection-1",
            gmailMessageId: "message-1",
            gmailThreadId: "thread-1",
          },
        },
      ],
      financials: [{ id: "financials-1", loadId: "load-primary" }],
      documents: [
        { id: "ratecon-1", loadId: "load-secondary", filename: "Rate Con 442.pdf" },
        { id: "email-document", loadId: null, filename: "Payment received.eml" },
      ],
      loads: [
        { id: "load-primary", loadNumber: "442-A" },
        { id: "load-secondary", loadNumber: "442-B" },
      ],
      gmailReceipts: [
        {
          gmailConnectionId: "connection-1",
          gmailMessageId: "message-1",
          gmailThreadId: "thread-1",
        },
      ],
      gmailDocumentSources: [
        {
          documentId: "email-document",
          gmailConnectionId: "connection-1",
          gmailMessageId: "message-1",
          gmailThreadId: "thread-1",
          documentSha256: "a".repeat(64),
          gmailRawSha256: "a".repeat(64),
          document: { sha256: "a".repeat(64) },
        },
      ],
      gmailConnections: [
        {
          id: "connection-1",
          connectedByUserId: "connector-1",
          accessMode: "Everyone",
          inboxGrants: [],
        },
      ],
    });

    const links = await inboxSourceLinksForRows(
      tx,
      "org-1",
      [
        {
          id: "payment-card",
          proposedArgs: {},
          loadId: null,
          financialsId: null,
          evidenceId: "evidence-1",
        },
        {
          id: "verify-card",
          proposedArgs: { docId: "ratecon-1" },
          loadId: "load-primary",
          financialsId: null,
          evidenceId: null,
        },
      ],
      actor
    );

    expect(links.get("payment-card")).toEqual([
      {
        kind: "billing",
        label: "Open load 442-A",
        href: "/billing?load=load-primary",
      },
      {
        kind: "email",
        label: "Open source email",
        href: "/emails?account=connection-1&thread_id=thread-1",
      },
      {
        kind: "document",
        label: "Open source document",
        href: "/api/recon-agent/items/payment-card/document",
      },
    ]);
    expect(links.get("verify-card")).toEqual([
      {
        kind: "billing",
        label: "Open load 442-A",
        href: "/billing?load=load-primary",
      },
      {
        kind: "document",
        label: "Open Rate Con 442.pdf",
        href: "/api/loads/load-secondary/documents?download=ratecon-1",
      },
    ]);
  });

  it("does not trust a payload Gmail id without a matching API-ingestion receipt", async () => {
    const links = await inboxSourceLinksForRows(
      transaction(),
      "org-1",
      [
        {
          id: "card-1",
          proposedArgs: {
            gmailConnectionId: "made-up-connection",
            gmailMessageId: "made-up-message",
            gmailThreadId: "made-up-thread",
          },
          loadId: null,
          financialsId: null,
          evidenceId: null,
        },
      ],
      actor
    );
    expect(links.get("card-1")).toEqual([]);
  });
});
