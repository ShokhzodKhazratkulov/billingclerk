import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authCalls: vi.fn(),
  resolveSession: vi.fn(),
  checkRateLimit: vi.fn(),
  createMcpHandler: vi.fn(),
  registerTools: vi.fn(),
  captureError: vi.fn(),
  adapterCalls: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/app-url", () => ({
  appUrl: (path: string) => `https://billing.example${path}`,
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
}));
vi.mock("@/lib/mcp/session", () => ({
  resolveMcpSession: mocks.resolveSession,
  isMcpSessionError: (value: object) => "ok" in value,
}));
vi.mock("@/lib/mcp/registry", () => ({
  registerMcpToolsForSession: mocks.registerTools,
}));
vi.mock("better-auth/plugins", () => ({
  withMcpAuth: (
    _auth: unknown,
    handler: (request: Request, token: { mcpGrantId: string }) => Promise<Response>
  ) =>
    async (request: Request) => {
      mocks.authCalls(request);
      if (request.headers.get("authorization") !== "Bearer valid") {
        return Response.json(
          {
            jsonrpc: "2.0",
            error: { code: -32001, message: "Unauthorized" },
            id: null,
          },
          {
            status: 401,
            headers: { "WWW-Authenticate": "Bearer" },
          }
        );
      }
      return handler(request, { mcpGrantId: "grant_1" });
    },
}));
vi.mock("mcp-handler", () => ({
  createMcpHandler: mocks.createMcpHandler,
}));

import { GET, POST } from "./route";

const session = {
  userId: "user_1",
  email: "owner@example.com",
  orgId: "org_1",
  organizationName: "JKX Logistics LLC",
  membershipId: "membership_1",
  role: "owner",
  clientId: "client_1",
  grantId: "grant_1",
  capabilities: ["read"],
};

function request(
  method: "GET" | "POST" = "POST",
  body = JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 })
) {
  return new Request("https://billing.example/api/mcp", {
    method,
    headers: {
      authorization: "Bearer valid",
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
    },
    ...(method === "POST" ? { body } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MCP_ENABLED", "true");
  mocks.resolveSession.mockResolvedValue(session);
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
  mocks.createMcpHandler.mockImplementation(
    (initialize: (server: object) => void) =>
      async (incoming: Request) => {
        initialize({});
        mocks.adapterCalls(incoming);
        return Response.json({ ok: true });
      }
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/api/mcp transport boundary", () => {
  it("returns a dark 404 before authentication when MCP is disabled", async () => {
    vi.stubEnv("MCP_ENABLED", "false");

    const response = await POST(request());

    expect(response.status).toBe(404);
    expect(mocks.authCalls).not.toHaveBeenCalled();
    expect(mocks.resolveSession).not.toHaveBeenCalled();
  });

  it("does not claim unrelated dynamic API paths when MCP is enabled", async () => {
    const response = await POST(
      new Request("https://billing.example/api/unknown", {
        method: "POST",
        headers: { authorization: "Bearer valid" },
      })
    );

    expect(response.status).toBe(404);
    expect(mocks.authCalls).not.toHaveBeenCalled();
    expect(mocks.resolveSession).not.toHaveBeenCalled();
  });

  it("stops at Better Auth when the bearer token is missing", async () => {
    const response = await POST(
      new Request("https://billing.example/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(mocks.resolveSession).not.toHaveBeenCalled();
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
  });

  it("returns a challenged 401 for every typed live-session failure", async () => {
    mocks.resolveSession.mockResolvedValue({
      ok: false,
      code: "membership_inactive",
      message: "internal detail",
    });

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      "/api/auth/.well-known/oauth-protected-resource"
    );
    expect(body).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32001, data: { reason: "membership_inactive" } },
      id: null,
    });
    expect(JSON.stringify(body)).not.toContain("internal detail");
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.createMcpHandler).not.toHaveBeenCalled();
  });

  it("limits by the fresh grant id and returns JSON-RPC 429", async () => {
    mocks.checkRateLimit.mockResolvedValue({
      ok: false,
      retryAfterSeconds: 17,
    });

    const response = await POST(request());

    expect(mocks.checkRateLimit).toHaveBeenCalledWith("mcp", "grant_1");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("17");
    expect(await response.json()).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32029 },
      id: null,
    });
    expect(mocks.createMcpHandler).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON before entering the detached adapter", async () => {
    const response = await POST(request("POST", "{"));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32700, message: "Parse error" },
      id: null,
    });
    expect(mocks.createMcpHandler).not.toHaveBeenCalled();
  });

  it("creates a fresh role-bound adapter with the pinned transport config", async () => {
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.resolveSession).toHaveBeenCalledTimes(1);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith("mcp", "grant_1");
    expect(mocks.createMcpHandler).toHaveBeenCalledWith(
      expect.any(Function),
      {
        serverInfo: { name: "Haulspan", version: "0.1.0" },
        instructions: expect.stringContaining(
          "current tool catalog as the complete capability boundary"
        ),
      },
      {
        basePath: "/api",
        disableSse: true,
        maxDuration: 60,
        verboseLogs: false,
      }
    );
    expect(mocks.registerTools).toHaveBeenCalledWith(
      expect.objectContaining({ session, request: expect.any(Request) })
    );
    expect(mocks.adapterCalls).toHaveBeenCalledTimes(1);
  });

  it("rebuilds the catalog on the next request after a role change", async () => {
    const downgraded = { ...session, role: "readonly" };
    mocks.resolveSession
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce(downgraded);

    await POST(request());
    await POST(request());

    expect(mocks.createMcpHandler).toHaveBeenCalledTimes(2);
    expect(mocks.registerTools.mock.calls[0]?.[0]).toMatchObject({ session });
    expect(mocks.registerTools.mock.calls[1]?.[0]).toMatchObject({
      session: downgraded,
    });
  });

  it("routes authenticated GET through the same fresh security chain", async () => {
    const response = await GET(request("GET"));

    expect(response.status).toBe(200);
    expect(mocks.resolveSession).toHaveBeenCalledTimes(1);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith("mcp", "grant_1");
    expect(mocks.adapterCalls).toHaveBeenCalledTimes(1);
  });

  it("captures unexpected failures and never leaks their message", async () => {
    mocks.resolveSession.mockRejectedValue(new Error("secret database detail"));

    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(mocks.captureError).toHaveBeenCalledWith(
      expect.any(Error),
      { scope: "mcp.route" }
    );
    expect(JSON.stringify(body)).not.toContain("secret database detail");
    expect(body).toMatchObject({
      jsonrpc: "2.0",
      error: { code: -32603 },
      id: null,
    });
  });
});
