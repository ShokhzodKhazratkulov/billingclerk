import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("better-auth/cookies", () => ({
  getSessionCookie: vi.fn(() => null),
}));

import { proxy } from "./proxy";

function request(pathname: string): NextRequest {
  return new NextRequest(`https://haulspan.app${pathname}`);
}

describe("public information proxy boundary", () => {
  it.each(["/about", "/privacy", "/terms"])("serves %s without a session", (pathname) => {
    const response = proxy(request(pathname));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["/about/private", "/privacy-export", "/terms/admin", "/", "/emails", "/api/gmail/connections"])(
    "keeps operational and lookalike routes protected: %s",
    (pathname) => {
      const response = proxy(request(pathname));
      expect(response.status).toBe(pathname.startsWith("/api/") ? 401 : 307);
      expect(response.headers.get("x-middleware-next")).toBeNull();
    },
  );
});

describe("Gmail Pub/Sub proxy boundary", () => {
  it("allows the exact sessionless push endpoint to reach its OIDC gate", () => {
    const response = proxy(request("/api/gmail/push"));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each([
    "/api/gmail/connections",
    "/api/gmail/push/other",
    "/api/gmail/push-not-really",
  ])("keeps other Gmail API paths session-gated: %s", (pathname) => {
    const response = proxy(request(pathname));

    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
  });
});

describe("MCP proxy boundary", () => {
  it.each([
    "/api/auth/mcp/get-session",
    "/api/auth/mcp/get-session/",
    "/api/auth/oauth2/consent",
    "/api/auth/oauth2/consent/",
    "/api/auth/.well-known/oauth-authorization-server",
    "/api/auth/.well-known/oauth-authorization-server/",
  ])("blocks unsafe generated MCP plugin internals: %s", (pathname) => {
    const response = proxy(request(pathname));
    expect(response.status).toBe(404);
  });

  it.each([
    "/api/mcp",
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource",
    "/api/auth/.well-known/oauth-protected-resource",
  ])("allows the exact sessionless MCP surface: %s", (pathname) => {
    const response = proxy(request(pathname));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each([
    "/api/mcp/",
    "/api/mcp-x",
    "/.well-known/oauth-authorization-server-x",
    "/.well-known/oauth-protected-resource-x",
  ])("keeps lookalike MCP paths session-gated: %s", (pathname) => {
    const response = proxy(request(pathname));
    expect(response.status).toBe(pathname.startsWith("/api/") ? 401 : 307);
  });
});
