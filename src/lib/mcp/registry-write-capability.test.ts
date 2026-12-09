import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { McpSession } from "./session";

/**
 * Split out of registry.test.ts (check-loc ratchet: that file's F2/F3
 * write-capability-gate suite pushed it over MAX_LOC). Same fixtures/mocking
 * shape as registry.test.ts, duplicated rather than shared because the two
 * files exercise genuinely different registry surfaces (general dispatch vs.
 * the write-capability gate specifically) and a shared fixture module would
 * be one more file to keep in sync for ~15 lines of setup.
 */
const mocks = vi.hoisted(() => ({
  captureError: vi.fn(),
  withMcpProposalContext: vi.fn(),
  withMcpWriteContext: vi.fn(),
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("./write-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./write-context")>();
  return {
    ...actual,
    withMcpProposalContext: mocks.withMcpProposalContext,
    withMcpWriteContext: mocks.withMcpWriteContext,
  };
});

import {
  createMcpDispatcher,
  defineMcpTool,
  type McpToolContext,
} from "./registry";
import { McpWriteCapabilityDeniedError } from "./write-context";

const SESSION: McpSession = {
  userId: "user-1",
  email: "owner@example.com",
  orgId: "org-1",
  organizationName: "JKX Logistics LLC",
  membershipId: "membership-1",
  role: "accountant",
  clientId: "client-1",
  grantId: "grant-1",
  capabilities: ["read"],
};

const TOKEN = {
  accessToken: "access",
  refreshToken: "refresh",
  accessTokenExpiresAt: new Date("2026-08-03T13:00:00Z"),
  refreshTokenExpiresAt: new Date("2026-08-04T12:00:00Z"),
  userId: "user-1",
  clientId: "client-1",
  scopes: "offline_access",
  mcpGrantId: "grant-1",
};

const REQUEST = new Request("https://haulspan.app/api/mcp", {
  method: "POST",
});

/** A "list"/"detail" fixture, mirroring registry.test.ts's own `tool()`. */
function readOnlyTool(handler: (input: unknown, ctx: McpToolContext) => Promise<Record<string, unknown>>) {
  return {
    definition: defineMcpTool({
      name: "fixture_tool",
      title: "Fixture tool",
      kind: "detail",
      description: "Fixture",
      inputSchema: z.object({ id: z.string() }).strict(),
      outputAllowlist: ["item.value", "asOf", "deepLink"],
      auditAction: "mcp.fixture_tool",
      minRole: ["owner", "admin", "accountant"],
      acceptsFreeText: false,
      handler,
    }),
    handler,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createMcpDispatcher write-capability gate (F2/F3)", () => {
  const READ_ONLY_SESSION: McpSession = { ...SESSION, capabilities: ["read"] };
  const WRITE_SESSION: McpSession = { ...SESSION, capabilities: ["read", "write"] };

  function writeTool(
    // Deliberately an allowlist with NO ok/error.* fields — a real success
    // shape a future write tool might declare. If the refusal were routed
    // through filterMcpOutput (the F3 bug) it would be silently stripped
    // down to {asOf, deepLink} and report as a success.
    handler = vi.fn(async (_input: unknown, ctx: McpToolContext) =>
      ctx.write!(async () => ({
        item: { wrote: true },
        asOf: "2026-08-03T12:00:00.000Z",
        deepLink: "https://haulspan.app/loads",
      }))
    )
  ) {
    return {
      definition: defineMcpTool({
        name: "write_fixture_tool",
        title: "Write fixture tool",
        kind: "write",
        requiredCapability: "write",
        description: "Fixture",
        inputSchema: z.object({ id: z.string() }).strict(),
        outputAllowlist: ["item.wrote", "asOf", "deepLink"],
        auditAction: "mcp.write_fixture_tool",
        minRole: ["owner", "admin", "accountant"],
        acceptsFreeText: false,
        handler,
      }),
      handler,
    };
  }

  it("refuses a read-only grant BEFORE the handler runs, unfiltered by the tool's own allowlist", async () => {
    const { definition, handler } = writeTool();
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => READ_ONLY_SESSION),
      now: () => new Date("2026-08-03T12:00:00Z"),
    });

    const result = await dispatch({
      name: "write_fixture_tool",
      arguments: { id: "load-1" },
      token: TOKEN,
      request: REQUEST,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "write_capability_required" },
      asOf: "2026-08-03T12:00:00.000Z",
    });
    expect(result).toHaveProperty("deepLink");
    expect(handler).not.toHaveBeenCalled();
    expect(mocks.withMcpWriteContext).not.toHaveBeenCalled();
  });

  it("never reaches a write-kind handler for a below-minRole caller either (role gate still first)", async () => {
    const { definition, handler } = writeTool();
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => ({
        ...READ_ONLY_SESSION,
        role: "dispatcher" as const,
      })),
    });

    await expect(
      dispatch({
        name: "write_fixture_tool",
        arguments: { id: "load-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(handler).not.toHaveBeenCalled();
  });

  it("runs the handler through context.write for a grant that holds the capability", async () => {
    mocks.withMcpWriteContext.mockImplementation(
      async (
        actor: McpSession,
        action: string,
        write: (context: { orgId: string; tx: unknown }) => Promise<unknown>
      ) => write({ orgId: actor.orgId, tx: {} })
    );
    const { definition, handler } = writeTool();
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => WRITE_SESSION),
    });

    const result = await dispatch({
      name: "write_fixture_tool",
      arguments: { id: "load-1" },
      token: TOKEN,
      request: REQUEST,
    });

    expect(result).toMatchObject({ item: { wrote: true } });
    expect(handler).toHaveBeenCalledOnce();
    expect(mocks.withMcpWriteContext).toHaveBeenCalledWith(
      WRITE_SESSION,
      "mcp.write_fixture_tool",
      expect.any(Function),
      { inputArgs: { id: "load-1" }, route: "/api/mcp" }
    );
  });

  it("does not give a list/detail tool a context.write member", async () => {
    const { definition, handler } = readOnlyTool(
      vi.fn(async (_input: unknown, ctx: McpToolContext) => {
        expect(ctx.write).toBeUndefined();
        return {
          item: { value: "ok" },
          asOf: "2026-08-03T12:00:00.000Z",
          deepLink: "https://haulspan.app/loads",
        };
      })
    );
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => WRITE_SESSION),
    });

    await dispatch({
      name: "fixture_tool",
      arguments: { id: "load-1" },
      token: TOKEN,
      request: REQUEST,
    });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("F3(b) defense: surfaces the structured refusal, not a generic internal_error, when a handler reaches withMcpWriteContext directly without a capability check", async () => {
    const refusal = {
      ok: false as const,
      error: {
        code: "write_capability_required" as const,
        message: "This connector was granted read-only access.",
        requiredCapability: "write" as const,
      },
      asOf: "2026-08-03T12:00:00.000Z",
      deepLink: "https://haulspan.app/settings?section=mcp",
    };
    mocks.withMcpWriteContext.mockRejectedValueOnce(
      new McpWriteCapabilityDeniedError(refusal)
    );
    // This tool bypasses `ctx.write` entirely and calls the mocked
    // `withMcpWriteContext` some other way a handler might reach it.
    const handler = vi.fn(async (_input: unknown, ctx: McpToolContext) =>
      ctx.write!(async () => ({ item: { wrote: true } }))
    );
    const definition = defineMcpTool({
      name: "misbehaving_write_tool",
      title: "Misbehaving write tool",
      kind: "write",
      requiredCapability: "write",
      description: "Fixture",
      inputSchema: z.object({ id: z.string() }).strict(),
      outputAllowlist: ["item.wrote", "asOf", "deepLink"],
      auditAction: "mcp.misbehaving_write_tool",
      minRole: ["owner", "accountant"],
      acceptsFreeText: false,
      handler,
    });
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => WRITE_SESSION),
    });

    const result = await dispatch({
      name: "misbehaving_write_tool",
      arguments: { id: "load-1" },
      token: TOKEN,
      request: REQUEST,
    });

    expect(result).toEqual(refusal);
    expect(mocks.captureError).not.toHaveBeenCalled();
  });
});

