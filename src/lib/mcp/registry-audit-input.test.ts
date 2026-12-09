import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { McpSession } from "./session";

const mocks = vi.hoisted(() => ({
  withMcpReadContext: vi.fn(),
}));

vi.mock("./read-context", () => ({
  withMcpReadContext: mocks.withMcpReadContext,
}));

import {
  createMcpDispatcher,
  defineMcpTool,
  type McpToolContext,
} from "./registry";

const SESSION: McpSession = {
  userId: "user-1",
  email: "accountant@example.com",
  orgId: "org-1",
  organizationName: "Measured Hauler",
  membershipId: "membership-1",
  role: "accountant",
  clientId: "client-1",
  grantId: "grant-1",
  capabilities: ["read"],
};

const TOKEN = {
  accessToken: "access",
  refreshToken: "refresh",
  accessTokenExpiresAt: new Date("2026-08-20T13:00:00Z"),
  refreshTokenExpiresAt: new Date("2026-08-21T12:00:00Z"),
  userId: "user-1",
  clientId: "client-1",
  scopes: "offline_access",
  mcpGrantId: "grant-1",
};

describe("MCP audit-input projection", () => {
  it("minimizes retained audit input without changing handler input", async () => {
    mocks.withMcpReadContext.mockImplementation(
      async (
        _actor: unknown,
        _action: unknown,
        operation: (context: unknown) => Promise<unknown>
      ) => operation({ orgId: SESSION.orgId, db: {} })
    );
    const handler = vi.fn(
      async (
        input: { sourceId: string; amountCents: number },
        context: McpToolContext
      ) =>
        context.read(async () => ({
          item: {
            sourceId: input.sourceId,
            amountCents: input.amountCents,
            amountFormatted: "$1.00",
          },
          asOf: "2026-08-20T12:00:00.000Z",
          deepLink: "https://haulspan.app/billing",
        }))
    );
    const definition = defineMcpTool({
      name: "private_input_fixture",
      title: "Private input fixture",
      kind: "detail",
      description: "Private input fixture",
      inputSchema: z
        .object({ sourceId: z.string(), amountCents: z.number().int() })
        .strict(),
      outputAllowlist: [
        "item.sourceId",
        "item.amountCents",
        "item.amountFormatted",
        "asOf",
        "deepLink",
      ],
      auditAction: "mcp.private_input_fixture",
      minRole: ["accountant"],
      acceptsFreeText: false,
      auditInput: () => ({ sourceCount: 1 }),
      handler,
    });
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    await dispatch({
      name: definition.name,
      arguments: { sourceId: "bank-secret-id", amountCents: 100 },
      token: TOKEN,
      request: new Request("https://haulspan.app/api/mcp", {
        method: "POST",
      }),
    });

    expect(handler).toHaveBeenCalledWith(
      { sourceId: "bank-secret-id", amountCents: 100 },
      expect.any(Object)
    );
    expect(mocks.withMcpReadContext.mock.calls[0]?.[3]).toMatchObject({
      inputArgs: { sourceCount: 1 },
    });
    expect(
      JSON.stringify(mocks.withMcpReadContext.mock.calls[0]?.[3])
    ).not.toContain("bank-secret-id");
  });
});
