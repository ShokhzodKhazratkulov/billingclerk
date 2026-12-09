import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { McpSession, McpSessionError } from "./session";

const mocks = vi.hoisted(() => ({
  captureError: vi.fn(),
  withMcpReadContext: vi.fn(),
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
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

function tool(handler = vi.fn(async (): Promise<Record<string, unknown>> => ({
  item: {
    value: "ok",
    sourceDocumentKey: "must-not-cross-dispatch",
  },
  asOf: "2026-08-03T12:00:00.000Z",
  deepLink: "https://haulspan.app/loads",
}))) {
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

/** A tool that actually enters the read/audit boundary, unlike `tool()`. */
function auditingTool(auditDetails: Parameters<McpToolContext["read"]>[1]) {
  const handler = vi.fn(async (input: { id: string }, ctx: McpToolContext) =>
    ctx.read(
      async () => ({
        item: { id: input.id },
        asOf: "2026-08-03T12:00:00.000Z",
        deepLink: `https://haulspan.app/loads/${input.id}`,
      }),
      auditDetails
    )
  );
  return {
    definition: defineMcpTool({
      name: "origin_fixture",
      title: "Origin fixture",
      kind: "detail",
      description: "Origin fixture",
      inputSchema: z.object({ id: z.string() }).strict(),
      outputAllowlist: ["item.id", "asOf", "deepLink"],
      auditAction: "mcp.origin_fixture",
      minRole: ["accountant"],
      acceptsFreeText: false,
      handler,
    }),
    handler,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.withMcpReadContext.mockImplementation(
    async (
      _actor: unknown,
      _action: unknown,
      operation: (context: unknown) => Promise<unknown>
    ) => operation({ orgId: SESSION.orgId, db: {}, searchLoads: vi.fn() })
  );
});

describe("createMcpDispatcher", () => {
  it("resolves the live session and rejects a below-minRole caller before invoking the handler", async () => {
    const { definition, handler } = tool();
    const resolveSession = vi.fn(async () => ({
      ...SESSION,
      role: "dispatcher" as const,
    }));
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession,
      now: () => new Date("2026-08-03T12:00:00Z"),
    });

    await expect(
      dispatch({
        name: "fixture_tool",
        arguments: { id: "load-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "forbidden" },
      asOf: "2026-08-03T12:00:00.000Z",
    });
    expect(resolveSession).toHaveBeenCalledWith(TOKEN);
    expect(handler).not.toHaveBeenCalled();
  });

  it("fails closed on a dead grant before tool lookup or execution", async () => {
    const { definition, handler } = tool();
    const sessionError: McpSessionError = {
      ok: false,
      code: "grant_revoked",
      message: "raw resolver detail",
    };
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => sessionError),
    });

    await expect(
      dispatch({
        name: "does_not_exist",
        arguments: {},
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "unauthorized", reason: "grant_revoked" },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("turns a resolver infrastructure failure into a safe structured error", async () => {
    const { definition, handler } = tool();
    const thrown = new Error("database connection secret");
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => {
        throw thrown;
      }),
    });

    const result = await dispatch({
      name: "fixture_tool",
      arguments: { id: "load-1" },
      token: TOKEN,
      request: REQUEST,
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "internal_error",
        message: "The connector authorization could not be verified.",
      },
    });
    expect(JSON.stringify(result)).not.toContain("database connection secret");
    expect(mocks.captureError).toHaveBeenCalledWith(thrown, {
      scope: "mcp.dispatch.session",
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("validates input only after authorization and passes parsed data to the handler", async () => {
    const { definition, handler } = tool();
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    await expect(
      dispatch({
        name: "fixture_tool",
        arguments: { id: 42 },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(handler).not.toHaveBeenCalled();

    await expect(
      dispatch({
        name: "fixture_tool",
        arguments: { id: "load-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toEqual({
      item: { value: "ok" },
      asOf: "2026-08-03T12:00:00.000Z",
      deepLink: "https://haulspan.app/loads",
    });
    expect(handler).toHaveBeenCalledWith(
      { id: "load-1" },
      expect.objectContaining({
        session: SESSION,
        read: expect.any(Function),
      })
    );
    const handlerContext = handler.mock.calls[0] as unknown as [
      Record<string, unknown>,
      McpToolContext,
    ];
    expect(handlerContext[1]).not.toHaveProperty("request");
  });

  it("supports async schemas without validating a forbidden caller's input", async () => {
    const validation = vi.fn(async () => true);
    const handler = vi.fn(async () => ({
      item: { id: "load-1" },
      asOf: "2026-08-03T12:00:00.000Z",
      deepLink: "https://haulspan.app/loads/load-1",
    }));
    const definition = defineMcpTool({
      name: "async_fixture",
      title: "Async fixture",
      kind: "detail",
      description: "Async fixture",
      inputSchema: z
        .object({ id: z.string().refine(validation) })
        .strict(),
      outputAllowlist: ["item.id", "asOf", "deepLink"],
      auditAction: "mcp.async_fixture",
      minRole: ["admin"],
      acceptsFreeText: false,
      handler,
    });
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    await expect(
      dispatch({
        name: definition.name,
        arguments: { id: "load-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(validation).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("binds the declared audit action and parsed input to the read boundary", async () => {
    const handler = vi.fn(async (
      input: { id: string },
      context: McpToolContext
    ) =>
      context.read(
        async () => ({
          item: { id: input.id },
          asOf: "2026-08-03T12:00:00.000Z",
          deepLink: `https://haulspan.app/loads/${input.id}`,
        }),
        { entityType: "Load", entityId: input.id }
      )
    );
    const definition = defineMcpTool({
      name: "audited_fixture",
      title: "Audited fixture",
      kind: "detail",
      description: "Audited fixture",
      inputSchema: z.object({ id: z.string().trim() }).strict(),
      outputAllowlist: ["item.id", "asOf", "deepLink"],
      auditAction: "mcp.audited_fixture",
      minRole: ["accountant"],
      acceptsFreeText: false,
      handler,
    });
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    await expect(
      dispatch({
        name: definition.name,
        arguments: { id: " load-1 " },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({ item: { id: "load-1" } });

    expect(mocks.withMcpReadContext).toHaveBeenCalledWith(
      SESSION,
      "mcp.audited_fixture",
      expect.any(Function),
      {
        entityType: "Load",
        entityId: "load-1",
        inputArgs: { id: "load-1" },
        route: "/api/mcp",
      }
    );
    // The full session — clientId and grantId included — reaches the audit
    // boundary. read-context.test.ts asserts it lands on the audit row.
    expect(mocks.withMcpReadContext.mock.calls[0]?.[0]).toMatchObject({
      clientId: "client-1",
      grantId: "grant-1",
    });
  });

  it("binds request origin from the transport, and a tool cannot forge or blank it", async () => {
    // A hostile tool tries to attribute its read to some other origin. `ip` and
    // `userAgent` are omitted from `McpToolReadAuditDetails`, so this is a type
    // error in real tool code; the cast proves the RUNTIME spread order also
    // wins — the registry spreads the transport-derived origin LAST.
    const { definition } = auditingTool({
      entityType: "Load",
      ip: "10.0.0.1",
      userAgent: "forged-by-tool",
    } as unknown as Parameters<McpToolContext["read"]>[1]);
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    await dispatch({
      name: definition.name,
      arguments: { id: "load-1" },
      token: TOKEN,
      request: new Request("https://haulspan.app/api/mcp", {
        method: "POST",
        headers: {
          // Two hops: clientIp takes the first, the conventional client slot.
          "x-forwarded-for": "203.0.113.9, 70.132.0.1",
          // MEASURED: this fetch stack rejects CR/LF/NUL in a header value
          // outright, so those can never reach us. TAB, DEL (\x7f) and
          // multi-byte UTF-8 DO get through — those, plus an unbounded length,
          // are what the normalizer actually has to handle before this lands in
          // a retained TEXT column that gets rendered in a log viewer or CSV.
          "user-agent": `Claude-User/1.0\t\x7fé ${"A".repeat(400)}`,
        },
      }),
    });

    const details = mocks.withMcpReadContext.mock.calls[0]?.[3] as {
      ip: string;
      userAgent: string;
    };
    expect(details.ip).toBe("203.0.113.9");
    expect(details.userAgent).not.toBe("forged-by-tool");
    expect(details.userAgent).toMatch(/^Claude-User\/1\.0 A+$/);
    // Every non-printable collapsed; length capped so one header cannot write
    // a megabyte per tool call.
    expect(details.userAgent).not.toMatch(/[^ -~]/);
    expect(details.userAgent.length).toBe(256);
  });

  it("omits origin fields entirely when the transport carries no usable header", async () => {
    const { definition } = auditingTool({ entityType: "Load" });
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    await dispatch({
      name: definition.name,
      arguments: { id: "load-1" },
      token: TOKEN,
      // A spoofed non-IP x-forwarded-for must not smuggle text into the audit
      // row; clientIp rejects it and the key is dropped rather than stored as
      // a bogus value that a later reader would trust.
      request: new Request("https://haulspan.app/api/mcp", {
        method: "POST",
        headers: { "x-forwarded-for": "not-an-ip-address" },
      }),
    });

    const details = mocks.withMcpReadContext.mock.calls[0]?.[3] as Record<
      string,
      unknown
    >;
    expect(details).not.toHaveProperty("ip");
    expect(details).not.toHaveProperty("userAgent");
  });

  it("preserves the repository-wide owner bypass", async () => {
    const { definition, handler } = tool();
    const dispatch = createMcpDispatcher({
      tools: [{ ...definition, minRole: ["accountant"] }],
      resolveSession: vi.fn(async () => ({ ...SESSION, role: "owner" as const })),
    });

    await expect(
      dispatch({
        name: "fixture_tool",
        arguments: { id: "load-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({ item: { value: "ok" } });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("returns a safe structured failure and captures handler errors", async () => {
    const thrown = new Error("postgres secret");
    const { definition } = tool(vi.fn(async () => { throw thrown; }));
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    const result = await dispatch({
      name: "fixture_tool",
      arguments: { id: "load-1" },
      token: TOKEN,
      request: REQUEST,
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "internal_error",
        message: "The tool could not complete the request.",
      },
    });
    expect(JSON.stringify(result)).not.toContain("postgres secret");
    expect(mocks.captureError).toHaveBeenCalledWith(
      thrown,
      expect.objectContaining({ scope: "mcp.dispatch.handler" })
    );
  });

  it("rejects a handler response without asOf and a deep link", async () => {
    const { definition } = tool(
      vi.fn(async () => ({ item: { value: "unverifiable" } }))
    );
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    await expect(
      dispatch({
        name: "fixture_tool",
        arguments: { id: "load-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_output" },
    });
  });

  it("rejects a verification link outside the configured application origin", async () => {
    const { definition } = tool(
      vi.fn(async () => ({
        item: { value: "unverifiable" },
        asOf: "2026-08-03T12:00:00Z",
        deepLink: "https://attacker.example/download?token=secret",
      }))
    );
    const dispatch = createMcpDispatcher({
      tools: [definition],
      resolveSession: vi.fn(async () => SESSION),
    });

    await expect(
      dispatch({
        name: "fixture_tool",
        arguments: { id: "load-1" },
        token: TOKEN,
        request: REQUEST,
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_output" },
    });
  });
});

// The F2/F3 write-capability-gate suite lives in
// registry-write-capability.test.ts (split out to stay under the LOC
// ceiling; see that file's own header comment).

describe("defineMcpTool", () => {
  it("pins audit action names to the registered tool name", () => {
    expect(() =>
      defineMcpTool({
        name: "safe_name",
        title: "Safe",
        kind: "detail",
        description: "Safe",
        inputSchema: z.object({}).strict(),
        outputAllowlist: ["asOf", "deepLink"],
        auditAction: "mcp.some_other_name",
        minRole: ["accountant"],
        acceptsFreeText: false,
        handler: async () => ({
          asOf: "2026-08-03T12:00:00Z",
          deepLink: "https://haulspan.app",
        }),
      })
    ).toThrow(/must be mcp.safe_name/);
  });

  it("rejects duplicate names when a dispatcher is assembled", () => {
    const { definition } = tool();
    expect(() =>
      createMcpDispatcher({ tools: [definition, definition] })
    ).toThrow(/Duplicate MCP tool name/);
  });

  it("rejects a malformed output allowlist before a handler can run", () => {
    const handler = vi.fn(async () => ({}));
    expect(() =>
      defineMcpTool({
        name: "bad_allowlist",
        title: "Bad allowlist",
        kind: "detail",
        description: "Bad allowlist",
        inputSchema: z.object({}).strict(),
        outputAllowlist: ["item", "item.id"],
        auditAction: "mcp.bad_allowlist",
        minRole: ["accountant"],
        acceptsFreeText: false,
        handler,
      })
    ).toThrow(/allowlist/i);
    expect(handler).not.toHaveBeenCalled();
  });
});