describe("createMcpDispatcher proposal-capability tier", () => {
  const PROPOSAL_SESSION: McpSession = {
    ...SESSION,
    capabilities: ["read", "propose"],
  };

  function proposalTool() {
    const handler = vi.fn(async (_input: unknown, ctx: McpToolContext) => {
      expect(ctx.write).toBeUndefined();
      return ctx.propose!(async () => ({
        item: { proposed: true },
        asOf: "2026-08-03T12:00:00.000Z",
        deepLink: "https://haulspan.app/inbox",
      }));
    });
    return {
      handler,
      definition: defineMcpTool({
        name: "proposal_fixture_tool",
        title: "Proposal fixture tool",
        kind: "write",
        requiredCapability: "propose",
        description: "Fixture",
        inputSchema: z.object({ id: z.string() }).strict(),
        outputAllowlist: ["item.proposed", "asOf", "deepLink"],
        auditAction: "mcp.proposal_fixture_tool",
        minRole: ["owner", "admin", "accountant"],
        acceptsFreeText: false,
        handler,
      }),
    };
  }

  it("refuses View only before a proposal handler runs", async () => {
    const { definition, handler } = proposalTool();
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
      now: () => new Date("2026-08-03T12:00:00Z"),
    });

    const result = await dispatch({
      name: "proposal_fixture_tool",
      arguments: { id: "item-1" },
      token: TOKEN,
      request: REQUEST,
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "proposal_capability_required",
        requiredCapability: "propose",
      },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(mocks.withMcpProposalContext).not.toHaveBeenCalled();
  });

  it("gives a proposal grant only the proposal mutation context", async () => {
    mocks.withMcpProposalContext.mockImplementation(
      async (
        actor: McpSession,
        _action: string,
        propose: (context: { orgId: string }) => Promise<unknown>
      ) => propose({ orgId: actor.orgId })
    );
    const { definition, handler } = proposalTool();
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => PROPOSAL_SESSION),
    });

    await expect(
      dispatch({
        name: "proposal_fixture_tool",
        arguments: { id: "item-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({ item: { proposed: true } });
    expect(handler).toHaveBeenCalledOnce();
    expect(mocks.withMcpProposalContext).toHaveBeenCalledWith(
      PROPOSAL_SESSION,
      "mcp.proposal_fixture_tool",
      expect.any(Function),
      { inputArgs: { id: "item-1" }, route: "/api/mcp" }
    );
    expect(mocks.withMcpWriteContext).not.toHaveBeenCalled();
  });

  it("does not let proposal authority call an operational write tool", async () => {
    const handler = vi.fn(async () => ({ item: { wrote: true } }));
    const definition = defineMcpTool({
      name: "operational_fixture_tool",
      title: "Operational fixture tool",
      kind: "write",
      requiredCapability: "write",
      description: "Fixture",
      inputSchema: z.object({ id: z.string() }).strict(),
      outputAllowlist: ["item.wrote", "asOf", "deepLink"],
      auditAction: "mcp.operational_fixture_tool",
      minRole: ["owner", "admin", "accountant"],
      acceptsFreeText: false,
      handler,
    });
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => PROPOSAL_SESSION),
    });

    await expect(
      dispatch({
        name: "operational_fixture_tool",
        arguments: { id: "item-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "write_capability_required" },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuses to register a mutation tool without an enforceable capability", () => {
    expect(() =>
      defineMcpTool({
        name: "ungated_fixture_tool",
        title: "Ungated fixture tool",
        kind: "write",
        description: "Fixture",
        inputSchema: z.object({}).strict(),
        outputAllowlist: ["ok"],
        auditAction: "mcp.ungated_fixture_tool",
        minRole: ["owner"],
        acceptsFreeText: false,
        handler: async () => ({ ok: true }),
      })
    ).toThrow("must declare requiredCapability");
  });
});
