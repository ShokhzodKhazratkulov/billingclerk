import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpToolContext } from "@/lib/mcp/tool-definition";
import type { McpSession } from "@/lib/mcp/session";

const mocks = vi.hoisted(() => ({ executeInboxAction: vi.fn() }));
vi.mock("@/lib/inbox/executor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inbox/executor")>();
  return { ...actual, executeInboxAction: mocks.executeInboxAction };
});

import { createDecideProposalTool } from "./decide-proposal";
import { createListPendingProposalsTool } from "./list-pending-proposals";
import { decideMcpInboxProposal } from "@/lib/mcp/decide-inbox-proposal";

const SESSION: McpSession = {
  userId: "user-1",
  email: "owner@example.com",
  orgId: "org-1",
  organizationName: "JKX Logistics LLC",
  membershipId: "membership-1",
  role: "owner",
  clientId: "client-1",
  grantId: "grant-1",
  capabilities: ["read", "write"],
};

const FULL_SESSION: McpSession = {
  ...SESSION,
  capabilities: ["read", "propose", "write", "full_inbox_v1"],
};

const ORIGINAL_CURSOR_SECRET = process.env.BETTER_AUTH_SECRET;

function baseContext(): Pick<McpToolContext, "session"> {
  return { session: SESSION };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-20T14:00:00.000Z"));
  process.env.BETTER_AUTH_SECRET = "mcp-pending-cursor-test-secret-0123456789";
});

afterAll(() => {
  if (ORIGINAL_CURSOR_SECRET === undefined) {
    delete process.env.BETTER_AUTH_SECRET;
  } else {
    process.env.BETTER_AUTH_SECRET = ORIGINAL_CURSOR_SECRET;
  }
});

