import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { McpSession } from "./session";

/**
 * Plan §14 rule 13: this fixture isolates the two primitives every MCP write tool
 * must use, proving `requireMcpWriteCapability` and `withMcpWriteContext`
 * use — `requireMcpWriteCapability` and `withMcpWriteContext` — actually gate
 * a call through the REAL dynamic transport (registerMcpToolsForSession +
 * the MCP SDK's Client/Server pair over InMemoryTransport), the same harness
 * `registry.sdk.test.ts` uses for the shipped read-only tools. Only
 * `withMcpWriteContext`'s DB-touching internals are mocked (mirroring how
 * that file mocks `withMcpReadContext`); `requireMcpWriteCapability` runs for
 * real because it is a pure session check with no DB dependency.
 */
const mocks = vi.hoisted(() => ({
  withMcpWriteContext: vi.fn(),
}));

vi.mock("./write-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./write-context")>();
  return { ...actual, withMcpWriteContext: mocks.withMcpWriteContext };
});

import { defineMcpTool, registerMcpToolsForSession } from "./registry";
import { mcpDeepLink } from "./envelope";
import { requireMcpWriteCapability } from "./session";
import { withMcpWriteContext } from "./write-context";

const REQUEST = new Request("https://haulspan.app/api/mcp", {
  method: "POST",
});

const WRITE_SESSION: McpSession = {
  userId: "user-1",
  email: "owner@example.com",
  orgId: "org-1",
  organizationName: "JKX Logistics LLC",
  membershipId: "membership-1",
  role: "owner",
  clientId: "client-write",
  grantId: "grant-write",
  capabilities: ["read", "write"],
};

const READ_ONLY_SESSION: McpSession = {
  ...WRITE_SESSION,
  clientId: "client-read",
  grantId: "grant-read",
  capabilities: ["read"],
};

/**
 * A test-only write tool. Every real write tool is expected to open the same
 * way: check `requireMcpWriteCapability` (or rely on `withMcpWriteContext`
 * throwing it) before any effect, and route the effect itself through
 * `withMcpWriteContext` for transactional, unconditionally-attributed audit.
 *
 * On refusal it returns the REAL `McpWriteCapabilityRefusal` shape verbatim
 * (`{ ok: false, error: { code, message }, asOf, deepLink }`) — the same
 * `ok: false` idiom `registry.ts`'s own `failure()` uses for every dispatch
 * failure, which `asCallToolResult` reads to set the MCP `isError` flag. A
 * refused write is correctly surfaced to the caller as a protocol error, not
 * as a quietly-successful call whose payload happens to say "no".
 */
const writeFixture = defineMcpTool({
  name: "write_fixture",
  title: "Write fixture",
  kind: "write",
  requiredCapability: "write",
  description: "Test-only fixture proving the write-capability gate.",
  inputSchema: z.object({ note: z.string() }).strict(),
  outputAllowlist: [
    "ok",
    "error.code",
    "error.message",
    "asOf",
    "deepLink",
    "item.wrote",
  ],
  auditAction: "mcp.write_fixture",
  minRole: ["accountant"],
  acceptsFreeText: false,
  handler: async (_input, context) => {
    const refusal = requireMcpWriteCapability(context.session);
    if (refusal) return refusal;

    return withMcpWriteContext(context.session, "mcp.write_fixture", async () => ({
      ok: true,
      item: { wrote: true },
      asOf: new Date().toISOString(),
      deepLink: mcpDeepLink("/settings?section=mcp"),
    }));
  },
});

async function callThroughRealTransport(session: McpSession) {
  const server = new McpServer({ name: "billingclerk-write-test", version: "1" });
  registerMcpToolsForSession({
    server,
    session,
    request: REQUEST,
    tools: [writeFixture],
  });

  const client = new Client({ name: "billingclerk-write-test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = await client.listTools();
    const result = listed.tools.some(({ name }) => name === "write_fixture")
      ? await client.callTool({
          name: "write_fixture",
          arguments: { note: "hello" },
        })
      : null;
    return { listed, result };
  } finally {
    await client.close();
    await server.close();
  }
}

describe("write capability gate, exercised through the real MCP transport", () => {
  it("does not advertise a write tool to a read-only grant", async () => {
    await expect(callThroughRealTransport(READ_ONLY_SESSION)).rejects.toMatchObject({
      code: -32601,
    });
    expect(mocks.withMcpWriteContext).not.toHaveBeenCalled();
  });

  it("runs the write through withMcpWriteContext for a grant that holds the capability", async () => {
    mocks.withMcpWriteContext.mockImplementation(
      async (
        actor: McpSession,
        _action: string,
        write: (context: { orgId: string; tx: unknown }) => Promise<unknown>
      ) => write({ orgId: actor.orgId, tx: {} })
    );

    const { listed, result } = await callThroughRealTransport(WRITE_SESSION);

    expect(listed.tools).toHaveLength(1);
    expect(listed.tools[0]?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(result?.isError).not.toBe(true);
    expect(result?.structuredContent).toMatchObject({
      ok: true,
      item: { wrote: true },
    });
    expect(mocks.withMcpWriteContext).toHaveBeenCalledTimes(1);
    expect(mocks.withMcpWriteContext).toHaveBeenCalledWith(
      WRITE_SESSION,
      "mcp.write_fixture",
      expect.any(Function)
    );
  });
});
