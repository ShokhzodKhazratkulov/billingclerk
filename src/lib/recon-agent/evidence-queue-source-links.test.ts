import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  withOrg: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => mocks.withOrg(...args),
}));

import { getEvidenceQueue } from "./evidence-queue";

const receivedAt = new Date("2026-08-19T12:00:00.000Z");
const actor = {
  orgId: "org-a",
  userId: "user-a",
  email: "user@example.com",
  role: "admin",
};

function transaction(): Prisma.TransactionClient {
  const realDocumentIds = new Set(["document-present", "document-from-linked-evidence"]);
  return {
    paymentEvidence: {
      count: vi.fn().mockResolvedValue(2),
      findMany: vi.fn().mockImplementation((args: {
        select?: { createdAt?: boolean };
      }) => {
        if (args.select?.createdAt) {
          return Promise.resolve([
            {
              id: "evidence-present",
              payerLabel: "Acme",
              claimedRef: "LOAD-1",
              amountCents: 50_000,
              evidenceDate: null,
              rawExtract: {
                gmailConnectionId: "connection-1",
                gmailMessageId: "message-1",
                gmailThreadId: "thread-1",
              },
              parsedBy: "adapter:test",
              status: "unmatched",
              method: "email-attachment",
              matchedFinancialsId: null,
              sourceDocumentId: "document-present",
              createdAt: receivedAt,
            },
            {
              id: "evidence-orphan",
              payerLabel: "Acme",
              claimedRef: "LOAD-2",
              amountCents: 40_000,
              evidenceDate: null,
              rawExtract: {},
              parsedBy: "adapter:test",
              status: "unmatched",
              method: "email",
              matchedFinancialsId: null,
              sourceDocumentId: "document-missing",
              createdAt: receivedAt,
            },
          ]);
        }
        return Promise.resolve([
          {
            id: "linked-evidence",
            sourceDocumentId: "document-from-linked-evidence",
          },
        ]);
      }),
    },
    inboxItem: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: "needs-review-orphan",
          proposedArgs: { documentId: "document-missing" },
          createdAt: receivedAt,
          state: "Open",
        },
        {
          id: "needs-review-linked",
          proposedArgs: { evidenceId: "linked-evidence" },
          createdAt: receivedAt,
          state: "Open",
        },
      ]),
    },
    document: {
      findMany: vi.fn().mockImplementation((args: {
        where: { id: { in: string[] } };
      }) => Promise.resolve(
        args.where.id.in
          .filter((id) => realDocumentIds.has(id))
          .map((id) => ({ id }))
      )),
    },
    financials: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    gmailReconIngestion: {
      findMany: vi.fn().mockResolvedValue([
        {
          gmailConnectionId: "connection-1",
          gmailMessageId: "message-1",
          gmailThreadId: "thread-1",
        },
      ]),
    },
    gmailDocumentSource: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    gmailConnection: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: "connection-1",
          connectedByUserId: "connector-1",
          accessMode: "Everyone",
          inboxGrants: [],
        },
      ]),
    },
  } as unknown as Prisma.TransactionClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  const tx = transaction();
  mocks.withOrg.mockImplementation(
    (_orgId: string, work: (client: Prisma.TransactionClient) => unknown) => work(tx)
  );
});

describe("evidence queue source links", () => {
  it("emits only corroborated Gmail and real org-owned document links", async () => {
    const result = await getEvidenceQueue("org-a", { limit: 20 }, actor);
    const byId = new Map(result.rows.map((row) => [row.id, row]));

    expect(byId.get("ev:evidence-present")).toMatchObject({
      emailHref: "/emails?account=connection-1&thread_id=thread-1",
      originalHref: "/api/recon-agent/evidence/evidence-present/document",
      hasOriginal: true,
    });
    expect(byId.get("ev:evidence-orphan")).toMatchObject({
      emailHref: null,
      originalHref: null,
      hasOriginal: false,
    });
    expect(byId.get("nr:needs-review-orphan")).toMatchObject({
      originalHref: null,
      hasOriginal: false,
    });
    expect(byId.get("nr:needs-review-linked")).toMatchObject({
      originalHref: "/api/recon-agent/items/needs-review-linked/document",
      hasOriginal: true,
    });
  });
});
