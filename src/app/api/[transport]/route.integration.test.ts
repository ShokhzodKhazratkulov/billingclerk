import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resolveSession: vi.fn(),
  checkRateLimit: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: mocks.checkRateLimit,
}));
vi.mock("@/lib/mcp/session", () => ({
  resolveMcpSession: mocks.resolveSession,
  isMcpSessionError: (value: object) => "ok" in value,
}));
vi.mock("better-auth/plugins", () => ({
  withMcpAuth: (
    _auth: unknown,
    handler: (request: Request, token: { mcpGrantId: string }) => Promise<Response>
  ) =>
    (request: Request) => handler(request, { mcpGrantId: "grant_1" }),
}));

import { POST } from "./route";

const ownerSession = {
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

function toolsListRequest() {
  return new Request("https://billing.example/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer valid",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
}

async function readSseData(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  const data = text
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length);
  if (!data) throw new Error("MCP response did not contain an SSE data event");
  return JSON.parse(data) as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MCP_ENABLED", "true");
  mocks.resolveSession.mockResolvedValue(ownerSession);
  mocks.checkRateLimit.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("production MCP adapter integration", () => {
  it("lists only the role-and-capability-allowed TMS surface with explicit safety metadata", async () => {
    const response = await POST(toolsListRequest());
    const payload = await readSseData(response);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(payload).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        tools: [
          { name: "get_access_context" },
          { name: "find_load" },
          { name: "get_load_packet" },
          { name: "preview_billing_audit" },
          { name: "get_cash_position" },
          { name: "get_chase_list" },
          { name: "get_morning_brief" },
          { name: "get_broker_dossier" },
          { name: "list_pending_proposals" },
        ],
      },
    });
    const tools = (payload.result as { tools: Array<{ annotations?: unknown }> })
      .tools;
    expect(tools).toHaveLength(9);
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
      });
    }
  });

  it("does not reuse an owner catalog after the live role is downgraded", async () => {
    mocks.resolveSession
      .mockResolvedValueOnce(ownerSession)
      .mockResolvedValueOnce({ ...ownerSession, role: "readonly" });

    const allowed = await readSseData(await POST(toolsListRequest()));
    const denied = await readSseData(await POST(toolsListRequest()));

    const allowedTools = (allowed.result as { tools: unknown[] }).tools;
    expect(allowedTools).toHaveLength(9);
    // Read-only members can still inspect their own live access boundary, but
    // no TMS data or mutation tool survives the role filter.
    expect(denied).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { tools: [{ name: "get_access_context" }] },
    });
    expect(mocks.resolveSession).toHaveBeenCalledTimes(2);
  });
});
