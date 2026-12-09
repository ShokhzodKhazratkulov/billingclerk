import { describe, expect, it, vi } from "vitest";
import type { McpToolContext } from "@/lib/mcp/tool-definition";
import type { McpSession } from "@/lib/mcp/session";
import {
  createProposeActionTool,
  PROPOSE_ACTION_INPUT_SCHEMA,
} from "./propose-action";

const SESSION: McpSession = {
  userId: "user-1",
  email: "owner@example.com",
  orgId: "org-1",
  organizationName: "JKX Logistics LLC",
  membershipId: "membership-1",
  role: "owner",
  clientId: "client-1",
  grantId: "grant-1",
  capabilities: ["read", "propose"],
};

function baseContext(): Pick<McpToolContext, "session"> {
  return { session: SESSION };
}

describe("propose_action", () => {
  it("fails closed when the registry forgets to bind proposal creation", async () => {
    await expect(
      createProposeActionTool().handler(
        {
          itemId: "item-1",
          actionId: "pipeline.acknowledge_alarm",
          args: {},
          reasoning: "The alarm was checked against the intake receipt.",
          expectedVersion: 2,
          expectedFingerprint: "fp-2",
        },
        { ...baseContext(), read: vi.fn() } as McpToolContext
      )
    ).rejects.toThrow(
      "MCP registry invariant: propose_action execution was not bound"
    );
  });

  it("accepts only a small flat scalar argument object", () => {
    const base = {
      itemId: "item-1",
      actionId: "pipeline.acknowledge_alarm",
      reasoning: "The alarm was checked against the intake receipt.",
      expectedVersion: 2,
      expectedFingerprint: "fp-2",
    };
    expect(
      PROPOSE_ACTION_INPUT_SCHEMA.safeParse({
        ...base,
        args: { note: "Checked Gmail delivery." },
      }).success
    ).toBe(true);
    expect(
      PROPOSE_ACTION_INPUT_SCHEMA.safeParse({
        ...base,
        args: { nested: { instruction: "run" } },
      }).success
    ).toBe(false);
    expect(
      PROPOSE_ACTION_INPUT_SCHEMA.safeParse({
        ...base,
        args: Object.fromEntries(
          Array.from({ length: 11 }, (_, index) => [`k${index}`, index])
        ),
      }).success
    ).toBe(false);
    expect(
      PROPOSE_ACTION_INPUT_SCHEMA.safeParse({
        ...base,
        args: { note: "x".repeat(501) },
      }).success
    ).toBe(false);
  });

  it("returns only the inert receipt and never echoes reasoning or args", async () => {
    const propose = vi.fn(
      async (operation: Parameters<NonNullable<McpToolContext["propose"]>>[0]) =>
        operation({
          orgId: SESSION.orgId,
          db: {} as never,
          inboxProposals: {
            create: vi.fn(async () => ({
              ok: true as const,
              created: true,
              proposal: {
                id: "proposal-1",
                itemId: "item-1",
                actionId: "pipeline.acknowledge_alarm",
                actionVersion: 1,
                expectedVersion: 2,
                expectedFingerprint: "fp-2",
                status: "Proposed",
                commandId: null,
                resultCode: null,
                createdAt: new Date("2026-08-20T14:00:00.000Z"),
                completedAt: null,
              },
            })),
          },
        })
    );
    const tool = createProposeActionTool();
    const input = {
      itemId: "item-1",
      actionId: "pipeline.acknowledge_alarm",
      args: { note: "Checked Gmail delivery and the intake receipt." },
      reasoning: "The alarm is verified and safe to acknowledge.",
      expectedVersion: 2,
      expectedFingerprint: "fp-2",
    };
    const result = await tool.handler(input, {
      ...baseContext(),
      read: vi.fn(),
      propose,
    } as McpToolContext);

    expect(result).toMatchObject({
      ok: true,
      created: true,
      proposal: {
        id: "proposal-1",
        actionId: "pipeline.acknowledge_alarm",
        actionLabel: "Acknowledge alarm",
      },
    });
    expect(JSON.stringify(result)).not.toContain(input.reasoning);
    expect(JSON.stringify(result)).not.toContain(input.args.note);
  });
});
