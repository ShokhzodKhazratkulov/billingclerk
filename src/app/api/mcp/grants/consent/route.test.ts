import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  acceptMcpConsent: vi.fn(),
  denyMcpConsent: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("@/lib/require-auth", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/mcp/consent", () => {
  class McpConsentError extends Error {
    constructor(public readonly status: number, message: string) {
      super(message);
    }
  }
  return {
    acceptMcpConsent: mocks.acceptMcpConsent,
    denyMcpConsent: mocks.denyMcpConsent,
    McpConsentError,
  };
});

import { POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({
    user: { id: "user-1", email: "owner@example.com" },
  });
  mocks.acceptMcpConsent.mockResolvedValue({
    grantId: "grant-1",
    redirectURI: "https://client.example/callback?code=one-time-code",
  });
});

describe("POST /api/mcp/grants/consent", () => {
  it("passes actor metadata to the fail-closed grant transaction without putting the consent code in audit metadata", async () => {
    const request = new Request("https://haulspan.app/api/mcp/grants/consent", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "vitest-browser",
        "x-forwarded-for": "203.0.113.7",
      },
      body: JSON.stringify({
        accept: true,
        consentCode: "secret-consent-code",
        clientId: "public-client-id",
        orgId: "org-1",
        accessLevel: "propose",
      }),
    });

    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(mocks.acceptMcpConsent).toHaveBeenCalledWith({
      userId: "user-1",
      consentCode: "secret-consent-code",
      clientId: "public-client-id",
      orgId: "org-1",
      accessLevel: "propose",
      audit: {
        route: "POST /api/mcp/grants/consent",
        ip: "203.0.113.7",
        userAgent: "vitest-browser",
      },
    });
    const call = mocks.acceptMcpConsent.mock.calls[0]?.[0] as { audit: unknown };
    expect(JSON.stringify(call.audit)).not.toContain("secret-consent-code");
  });

  it("rejects Full access without the separate high-risk acknowledgement", async () => {
    const response = await POST(
      new Request("https://haulspan.app/api/mcp/grants/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accept: true,
          consentCode: "secret-consent-code",
          clientId: "public-client-id",
          orgId: "org-1",
          accessLevel: "full",
        }),
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.acceptMcpConsent).not.toHaveBeenCalled();
  });

  it("passes an explicitly acknowledged Full access selection to the consent service", async () => {
    const response = await POST(
      new Request("https://haulspan.app/api/mcp/grants/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accept: true,
          consentCode: "secret-consent-code",
          clientId: "public-client-id",
          orgId: "org-1",
          accessLevel: "full",
          fullAccessAcknowledged: true,
        }),
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.acceptMcpConsent).toHaveBeenCalledWith(
      expect.objectContaining({
        accessLevel: "full",
        fullAccessAcknowledged: true,
      })
    );
  });
});
