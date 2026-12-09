import { describe, expect, it, vi } from "vitest";
import { withMcpAuth } from "better-auth/plugins";
import {
  MCP_OAUTH_SCOPES,
  publicMcpAuthorizationServerMetadata,
  publicMcpProtectedResourceMetadata,
} from "./oauth-contract";
import {
  authorizeUrl,
  bindFixtureAuthorizationCode,
  createFixture,
  createUser,
  EMAIL,
  issueFixtureToken,
  ORIGIN,
  PASSWORD,
  PKCE_VERIFIER,
  postJson,
  prepareFixtureAuthorizationCode,
  registerClient,
  requestCookies,
} from "./authorize-hook.test-fixture";

describe("MCP OAuth boundary", () => {
  it.each([
    "http://attacker.example/cb",
    "file:///tmp/callback",
    "https://client.example/cb#fragment",
    "http://localhost/cb,http://attacker.example/cb",
  ])("rejects an unsafe dynamically registered redirect URI: %s", async (redirectUri) => {
    const { db, handler } = createFixture();
    const response = await postJson(handler, "/mcp/register", {
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "invalid_redirect_uri",
    });
    expect(db.oauthApplication).toHaveLength(0);
  });

  it("accepts an HTTP loopback redirect for native MCP clients", async () => {
    const { handler } = createFixture();
    const response = await postJson(handler, "/mcp/register", {
      redirect_uris: ["http://127.0.0.1:43123/callback"],
      token_endpoint_auth_method: "none",
    });
    expect(response.status).toBe(201);
  });

  it("defaults DCR to public clients and rejects confidential auth", async () => {
    const { handler } = createFixture();
    const publicResponse = await postJson(handler, "/mcp/register", {
      redirect_uris: ["https://client.example/cb"],
    });
    expect(publicResponse.status).toBe(201);
    await expect(publicResponse.json()).resolves.toMatchObject({
      token_endpoint_auth_method: "none",
    });
    const confidential = await postJson(handler, "/mcp/register", {
      redirect_uris: ["https://client.example/cb"],
      token_endpoint_auth_method: "client_secret_basic",
    });
    expect(confidential.status).toBe(400);
  });

  it("bounds and removes bidi controls from an unverified DCR client name", async () => {
    const { db, handler } = createFixture();
    const response = await postJson(handler, "/mcp/register", {
      redirect_uris: ["https://client.example/cb"],
      token_endpoint_auth_method: "none",
      client_name: `BillingClerk\u00AD\u180E\u202E\u2061${"x".repeat(180)}`,
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { client_name: string };
    expect(body.client_name).not.toContain("\u202E");
    expect(body.client_name).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(Array.from(body.client_name).length).toBeLessThanOrEqual(120);
    expect(db.oauthApplication.at(-1)?.name).toBe(body.client_name);
  });

  it("bounds every attacker-controlled DCR field persisted by Better Auth", async () => {
    const { db, handler } = createFixture();
    const oversizedRegistrations = [
      {
        redirect_uris: Array.from(
          { length: 11 },
          (_, index) => `https://client.example/callback/${index}`
        ),
      },
      {
        redirect_uris: [`https://client.example/${"x".repeat(2_100)}`],
      },
      {
        redirect_uris: ["https://client.example/cb"],
        logo_uri: `https://client.example/${"x".repeat(2_100)}`,
      },
      {
        redirect_uris: ["https://client.example/cb"],
        metadata: { note: "x".repeat(4_100) },
      },
    ];

    for (const registration of oversizedRegistrations) {
      const response = await postJson(handler, "/mcp/register", registration);
      expect(response.status).toBe(400);
    }
    expect(db.oauthApplication).toHaveLength(0);
  });

  it("rejects grant and response types the token endpoint cannot serve", async () => {
    const { handler } = createFixture();
    const response = await postJson(handler, "/mcp/register", {
      redirect_uris: ["https://client.example/cb"],
      token_endpoint_auth_method: "none",
      grant_types: ["implicit"],
      response_types: ["token"],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "invalid_client_metadata",
    });

    const incomplete = await postJson(handler, "/mcp/register", {
      redirect_uris: ["https://client.example/cb"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
    });
    expect(incomplete.status).toBe(400);
    expect(await incomplete.json()).toMatchObject({
      error: "invalid_client_metadata",
    });
  });

  it("rejects a non-string DCR scope before the installed plugin reads it", async () => {
    const { db, handler } = createFixture();
    const response = await postJson(handler, "/mcp/register", {
      redirect_uris: ["https://client.example/cb"],
      scope: ["offline_access"],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "invalid_client_metadata",
    });
    expect(db.oauthApplication).toHaveLength(0);
  });

  it("publishes one consistent issuer, auth base path, and protected resource", async () => {
    const { handler } = createFixture();
    const provider = await handler(
      new Request(`${ORIGIN}/api/auth/.well-known/oauth-authorization-server`)
    );
    expect(provider.status).toBe(200);
    const providerMetadata = publicMcpAuthorizationServerMetadata(
      await provider.json()
    );
    expect(providerMetadata).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/api/auth/mcp/authorize`,
      token_endpoint: `${ORIGIN}/api/auth/mcp/token`,
      registration_endpoint: `${ORIGIN}/api/auth/mcp/register`,
      scopes_supported: MCP_OAUTH_SCOPES,
    });
    expect(providerMetadata).not.toHaveProperty("jwks_uri");
    expect(providerMetadata).not.toHaveProperty("userinfo_endpoint");
    expect(providerMetadata).not.toHaveProperty(
      "id_token_signing_alg_values_supported"
    );

    const resource = await handler(
      new Request(`${ORIGIN}/api/auth/.well-known/oauth-protected-resource`)
    );
    expect(resource.status).toBe(200);
    const resourceMetadata = publicMcpProtectedResourceMetadata(
      await resource.json()
    );
    expect(resourceMetadata).toMatchObject({
      resource: `${ORIGIN}/api/mcp`,
      authorization_servers: [ORIGIN],
      scopes_supported: MCP_OAUTH_SCOPES,
    });
    expect(resourceMetadata).not.toHaveProperty("jwks_uri");
    expect(resourceMetadata).not.toHaveProperty(
      "resource_signing_alg_values_supported"
    );
  });

  it("forces an authenticated no-prompt request onto our consent page", async () => {
    const { db, handler } = createFixture();
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));

    const response = await handler(
      new Request(authorizeUrl(clientId), { headers: { cookie: sessionCookie } })
    );
    expect(response.status).toBe(302);
    const location = response.headers.get("location");
    expect(location).toBeTruthy();
    const consentUrl = new URL(location ?? "", ORIGIN);
    expect(consentUrl.pathname).toBe("/mcp/consent");
    expect(consentUrl.searchParams.get("client_id")).toBe(clientId);
    expect(consentUrl.searchParams.get("consent_code")).toBeTruthy();

    const row = db.verification.at(-1) as { value: string } | undefined;
    expect(row).toBeDefined();
    const stored = JSON.parse(row?.value ?? "null") as {
      requireConsent?: boolean;
      state?: string | null;
      scope?: string[];
    } | null;
    expect(stored).toMatchObject({
      requireConsent: true,
      state: "state-1",
      scope: ["offline_access"],
    });
  });

  it("reports a Verification create failure swallowed by the installed authorize path", async () => {
    const createFailure = new Error("verification store unavailable");
    const reportCreateError = vi.fn();
    const { db, handler } = createFixture({
      failCreateModel: "verification",
      createFailure,
      reportCreateError,
    });
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));

    const response = await handler(
      new Request(authorizeUrl(clientId), { headers: { cookie: sessionCookie } })
    );
    expect(response.status).toBe(302);
    const callback = new URL(response.headers.get("location") ?? "", ORIGIN);
    expect(callback.searchParams.get("error")).toBe("server_error");
    expect(reportCreateError).toHaveBeenCalledOnce();
    expect(reportCreateError).toHaveBeenCalledWith(
      createFailure,
      "verification"
    );
    expect(db.verification).toHaveLength(0);
  });

  it("returns consent_required for prompt=none without minting a code", async () => {
    const { db, handler } = createFixture();
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));
    const before = db.verification.length;

    const response = await handler(
      new Request(authorizeUrl(clientId, "none"), {
        headers: { cookie: sessionCookie },
      })
    );
    expect(response.status).toBe(302);
    const location = response.headers.get("location");
    expect(location).toBeTruthy();
    const redirect = new URL(location ?? "", ORIGIN);
    expect(redirect.origin + redirect.pathname).toBe("https://client.example/cb");
    expect(redirect.searchParams.get("error")).toBe("consent_required");
    expect(redirect.searchParams.get("state")).toBe("state-1");
    expect(db.verification).toHaveLength(before);
  });

  it("rejects unsupported prompt values instead of issuing a bare code", async () => {
    const { db, handler } = createFixture();
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));
    const before = db.verification.length;

    const response = await handler(
      new Request(authorizeUrl(clientId, "login"), {
        headers: { cookie: sessionCookie },
      })
    );
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get("location") ?? "", ORIGIN);
    expect(redirect.searchParams.get("error")).toBe("invalid_request");
    expect(redirect.searchParams.get("state")).toBe("state-1");
    expect(db.verification).toHaveLength(before);
  });

  it("rejects a foreign OAuth resource at authorization", async () => {
    const { db, handler } = createFixture();
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));

    const response = await handler(
      new Request(
        authorizeUrl(clientId, undefined, { resource: "https://attacker.example/mcp" }),
        { headers: { cookie: sessionCookie } }
      )
    );
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get("location") ?? "", ORIGIN);
    expect(redirect.searchParams.get("error")).toBe("invalid_target");
    expect(redirect.searchParams.get("state")).toBe("state-1");
    expect(db.verification).toHaveLength(0);
  });

  it("requires the exact OAuth resource and rejects OIDC-only scopes", async () => {
    const { db, handler } = createFixture();
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));

    const missingResourceUrl = new URL(authorizeUrl(clientId));
    missingResourceUrl.searchParams.delete("resource");
    const missingResource = await handler(
      new Request(missingResourceUrl, {
        headers: { cookie: sessionCookie },
      })
    );
    expect(missingResource.status).toBe(302);
    expect(
      new URL(missingResource.headers.get("location") ?? "", ORIGIN).searchParams.get(
        "error"
      )
    ).toBe("invalid_target");

    const openId = await handler(
      new Request(authorizeUrl(clientId, undefined, { scope: "openid" }), {
        headers: { cookie: sessionCookie },
      })
    );
    expect(openId.status).toBe(302);
    expect(
      new URL(openId.headers.get("location") ?? "", ORIGIN).searchParams.get(
        "error"
      )
    ).toBe("invalid_scope");
    expect(db.verification).toHaveLength(0);
  });

  it("requires PKCE before creating an authorization code", async () => {
    const { db, handler } = createFixture();
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));
    const url = new URL(authorizeUrl(clientId));
    url.searchParams.delete("code_challenge");
    url.searchParams.delete("code_challenge_method");

    const response = await handler(
      new Request(url, { headers: { cookie: sessionCookie } })
    );
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get("location") ?? "", ORIGIN);
    expect(redirect.searchParams.get("error")).toBe("invalid_request");
    expect(redirect.searchParams.get("state")).toBe("state-1");
    expect(db.verification).toHaveLength(0);
  });

  it("redirects duplicate scope parameters with state instead of crashing", async () => {
    const { db, handler } = createFixture();
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));
    const url = new URL(authorizeUrl(clientId));
    url.searchParams.append("scope", "offline_access");
    url.searchParams.append("scope", "offline_access");

    const response = await handler(
      new Request(url, { headers: { cookie: sessionCookie } })
    );
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get("location") ?? "", ORIGIN);
    expect(redirect.searchParams.get("error")).toBe("invalid_request");
    expect(redirect.searchParams.get("state")).toBe("state-1");
    expect(db.verification).toHaveLength(0);
  });

  it("generation-binds authorization-code and refresh-token issuance", async () => {
    const { auth, db, handler, liveGrantIds } = createFixture();
    const clientId = await registerClient(handler);
    const sessionCookie = requestCookies(await createUser(handler));

    const authorize = await handler(
      new Request(authorizeUrl(clientId), {
        headers: { cookie: sessionCookie },
      })
    );
    const consentLocation = new URL(
      authorize.headers.get("location") ?? "",
      ORIGIN
    );
    const consentCode = consentLocation.searchParams.get("consent_code");
    expect(consentCode).toBeTruthy();

    const missingResource = await postJson(handler, "/mcp/token", {
      grant_type: "authorization_code",
      code: consentCode,
      client_id: clientId,
      redirect_uri: "https://client.example/cb",
      code_verifier: PKCE_VERIFIER,
    });
    expect(missingResource.status).toBe(400);
    expect(await missingResource.json()).toMatchObject({ error: "invalid_target" });

    const premature = await postJson(handler, "/mcp/token", {
      grant_type: "authorization_code",
      code: consentCode,
      client_id: clientId,
      redirect_uri: "https://client.example/cb",
      code_verifier: PKCE_VERIFIER,
      resource: `${ORIGIN}/api/mcp`,
    });
    expect(premature.status).toBe(400);
    expect(await premature.json()).toMatchObject({ error: "invalid_grant" });

    const verification = db.verification.find((row) => row.identifier === consentCode);
    expect(verification).toBeDefined();
    const authorizationCode = "atomic-consent-authorization-code";
    const value = JSON.parse(String(verification?.value)) as Record<string, unknown>;
    if (verification) {
      verification.value = JSON.stringify({
        ...value,
        requireConsent: false,
        mcpGrantId: "grant-1",
      });
      verification.identifier = authorizationCode;
    }
    bindFixtureAuthorizationCode(db, authorizationCode, "grant-1");
    const codeExchange = {
      grant_type: "authorization_code",
      code: authorizationCode,
      client_id: clientId,
      redirect_uri: "https://client.example/cb",
      code_verifier: PKCE_VERIFIER,
      resource: `${ORIGIN}/api/mcp`,
    };
    const revoked = await postJson(handler, "/mcp/token", codeExchange);
    expect(revoked.status).toBe(400);
    liveGrantIds.add("grant-1");

    for (const grantType of [undefined, "client_credentials"] as const) {
      const malformed: Record<string, unknown> = { ...codeExchange };
      if (grantType === undefined) delete malformed.grant_type;
      else malformed.grant_type = grantType;
      const malformedResponse = await postJson(handler, "/mcp/token", malformed);
      expect(malformedResponse.status).toBe(400);
      expect(
        db.verification.some((row) => row.identifier === authorizationCode)
      ).toBe(true);
    }

    const badPkce = await postJson(handler, "/mcp/token", {
      ...codeExchange, code_verifier: "wrong-verifier",
    });
    expect(badPkce.status).toBe(400);
    expect(db.verification.some((row) => row.identifier === authorizationCode)).toBe(true);
    const exchange = await postJson(handler, "/mcp/token", codeExchange);
    expect(exchange.status).toBe(200);
    const exchanged = (await exchange.json()) as { access_token: string; refresh_token: string; scope: string; id_token?: string };
    expect(exchanged.scope).toBe("offline_access");
    expect(exchanged).not.toHaveProperty("id_token");
    expect(db.oauthAccessToken.at(-1)?.mcpGrantId).toBe("grant-1");
    const codeReplay = await postJson(handler, "/mcp/token", codeExchange);
    expect(codeReplay.status).toBe(400);
    expect(await codeReplay.json()).toMatchObject({ error: "invalid_grant" });
    expect(db.oauthAccessToken).toHaveLength(0);
    expect(liveGrantIds.has("grant-1")).toBe(false);

    const protectedHandler = withMcpAuth(auth, async (_request, token) =>
      Response.json({
        grantId: (token as typeof token & { mcpGrantId?: unknown }).mcpGrantId,
      })
    );
    const protectedResponse = await protectedHandler(
      new Request(`${ORIGIN}/api/mcp`, {
        headers: { authorization: `Bearer ${exchanged.access_token}` },
      })
    );
    expect(protectedResponse.status).toBe(401);
  });

  it.each(["sequential", "simultaneous"] as const)(
    "revokes every descendant after %s refresh-token replay",
    async (mode) => {
      const fixture = createFixture();
      const issued = await issueFixtureToken(fixture);
      const refreshBody = {
        grant_type: "refresh_token",
        refresh_token: issued.refreshToken,
        client_id: issued.clientId,
        resource: `${ORIGIN}/api/mcp`,
      };

      const wrongResource = await postJson(fixture.handler, "/mcp/token", {
        ...refreshBody,
        resource: "https://attacker.example/mcp",
      });
      expect(wrongResource.status).toBe(400);
      expect(fixture.db.oauthAccessToken).toHaveLength(1);

      const responses =
        mode === "simultaneous"
          ? await Promise.all([
              postJson(fixture.handler, "/mcp/token", refreshBody),
              postJson(fixture.handler, "/mcp/token", refreshBody),
            ])
          : [
              await postJson(fixture.handler, "/mcp/token", refreshBody),
              await postJson(fixture.handler, "/mcp/token", refreshBody),
            ];
      const statuses = responses.map((response) => response.status);
      expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(1);
      expect(statuses).toContain(400);
      expect(fixture.liveGrantIds.has("grant-1")).toBe(false);
      expect(fixture.db.oauthAccessToken).toHaveLength(0);

      const successful = responses.find((response) => response.status === 200);
      if (successful) {
        const descendant = (await successful.json()) as { access_token: string };
        const protectedHandler = withMcpAuth(fixture.auth, async () =>
          Response.json({ ok: true })
        );
        const useDescendant = await protectedHandler(
          new Request(`${ORIGIN}/api/mcp`, {
            headers: { authorization: `Bearer ${descendant.access_token}` },
          })
        );
        expect(useDescendant.status).toBe(401);
      }
    }
  );

  it("revokes the exact family when two authorization-code exchanges race", async () => {
    const fixture = createFixture();
    const prepared = await prepareFixtureAuthorizationCode(fixture);
    const responses = await Promise.all([
      postJson(fixture.handler, "/mcp/token", prepared.exchangeBody),
      postJson(fixture.handler, "/mcp/token", prepared.exchangeBody),
    ]);

    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(1);
    expect(statuses).toContain(400);
    expect(fixture.liveGrantIds.has("grant-1")).toBe(false);
    expect(fixture.db.oauthAccessToken).toHaveLength(0);

    const successful = responses.find((response) => response.status === 200);
    if (successful) {
      const token = (await successful.json()) as { access_token: string };
      const protectedHandler = withMcpAuth(fixture.auth, async () =>
        Response.json({ ok: true })
      );
      const useToken = await protectedHandler(
        new Request(`${ORIGIN}/api/mcp`, {
          headers: { authorization: `Bearer ${token.access_token}` },
        })
      );
      expect(useToken.status).toBe(401);
    }
  });

  it("preserves forced consent through the plugin's direct login-resume path", async () => {
    const { db, handler } = createFixture();
    const clientId = await registerClient(handler);
    await createUser(handler); // discard this session intentionally

    const initial = await handler(new Request(authorizeUrl(clientId)));
    expect(initial.status).toBe(302);
    expect(initial.headers.get("location")).toMatch(/^\/login\?/);
    const promptCookie = requestCookies(initial);

    const signIn = await postJson(
      handler,
      "/sign-in/email",
      { email: EMAIL, password: PASSWORD },
      promptCookie
    );
    expect(signIn.status).toBe(302);
    const location = signIn.headers.get("location");
    expect(location).toBeTruthy();
    expect(new URL(location ?? "", ORIGIN).pathname).toBe("/mcp/consent");
    expect(db.verification).toHaveLength(1);
  });
});
