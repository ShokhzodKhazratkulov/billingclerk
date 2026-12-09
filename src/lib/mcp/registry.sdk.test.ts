import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { McpReadContext } from "./read-context";
import type { McpSession } from "./session";

const mocks = vi.hoisted(() => ({
  withMcpReadContext: vi.fn(),
}));

vi.mock("./read-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./read-context")>();
  return { ...actual, withMcpReadContext: mocks.withMcpReadContext };
});

import {
  defineMcpTool,
  MCP_TOOL_DEFINITIONS,
  registerMcpToolsForSession,
  type McpToolContext,
} from "./registry";

const REQUEST = new Request("https://haulspan.app/api/mcp", {
  method: "POST",
});

const SESSION: McpSession = {
  userId: "user-1",
  email: "accountant@example.com",
  orgId: "org-1",
  organizationName: "JKX Logistics LLC",
  membershipId: "membership-1",
  role: "accountant",
  clientId: "client-1",
  grantId: "grant-1",
  capabilities: ["read"],
};

describe("registerMcpToolsForSession", () => {
  it("role-filters before SDK validation and executes transformed input once", async () => {
    const transform = vi.fn((value: string) => value.trim());
    const allowedHandler = vi.fn(async ({ id }: { id: string }) => ({
      item: { id },
      asOf: "2026-08-03T12:00:00.000Z",
      deepLink: `https://haulspan.app/loads/${id}`,
    }));
    const deniedValidation = vi.fn((value: string) => value);
    const deniedHandler = vi.fn(async () => ({
      item: { id: "secret" },
      asOf: "2026-08-03T12:00:00.000Z",
      deepLink: "https://haulspan.app/loads/secret",
    }));

    const allowed = defineMcpTool({
      name: "allowed_fixture",
      title: "Allowed fixture",
      kind: "detail",
      description: "Allowed fixture",
      inputSchema: z.object({ id: z.string().transform(transform) }).strict(),
      outputAllowlist: ["item.id", "asOf", "deepLink"],
      auditAction: "mcp.allowed_fixture",
      minRole: ["accountant"],
      acceptsFreeText: false,
      handler: allowedHandler,
    });
    const denied = defineMcpTool({
      name: "denied_fixture",
      title: "Denied fixture",
      kind: "detail",
      description: "Denied fixture",
      inputSchema: z
        .object({ id: z.string().transform(deniedValidation) })
        .strict(),
      outputAllowlist: ["item.id", "asOf", "deepLink"],
      auditAction: "mcp.denied_fixture",
      minRole: ["admin"],
      acceptsFreeText: false,
      handler: deniedHandler,
    });

    const server = new McpServer({ name: "billingclerk-test", version: "1" });
    expect(
      registerMcpToolsForSession({
        server,
        session: SESSION,
        request: REQUEST,
        tools: [allowed, denied],
      })
    ).toBe(1);

    const client = new Client({ name: "billingclerk-test-client", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const listed = await client.listTools();
      expect(listed.tools.map(({ name }) => name)).toEqual(["allowed_fixture"]);

      const result = await client.callTool({
        name: "allowed_fixture",
        arguments: { id: "  load-1  " },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        item: { id: "load-1" },
      });
      expect(transform).toHaveBeenCalledOnce();
      expect(allowedHandler).toHaveBeenCalledWith(
        { id: "load-1" },
        expect.objectContaining({
          session: SESSION,
          read: expect.any(Function),
        })
      );
      const handlerContext = allowedHandler.mock.calls[0] as unknown as [
        { id: string },
        McpToolContext,
      ];
      expect(handlerContext[1]).not.toHaveProperty("request");

      const deniedResult = await client.callTool({
        name: "denied_fixture",
        arguments: { id: "must-not-validate" },
      });
      expect(deniedResult.isError).toBe(true);
      expect(deniedValidation).not.toHaveBeenCalled();
      expect(deniedHandler).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("runs every read-authorized production definition through a real MCP client", async () => {
    const readContext = {
      orgId: SESSION.orgId,
      db: {
        load: {
          findFirst: vi.fn(async () => null),
          findMany: vi.fn(async () => []),
        },
        codCollection: { findMany: vi.fn(async () => []) },
        settlement: { findMany: vi.fn(async () => []) },
        trip: { findMany: vi.fn(async () => []) },
        customer: {
          findMany: vi.fn(async () => []),
          findUnique: vi.fn(async () => null),
        },
        inboxItem: {
          count: vi.fn(async () => 0),
          findMany: vi.fn(async () => []),
        },
        mcpInboxProposal: { findMany: vi.fn(async () => []) },
      } as unknown as McpReadContext["db"],
      searchLoadCandidates: vi.fn(async () => ({
        loads: [],
        totalCount: 0,
      })),
      inboxSourceLinks: vi.fn(async () => new Map()),
      payerCustomerByKey: vi.fn(async () => new Map()),
    } as McpReadContext;
    mocks.withMcpReadContext.mockImplementation(
      async (
        _actor: unknown,
        _action: unknown,
        read: (context: McpReadContext) => Promise<unknown>
      ) => read(readContext)
    );

    const server = new McpServer({ name: "billingclerk-prod-test", version: "1" });
    expect(
      registerMcpToolsForSession({
        server,
        session: SESSION,
        request: REQUEST,
        tools: MCP_TOOL_DEFINITIONS,
      })
    ).toBe(9);

    const client = new Client({
      name: "billingclerk-prod-test-client",
      version: "1",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const listed = await client.listTools();
      expect(listed.tools.map(({ name }) => name)).toEqual(
        MCP_TOOL_DEFINITIONS.filter(
          ({ kind, minRole }) =>
            kind !== "write" && minRole.includes("accountant")
        ).map(({ name }) => name)
      );
      const billingAuditDescriptor = listed.tools.find(
        ({ name }) => name === "preview_billing_audit"
      );
      expect(billingAuditDescriptor).toBeDefined();
      expect(JSON.stringify(billingAuditDescriptor?.inputSchema)).not.toContain(
        "\\\\p{"
      );
      expect(JSON.stringify(billingAuditDescriptor?.inputSchema)).not.toContain(
        '"format":"date"'
      );
      expect(JSON.stringify(billingAuditDescriptor?.inputSchema)).not.toContain(
        "(?:"
      );
      for (const tool of listed.tools) {
        expect(tool.annotations).toMatchObject({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        });
      }

      const cases = [
        {
          name: "get_access_context",
          arguments: {},
          expected: {
            item: {
              organizationId: "org-1",
              membershipId: "membership-1",
              role: "accountant",
              accessLevel: "view",
            },
          },
        },
        {
          name: "find_load",
          arguments: { reference: "missing-reference" },
          expected: {
            returned: 0,
            totalCount: 0,
            truncated: false,
            totals: { candidateCount: 0 },
          },
        },
        {
          name: "get_load_packet",
          arguments: { loadId: "missing_load" },
          expected: { item: { result: "not_found", loadId: "missing_load" } },
        },
        {
          name: "preview_billing_audit",
          arguments: {
            sources: [
              {
                sourceId: "gmail-1",
                channel: "gmail",
                coverage: "single_record",
                entries: [
                  {
                    entryId: "line-1",
                    amountCents: 100_00,
                    payerName: "Measured Broker",
                    currency: "USD",
                    claimedReferences: ["missing-load"],
                  },
                ],
              },
            ],
          },
          expected: {
            items: [
              {
                result: "unmatched_reference",
                reasonCode: "claimed_reference_not_found_in_haulspan",
              },
            ],
            returned: 1,
            totalCount: 1,
            truncated: false,
            coverage: { bookingAuthorized: false },
          },
        },
        {
          name: "get_cash_position",
          arguments: {},
          expected: {
            item: {
              receivables: { outstandingCents: 0, openInvoiceCount: 0 },
              cod: { knownOutstandingCents: 0, coverage: "complete" },
              payables: { totalDriverPayableCents: 0 },
              netKnownCents: 0,
            },
          },
        },
        {
          name: "get_chase_list",
          arguments: {},
          expected: {
            items: [],
            returned: 0,
            totalCount: 0,
            truncated: false,
          },
        },
        {
          name: "get_morning_brief",
          arguments: {},
          expected: {
            item: {
              agentInbox: { proposedCount: 0 },
              anomalies: { proposedInbox: 0 },
            },
          },
        },
        {
          name: "get_broker_dossier",
          arguments: { customerId: "missing_customer" },
          expected: {
            item: {
              result: "not_found",
              customerId: "missing_customer",
            },
          },
        },
        {
          name: "list_pending_proposals",
          arguments: {},
          expected: {
            items: [],
            returned: 0,
            totalCount: 0,
            truncated: false,
            totals: { pendingCount: 0, unpricedCount: 0 },
          },
        },
      ] as const;

      for (const testCase of cases) {
        const result = await client.callTool({
          name: testCase.name,
          arguments: testCase.arguments,
        });
        expect(result.isError, testCase.name).not.toBe(true);
        expect(result.structuredContent, testCase.name).toMatchObject(
          testCase.expected
        );
        expect(result.structuredContent, testCase.name).toMatchObject({
          asOf: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          deepLink: expect.stringContaining("haulspan.app"),
        });
      }

      expect(mocks.withMcpReadContext).toHaveBeenCalledTimes(9);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
