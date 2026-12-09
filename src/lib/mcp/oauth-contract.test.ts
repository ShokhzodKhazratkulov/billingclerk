import { afterEach, describe, expect, it, vi } from "vitest";
import { withMcpAuth } from "better-auth/plugins";
import { GET as getAuthorizationServerMetadata } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as getProtectedResourceMetadata } from "@/app/.well-known/oauth-protected-resource/route";
import {
  GET as getAuthRoute,
  POST as postAuthRoute,
} from "@/app/api/auth/[...auth]/route";
import { auth } from "@/lib/auth";
import { preserveMcpAuthorizeErrorState, protectMcpTokenResponse } from "./oauth-response";
import { MCP_OAUTH_SCOPES } from "./oauth-contract";

afterEach(() => {
  vi.unstubAllEnvs();
});

function expectOAuthOnlyMetadata(metadata: object) {
  expect(metadata).not.toHaveProperty("jwks_uri");
  expect(metadata).not.toHaveProperty("userinfo_endpoint");
  expect(metadata).not.toHaveProperty("id_token_signing_alg_values_supported");
  expect(metadata).not.toHaveProperty("resource_signing_alg_values_supported");
}

describe("public MCP OAuth metadata", () => {
  it("publishes only implemented authorization-server and resource capabilities", async () => {
    vi.stubEnv("MCP_ENABLED", "true");

    const authorizationServer = await getAuthorizationServerMetadata(
      new Request(
        "https://haulspan.app/.well-known/oauth-authorization-server"
      )
    );
    expect(authorizationServer.status).toBe(200);
    const authorizationMetadata = (await authorizationServer.json()) as object;
    expect(authorizationMetadata).toMatchObject({
      scopes_supported: MCP_OAUTH_SCOPES,
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
    expectOAuthOnlyMetadata(authorizationMetadata);

    const protectedResource = await getProtectedResourceMetadata(
      new Request(
        "https://haulspan.app/.well-known/oauth-protected-resource"
      )
    );
    expect(protectedResource.status).toBe(200);
    const protectedMetadata = (await protectedResource.json()) as object;
    expect(protectedMetadata).toMatchObject({
      scopes_supported: MCP_OAUTH_SCOPES,
      bearer_methods_supported: ["header"],
    });
    expectOAuthOnlyMetadata(protectedMetadata);
  });

  it("serves the sanitized metadata URL that withMcpAuth actually challenges", async () => {
    vi.stubEnv("MCP_ENABLED", "true");
    const protectedHandler = withMcpAuth(auth, async () => Response.json({ ok: true }));
    const unauthorized = await protectedHandler(
      new Request("https://haulspan.app/api/mcp")
    );
    expect(unauthorized.status).toBe(401);

    const challenge = unauthorized.headers.get("www-authenticate") ?? "";
    const match = challenge.match(/resource_metadata="([^"]+)"/);
    expect(match?.[1]).toBeTruthy();
    const metadataUrl = new URL(match?.[1] ?? "");
    expect(metadataUrl.pathname).toBe(
      "/api/auth/.well-known/oauth-protected-resource"
    );

    const metadataResponse = await getAuthRoute(new Request(metadataUrl));
    expect(metadataResponse.status).toBe(200);
    const metadata = (await metadataResponse.json()) as object;
    expect(metadata).toMatchObject({ scopes_supported: MCP_OAUTH_SCOPES });
    expectOAuthOnlyMetadata(metadata);
  });

  it("blocks the plugin's false internal authorization-server document", async () => {
    vi.stubEnv("MCP_ENABLED", "true");
    const response = await getAuthRoute(
      new Request(
        "https://haulspan.app/api/auth/.well-known/oauth-authorization-server"
      )
    );
    expect(response.status).toBe(404);
  });

  it("blocks direct use of the plugin's non-transactional consent endpoint", async () => {
    const response = await postAuthRoute(
      new Request("https://haulspan.app/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept: true, consent_code: "untrusted" }),
      })
    );
    expect(response.status).toBe(404);
  });

  it("repairs state omitted by installed authorize error redirects", () => {
    const request = new Request(
      "https://haulspan.app/api/auth/mcp/authorize?" +
        new URLSearchParams({
          redirect_uri: "https://client.example/cb?tenant=acme",
          state: "state-xyz",
        })
    );
    const upstream = new Response(null, {
      status: 302,
      headers: {
        location: "https://client.example/cb?tenant=acme&error=server_error",
      },
    });
    const repaired = preserveMcpAuthorizeErrorState(request, upstream);
    expect(new URL(repaired.headers.get("location") ?? "").searchParams.get("state"))
      .toBe("state-xyz");
  });

  it("marks every MCP token response non-cacheable", async () => {
    const response = await postAuthRoute(
      new Request("https://haulspan.app/api/auth/mcp/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
  });

  it("normalizes invalid_grant to OAuth's 400 without masking invalid_client", async () => {
    const request = new Request(
      "https://haulspan.app/api/auth/mcp/token",
      { method: "POST" }
    );
    const invalidGrant = await protectMcpTokenResponse(
      request,
      Response.json({ error: "invalid_grant" }, { status: 401 })
    );
    expect(invalidGrant.status).toBe(400);

    const invalidClient = await protectMcpTokenResponse(
      request,
      Response.json({ error: "invalid_client" }, { status: 401 })
    );
    expect(invalidClient.status).toBe(401);
  });
});