describe("list_pending_proposals", () => {
  it("returns approved summaries and exact verified links without raw source bodies", async () => {
    const item = {
      id: "item-1",
      kind: "recon_mark_paid",
      reasonCode: "Unknown payer INV-402571 needs review",
      state: "Open",
      priorityTier: "Now",
      exposureCents: 304_138,
      exposureBasis: "evidence",
      version: 4,
      sourceFingerprint: "fp-current",
      proposedActionKey: "recon.book_payment",
      proposedArgs: {
        payerLabel: "Example Auto Auctions",
        claimedRef: "INV-402571",
        matchedLoadNumber: "00402571",
        evidenceAmountCents: 304_138,
      },
      loadId: "load-1",
      financialsId: "fin-1",
      evidenceId: "evidence-1",
    };
    const read = vi.fn(async (operation: Parameters<McpToolContext["read"]>[0]) =>
      operation({
        orgId: SESSION.orgId,
        db: {
          inboxItem: {
            findMany: vi.fn(async () => [item]),
            count: vi.fn(async (args: { where?: { exposureCents?: null } }) =>
              args.where?.exposureCents === null ? 0 : 1
            ),
          },
          mcpInboxProposal: {
            findMany: vi.fn(async () => []),
          },
        },
        searchLoadCandidates: vi.fn(),
        inboxSourceLinks: vi.fn(async () =>
          new Map([
            [
              item.id,
              [
                {
                  kind: "billing",
                  label: "Open load 00402571",
                  href: "/billing?load=load-1",
                },
                {
                  kind: "email",
                  label: "Open source email",
                  href: "/emails?account=gmail-1&thread_id=thread-1",
                },
              ],
            ],
          ])
        ),
      } as never)
    );
    const tool = createListPendingProposalsTool();
    const result = await tool.handler(
      { limit: 25 },
      { ...baseContext(), read } as McpToolContext
    );

    expect(result).toMatchObject({
      returned: 1,
      totalCount: 1,
      totals: { pendingCount: 1, unpricedCount: 0 },
      items: [
        {
          itemId: "item-1",
          exposureCents: 304_138,
          exposureFormatted: "$3,041.38",
          expectedVersion: 4,
          expectedFingerprint: "fp-current",
          suggestedActionId: "recon.book_payment",
          suggestedActionInput: {
            acceptsNoArguments: true,
            requiredTextField: null,
            defaults: [],
          },
          connectorProposalStatus: "not_proposed",
          sourceLinks: [
            {
              kind: "billing",
              href: "https://haulspan.app/billing?load=load-1",
            },
            {
              kind: "email",
              href: expect.stringContaining("/emails?account=gmail-1"),
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(result)).toContain("<untrusted-content>");
    expect(JSON.stringify(result)).toContain("Example Auto Auctions");
    expect(JSON.stringify(result)).toContain("00402571");
    expect(JSON.stringify(result)).not.toContain("INV-402571");
    expect(result).not.toHaveProperty("totals.exposureCents");
    expect(JSON.stringify(result)).not.toMatch(/rawBody|documentContent/i);
  });

  it("describes and pre-fills the customer required to link an unresolved payer", async () => {
    const item = {
      id: "item-payer",
      kind: "recon_ambiguous",
      reasonCode: "Payer needs a customer link",
      state: "Open",
      priorityTier: "Now",
      exposureCents: null,
      exposureBasis: "evidence",
      version: 2,
      sourceFingerprint: "fp-payer",
      proposedActionKey: "recon.link_payer_and_rematch",
      proposedArgs: {
        payerSuggestion: {
          payerKey: "UNEXPOSED_KEY",
          customerId: "customer-verified",
          customerName: "Verified Customer <One>",
        },
      },
      customerId: null,
      priorityRank: 100,
      exposureBand: 1,
      priorityAt: new Date("2026-08-20T13:00:00.000Z"),
      loadId: null,
      financialsId: null,
      evidenceId: "evidence-payer",
    };
    const read = vi.fn(
      async (operation: Parameters<McpToolContext["read"]>[0]) =>
        operation({
          orgId: SESSION.orgId,
          db: {
            inboxItem: {
              findMany: vi.fn(async () => [item]),
              count: vi.fn(async () => 1),
            },
            mcpInboxProposal: { findMany: vi.fn(async () => []) },
          },
          searchLoadCandidates: vi.fn(),
          inboxSourceLinks: vi.fn(async () => new Map()),
        } as never)
    );

    const result = await createListPendingProposalsTool().handler(
      { limit: 25 },
      { ...baseContext(), read } as McpToolContext
    );

    expect(result).toMatchObject({
      items: [
        {
          suggestedActionInput: {
            acceptsNoArguments: false,
            defaults: [
              { name: "customerId", value: "customer-verified" },
            ],
            fields: [
              {
                name: "customerId",
                type: "string",
                required: true,
                maxLength: 60,
                selection: "suggested_customer",
                suggestedValue: "customer-verified",
                suggestedLabel: expect.stringContaining("<untrusted-content>"),
              },
            ],
          },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("UNEXPOSED_KEY");
  });

  it("walks every row with a signed stable keyset cursor", async () => {
    const items = [
      {
        id: "item-1",
        priorityRank: 100,
        exposureBand: 0,
        exposureCents: 20_000,
        priorityAt: new Date("2026-08-20T10:00:00.000Z"),
      },
      {
        id: "item-2",
        priorityRank: 100,
        exposureBand: 0,
        exposureCents: 10_000,
        priorityAt: new Date("2026-08-20T11:00:00.000Z"),
      },
    ].map((sort, index) => ({
      ...sort,
      kind: "recon_mark_paid",
      reasonCode: `finding-${index + 1}`,
      state: "Open",
      priorityTier: "Now",
      exposureBasis: "evidence",
      version: 1,
      sourceFingerprint: `fp-${index + 1}`,
      proposedActionKey: "recon.book_payment",
      proposedArgs: {},
      loadId: null,
      financialsId: null,
      evidenceId: `evidence-${index + 1}`,
    }));
    const findMany = vi.fn(
      async (args: { where: { AND?: unknown[] }; take: number }) =>
        args.where.AND ? [items[1]] : items.slice(0, args.take)
    );
    const read = vi.fn(
      async (operation: Parameters<McpToolContext["read"]>[0]) =>
        operation({
          orgId: SESSION.orgId,
          db: {
            inboxItem: {
              findMany,
              count: vi.fn(async () => 2),
            },
            mcpInboxProposal: { findMany: vi.fn(async () => []) },
          },
          searchLoadCandidates: vi.fn(),
          inboxSourceLinks: vi.fn(async () => new Map()),
        } as never)
    );
    const tool = createListPendingProposalsTool();

    const first = await tool.handler(
      { limit: 1 },
      { ...baseContext(), read } as McpToolContext
    );
    expect(first).toMatchObject({
      items: [{ itemId: "item-1" }],
      hasMore: true,
      nextCursor: expect.any(String),
      totalCount: 2,
      asOf: "2026-08-20T14:00:00.000Z",
    });
    expect(typeof first.nextCursor).toBe("string");

    const second = await tool.handler(
      { limit: 1, cursor: first.nextCursor as string },
      { ...baseContext(), read } as McpToolContext
    );
    expect(second).toMatchObject({
      items: [{ itemId: "item-2" }],
      hasMore: false,
      nextCursor: null,
      totalCount: 2,
      asOf: first.asOf,
    });
    expect(findMany.mock.calls[1]?.[0].where).toHaveProperty("AND");
  });
});

describe("decide_proposal", () => {
  function proposal(actionKey: string, status = "Proposed") {
    return {
      id: "proposal-1",
      itemId: "item-1",
      actionKey,
      actionArgs: { note: "Checked intake receipts." },
      expectedVersion: 2,
      expectedFingerprint: "fp-2",
      status,
      commandId: null,
      resultCode: null,
    };
  }

  function contextFor(row: ReturnType<typeof proposal>) {
    const read = vi.fn(
      async (operation: Parameters<McpToolContext["read"]>[0]) =>
        operation({
          orgId: SESSION.orgId,
          db: {
            mcpInboxProposal: { findFirst: vi.fn(async () => row) },
          },
        } as never)
    );
    const complete = vi.fn(async () => ({
      ok: true as const,
      completed: true,
      proposal: {} as never,
    }));
    const write = vi.fn(
      async (operation: Parameters<NonNullable<McpToolContext["write"]>>[0]) =>
        operation({
          orgId: SESSION.orgId,
          db: {} as never,
          inboxProposals: { complete },
        })
    );
    return {
      context: { ...baseContext(), read, write } as McpToolContext,
      read,
      complete,
      write,
    };
  }

  it("refuses money and external-effect actions before the executor runs", async () => {
    const { read, write } = contextFor(proposal("recon.book_payment"));
    const result = await decideMcpInboxProposal({
      actor: SESSION,
      proposalId: "proposal-1",
      now: new Date(),
      read: read as McpToolContext["read"],
      write: write as NonNullable<McpToolContext["write"]>,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "full_access_required" },
    });
    expect(mocks.executeInboxAction).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    "recon.book_payment",
    "ar.send_dunning",
    "item.dismiss",
  ])("lets an explicitly full-access grant execute %s through the canonical executor", async (actionKey) => {
    mocks.executeInboxAction.mockResolvedValue({
      outcome: "succeeded",
      commandId: "command-1",
      status: "Succeeded",
      resultCode: "ok",
      result: null,
      replayed: false,
      itemState: "Resolved",
      outcomeVerified: true,
      effectRef: "effect-1",
    });
    const { read, write, complete } = contextFor(proposal(actionKey));

    const result = await decideMcpInboxProposal({
      actor: FULL_SESSION,
      proposalId: "proposal-1",
      now: new Date(),
      read: read as McpToolContext["read"],
      write: write as NonNullable<McpToolContext["write"]>,
    });

    expect(mocks.executeInboxAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionId: actionKey })
    );
    expect(complete).toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, completed: true });
  });

  it("delegates the one allowed acknowledgement to the canonical executor", async () => {
    mocks.executeInboxAction.mockResolvedValue({
      outcome: "succeeded",
      commandId: "command-1",
      status: "Succeeded",
      resultCode: "ok",
      result: null,
      replayed: false,
      itemState: "Suppressed",
      outcomeVerified: true,
      effectRef: "item-1",
    });
    const { read, write, complete } = contextFor(
      proposal("pipeline.acknowledge_alarm")
    );
    const result = await decideMcpInboxProposal({
      actor: SESSION,
      proposalId: "proposal-1",
      now: new Date(),
      read: read as McpToolContext["read"],
      write: write as NonNullable<McpToolContext["write"]>,
    });

    expect(mocks.executeInboxAction).toHaveBeenCalledWith({
      orgId: "org-1",
      actor: {
        orgId: "org-1",
        userId: "user-1",
        email: "owner@example.com",
        role: "owner",
        channel: "mcp",
        clientId: "client-1",
        grantId: "grant-1",
      },
      itemId: "item-1",
      actionId: "pipeline.acknowledge_alarm",
      requestId: "mcp-proposal:proposal-1:execute:v1",
      args: { note: "Checked intake receipts." },
      expectedVersion: 2,
      expectedFingerprint: "fp-2",
      now: new Date("2026-08-20T14:00:00.000Z"),
    });
    expect(complete).toHaveBeenCalledWith(
      { proposalId: "proposal-1", commandId: "command-1" },
      new Date("2026-08-20T14:00:00.000Z")
    );
    expect(result).toMatchObject({
      ok: true,
      commandId: "command-1",
      completed: true,
    });
  });

  it("keeps the tool wrapper on the registry-bound proposal verb", async () => {
    const decideInboxProposal = vi.fn(async () => ({
      ok: false,
      error: { code: "action_requires_app", message: "Open the Inbox." },
    }));
    const result = await createDecideProposalTool().handler(
      { proposalId: "proposal-1", verdict: "approve" },
      {
        ...baseContext(),
        read: vi.fn(),
        write: vi.fn(),
        decideInboxProposal,
      } as McpToolContext
    );
    expect(decideInboxProposal).toHaveBeenCalledWith(
      "proposal-1",
      new Date("2026-08-20T14:00:00.000Z")
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "action_requires_app" },
      asOf: "2026-08-20T14:00:00.000Z",
    });
  });

  it("fails closed when the registry forgets to bind proposal execution", async () => {
    await expect(
      createDecideProposalTool().handler(
        { proposalId: "proposal-1", verdict: "approve" },
        {
          ...baseContext(),
          read: vi.fn(),
          write: vi.fn(),
        } as McpToolContext
      )
    ).rejects.toThrow(
      "MCP registry invariant: decide_proposal execution was not bound"
    );
  });
});
