import { describe, expect, it } from "vitest";
import {
  canonicalMcpRequestedScope,
  MCP_DEFAULT_SCOPE,
  MCP_WRITE_SCOPE,
} from "./oauth-contract";
import {
  authorizeUrl,
  bindFixtureAuthorizationCode,
  createFixture,
  createUser,
  ORIGIN,
  PKCE_VERIFIER,
  postJson,
  registerClient,
  requestCookies,
} from "./authorize-hook.test-fixture";

describe("MCP explicit write scope", () => {
  it("keeps read-only as the default and canonicalizes only an explicit write request", () => {
    expect(canonicalMcpRequestedScope(undefined)).toBe(MCP_DEFAULT_SCOPE);
    expect(canonicalMcpRequestedScope("")).toBe(MCP_DEFAULT_SCOPE);
    expect(canonicalMcpRequestedScope("offline_access")).toBe(
      MCP_DEFAULT_SCOPE
    );
    expect(canonicalMcpRequestedScope("write offline_access")).toBe(
      MCP_WRITE_SCOPE
    );
    expect(canonicalMcpRequestedScope("write")).toBeNull();
    expect(
      canonicalMcpRequestedScope("offline_access offline_access")
    ).toBeNull();
    expect(canonicalMcpRequestedScope("offline_access delete")).toBeNull();
  });

  it("preserves explicit write consent through authorization-code exchange", async () => {
    const fixture = createFixture();
    const clientId = await registerClient(fixture.handler);
    const sessionCookie = requestCookies(await createUser(fixture.handler));
    const authorize = await fixture.handler(
      new Request(
        authorizeUrl(clientId, undefined, {
          scope: "write offline_access",
        }),
        { headers: { cookie: sessionCookie } }
      )
    );
    expect(authorize.status).toBe(302);
    const consentUrl = new URL(
      authorize.headers.get("location") ?? "",
      ORIGIN
    );
    expect(consentUrl.searchParams.get("scope")).toBe(MCP_WRITE_SCOPE);

    const consentCode = consentUrl.searchParams.get("consent_code");
    const verification = fixture.db.verification.find(
      (row) => row.identifier === consentCode
    );
    expect(verification).toBeDefined();
    const stored = JSON.parse(String(verification?.value)) as {
      scope?: string[];
      requireConsent?: boolean;
    };
    expect(stored.scope).toEqual(["offline_access", "write"]);

    const authorizationCode = "write-scope-authorization-code";
    if (!verification) throw new Error("write consent verification missing");
    verification.value = JSON.stringify({
      ...stored,
      requireConsent: false,
      mcpGrantId: "grant-write",
    });
    verification.identifier = authorizationCode;
    bindFixtureAuthorizationCode(
      fixture.db,
      authorizationCode,
      "grant-write"
    );
    fixture.liveGrantIds.add("grant-write");

    const exchange = await postJson(fixture.handler, "/mcp/token", {
      grant_type: "authorization_code",
      code: authorizationCode,
      client_id: clientId,
      redirect_uri: "https://client.example/cb",
      code_verifier: PKCE_VERIFIER,
      resource: `${ORIGIN}/api/mcp`,
    });
    expect(exchange.status).toBe(200);
    await expect(exchange.json()).resolves.toMatchObject({
      scope: MCP_WRITE_SCOPE,
    });
  });

  it("rejects write without offline access before consent is created", async () => {
    const fixture = createFixture();
    const clientId = await registerClient(fixture.handler);
    const sessionCookie = requestCookies(await createUser(fixture.handler));
    const before = fixture.db.verification.length;
    const response = await fixture.handler(
      new Request(authorizeUrl(clientId, undefined, { scope: "write" }), {
        headers: { cookie: sessionCookie },
      })
    );
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get("location") ?? "", ORIGIN);
    expect(redirect.searchParams.get("error")).toBe("invalid_scope");
    expect(fixture.db.verification).toHaveLength(before);
  });
});
