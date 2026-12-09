import { beforeEach, describe, expect, it, vi } from "vitest";

interface EvidenceRow {
  id: string;
  orgId: string;
  status: string;
  method: string;
  sourceDocumentId: string | null;
  sourceBrokerReplyId: string | null;
  matchedFinancialsId: string | null;
}

interface CardRow {
  id: string;
  orgId: string;
  sourceAgent: string;
  sourceType: string;
  sourceId: string;
  kind: string;
  state: string;
  executionState: string;
  outcomeCode?: string | null;
}

let evidence: EvidenceRow[] = [];
let cards: CardRow[] = [];
let audits: Array<Record<string, unknown>> = [];

function matchesEvidence(row: EvidenceRow, where: Record<string, unknown>): boolean {
  const ids = (where.id as { in?: string[] } | undefined)?.in;
  const statuses = (where.status as { in?: string[] } | undefined)?.in;
  const status = typeof where.status === "string" ? where.status : undefined;
  return (
    row.orgId === where.orgId &&
    (ids === undefined || ids.includes(row.id)) &&
    (statuses === undefined || statuses.includes(row.status)) &&
    (status === undefined || row.status === status) &&
    (where.method === undefined || row.method === where.method) &&
    (where.sourceDocumentId !== null || row.sourceDocumentId === null) &&
    (where.sourceBrokerReplyId !== null || row.sourceBrokerReplyId === null)
  );
}

const fakeTx = {
  paymentEvidence: {
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      evidence.filter((row) => matchesEvidence(row, where)).map((row) => ({ id: row.id })),
    updateManyAndReturn: async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const changed: Array<{ id: string }> = [];
      for (const row of evidence) {
        if (!matchesEvidence(row, where)) continue;
        row.status = data.status as string;
        row.matchedFinancialsId = data.matchedFinancialsId as string | null;
        changed.push({ id: row.id });
      }
      return changed;
    },
  },
  inboxItem: {
    findMany: async ({ where }: { where: Record<string, unknown> }) => {
      const sourceIds = (where.sourceId as { in?: string[] } | undefined)?.in;
      const excludedState = (where.state as { not?: string } | undefined)?.not;
      return cards
        .filter(
          (row) =>
            row.orgId === where.orgId &&
            row.sourceAgent === where.sourceAgent &&
            row.sourceType === where.sourceType &&
            (sourceIds === undefined || sourceIds.includes(row.sourceId)) &&
            (excludedState === undefined || row.state !== excludedState)
        )
        .map(({ id, kind, sourceId }) => ({ id, kind, sourceId }));
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const allowedStates = (where.state as { in?: string[] } | undefined)?.in;
      const row = cards.find(
        (candidate) =>
          candidate.orgId === where.orgId &&
          candidate.id === where.id &&
          (allowedStates === undefined || allowedStates.includes(candidate.state))
      );
      if (!row) return { count: 0 };
      row.state = data.state as string;
      row.executionState = data.executionState as string;
      row.outcomeCode = data.outcomeCode as string;
      return { count: 1 };
    },
  },
  auditLog: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      audits.push(data);
      return { id: `audit-${audits.length}` };
    },
  },
};

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  systemActor: (orgId: string, label: string) => ({
    orgId,
    userId: `system:${label}`,
    email: `${label}@system.local`,
    role: "system",
  }),
  buildAuditLogData: (
    actor: { orgId: string; userId: string },
    input: Record<string, unknown>
  ) => ({ orgId: actor.orgId, userId: actor.userId, ...input }),
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: typeof fakeTx) => unknown) => fn(fakeTx),
}));

import {
  archiveSourceUnavailableEvidence,
  findActiveSourceUnavailableEvidenceIds,
} from "./source-unavailable";

function row(overrides: Partial<EvidenceRow> = {}): EvidenceRow {
  return {
    id: "ev-1",
    orgId: "org-1",
    status: "unmatched",
    method: "manual-paste",
    sourceDocumentId: null,
    sourceBrokerReplyId: null,
    matchedFinancialsId: "fin-derived",
    ...overrides,
  };
}

function card(overrides: Partial<CardRow> = {}): CardRow {
  return {
    id: "card-1",
    orgId: "org-1",
    sourceAgent: "recon",
    sourceType: "payment-evidence",
    sourceId: "ev-1",
    kind: "recon_unmatched",
    state: "Open",
    executionState: "NotStarted",
    ...overrides,
  };
}

beforeEach(() => {
  evidence = [];
  cards = [];
  audits = [];
});

describe("source-unavailable evidence boundary", () => {
  it("finds active source-less rows for every transport label, including matched ones", async () => {
    evidence = [
      row({ id: "unmatched" }),
      row({ id: "matched", status: "matched" }),
      row({ id: "consumed", status: "consumed" }),
      row({ id: "email", method: "email" }),
      row({ id: "attachment", method: "email-attachment" }),
      row({ id: "documented", sourceDocumentId: "doc-1" }),
      row({ id: "other-org", orgId: "org-2" }),
    ];

    await expect(findActiveSourceUnavailableEvidenceIds("org-1")).resolves.toEqual([
      "unmatched",
      "matched",
      "email",
      "attachment",
    ]);
  });

  it("archives source-less connected-email evidence even when its method claims email", async () => {
    evidence = [row({ method: "email" })];
    cards = [card()];

    const result = await archiveSourceUnavailableEvidence("org-1", ["ev-1"]);

    expect(result).toMatchObject({ archived: 1, cardsClosed: 1 });
    expect(evidence[0]).toMatchObject({
      status: "source_unavailable",
      matchedFinancialsId: null,
    });
  });

  it("archives with the guarded predicate, clears derived exposure, closes the card, and audits both", async () => {
    evidence = [row()];
    cards = [card()];

    const result = await archiveSourceUnavailableEvidence("org-1", ["ev-1"], new Date(0));

    expect(result).toEqual({
      archived: 1,
      evidenceIds: ["ev-1"],
      cardsClosed: 1,
      cardsDeferred: 0,
    });
    expect(evidence[0]).toMatchObject({
      status: "source_unavailable",
      matchedFinancialsId: null,
    });
    expect(cards[0]).toMatchObject({
      state: "Resolved",
      executionState: "Verified",
      outcomeCode: "source_unavailable",
    });
    expect(audits.map((audit) => audit.action)).toEqual([
      "payment_evidence.archived_source_unavailable",
      "inbox.payment_evidence.source_unavailable",
    ]);
  });

  it("does not overwrite a consumed row or close its unrelated stale card", async () => {
    evidence = [row({ status: "consumed" })];
    cards = [card()];

    const result = await archiveSourceUnavailableEvidence("org-1", ["ev-1"]);

    expect(result).toEqual({
      archived: 0,
      evidenceIds: [],
      cardsClosed: 0,
      cardsDeferred: 0,
    });
    expect(evidence[0].status).toBe("consumed");
    expect(cards[0].state).toBe("Open");
  });

  it("never settles a card held by a live Processing command", async () => {
    evidence = [row({ status: "source_unavailable", matchedFinancialsId: null })];
    cards = [card({ state: "Processing", executionState: "Effected" })];

    const result = await archiveSourceUnavailableEvidence("org-1", ["ev-1"]);

    expect(result).toMatchObject({ archived: 0, cardsClosed: 0, cardsDeferred: 1 });
    expect(cards[0]).toMatchObject({ state: "Processing", executionState: "Effected" });
    expect(audits).toEqual([]);
  });
});
