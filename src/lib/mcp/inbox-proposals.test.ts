import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  completeMcpInboxProposal,
  createMcpInboxProposal,
} from "./inbox-proposals";
import type { McpSession } from "./session";

const ACTOR: McpSession = {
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
const NOW = new Date("2026-08-20T14:00:00.000Z");

function proposalRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "proposal-1",
    itemId: "item-1",
    actionKey: "pipeline.acknowledge_alarm",
    actionVersion: 1,
    expectedVersion: 2,
    expectedFingerprint: "fp-2",
    status: "Proposed",
    commandId: null,
    resultCode: null,
    createdAt: NOW,
    completedAt: null,
    ...overrides,
  };
}

function createTx(overrides: Record<string, unknown> = {}) {
  const tx = {
    inboxItem: {
      findFirst: vi.fn(async () => ({
        id: "item-1",
        kind: "pipeline_alarm",
        state: "Open",
        version: 2,
        sourceFingerprint: "fp-2",
        proposedActionKey: "pipeline.acknowledge_alarm",
      })),
    },
    mcpInboxProposal: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async (args: { data: Record<string, unknown> }) =>
        proposalRow({
          actionKey: args.data.actionKey,
          expectedVersion: args.data.expectedVersion,
          expectedFingerprint: args.data.expectedFingerprint,
        })
      ),
      findFirst: vi.fn(async () => null),
    },
    inboxCommand: { findFirst: vi.fn(async () => null) },
    $executeRawUnsafe: vi.fn(async () => 0),
    ...overrides,
  };
  return tx as unknown as Prisma.TransactionClient;
}

describe("MCP Inbox proposal service", () => {
  it("copies only the current producer-approved action into an attributable inert row", async () => {
    const tx = createTx();
    const result = await createMcpInboxProposal(tx, ACTOR, NOW, {
      itemId: "item-1",
      actionId: "pipeline.acknowledge_alarm",
      args: { note: "Checked the Gmail intake receipt." },
      reasoning: "The intake receipt proves this acknowledgement is current.",
      expectedVersion: 2,
      expectedFingerprint: "fp-2",
    });

    expect(result).toMatchObject({ ok: true, created: true });
    expect(tx.mcpInboxProposal.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          orgId: "org-1",
          itemId: "item-1",
          actionKey: "pipeline.acknowledge_alarm",
          actionArgs: { note: "Checked the Gmail intake receipt." },
          actorChannel: "mcp",
          actorClientId: "client-1",
          actorGrantId: "grant-1",
        }),
      })
    );
    expect(Reflect.get(tx.inboxItem, "update")).toBeUndefined();
    expect(Reflect.get(tx.inboxItem, "create")).toBeUndefined();
  });

  it("refuses a connector-selected action that is not the producer's current suggestion", async () => {
    const tx = createTx();
    const result = await createMcpInboxProposal(tx, ACTOR, NOW, {
      itemId: "item-1",
      actionId: "item.dismiss",
      args: { reason: "Not current", days: 30 },
      reasoning: "Try to replace the producer action.",
      expectedVersion: 2,
      expectedFingerprint: "fp-2",
    });
    expect(result).toMatchObject({
      ok: false,
      code: "no_verified_suggestion",
    });
    expect(tx.mcpInboxProposal.create).not.toHaveBeenCalled();
  });

  it("supersedes only a proposal tied to an older producer snapshot", async () => {
    const tx = createTx();
    await createMcpInboxProposal(tx, ACTOR, NOW, {
      itemId: "item-1",
      actionId: "pipeline.acknowledge_alarm",
      args: { note: "Checked the Gmail intake receipt." },
      reasoning: "The producer snapshot changed.",
      expectedVersion: 2,
      expectedFingerprint: "fp-2",
    });
    expect(tx.mcpInboxProposal.updateMany).toHaveBeenCalledWith({
      where: {
        orgId: "org-1",
        itemId: "item-1",
        status: "Proposed",
        OR: [
          { expectedVersion: { not: 2 } },
          { expectedFingerprint: { not: "fp-2" } },
          { actionKey: { not: "pipeline.acknowledge_alarm" } },
        ],
      },
      data: { status: "Superseded", supersededAt: NOW },
    });
  });

  it("completes only from a successful canonical MCP InboxCommand receipt", async () => {
    const settled = proposalRow({
      status: "Completed",
      commandId: "command-1",
      resultCode: "ok",
      completedAt: NOW,
    });
    const tx = createTx({
      mcpInboxProposal: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(proposalRow())
          .mockResolvedValueOnce(settled),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      inboxCommand: {
        findFirst: vi.fn(async () => ({ id: "command-1", resultCode: "ok" })),
      },
    });
    const result = await completeMcpInboxProposal(tx, ACTOR, NOW, {
      proposalId: "proposal-1",
      commandId: "command-1",
    });
    expect(result).toMatchObject({ ok: true, completed: true });
    expect(tx.inboxCommand.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          orgId: "org-1",
          itemId: "item-1",
          actionKey: "pipeline.acknowledge_alarm",
          requestId: "mcp-proposal:proposal-1:execute:v1",
          actorChannel: "mcp",
          status: { in: ["Succeeded", "Reconciled"] },
        }),
      })
    );
    expect(tx.mcpInboxProposal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          commandId: "command-1",
          decidedByClientId: "client-1",
          decidedByGrantId: "grant-1",
        }),
      })
    );
  });
});
