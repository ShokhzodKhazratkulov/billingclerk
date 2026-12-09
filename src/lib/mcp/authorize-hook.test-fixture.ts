import { betterAuth } from "better-auth";
import {
  memoryAdapter,
  type MemoryDB,
} from "better-auth/adapters/memory";
import { parseSetCookieHeader } from "better-auth/cookies";
import { billingClerkMcp } from "./auth-plugin";
import { hashMcpAuthorizationCode } from "./authorization-code";
import {
  createMcpOAuthBoundary,
  type McpTokenGenerationLookup,
} from "./authorize-hook";
import {
  bindMcpTokenGeneration,
  withMcpTokenGenerationScope,
} from "./token-generation";

export const ORIGIN = "https://auth.example";
export const EMAIL = "mcp-test@example.com";
export const PASSWORD = "correct-horse-battery";
export const PKCE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const PKCE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

interface FixtureOptions {
  failCreateModel?: string;
  createFailure?: Error;
  reportCreateError?: (error: unknown, model: string) => void;
}

export function createFixture(fixtureOptions: FixtureOptions = {}) {
  const db: MemoryDB = {
    user: [],
    session: [],
    account: [],
    verification: [],
    oauthApplication: [],
    oauthAccessToken: [],
    oauthConsent: [],
    mcpAuthorizationCode: [],
  };
  const liveGrantIds = new Set<string>();
  let generationQueue = Promise.resolve();
  async function withGenerationLock<T>(work: () => Promise<T>): Promise<T> {
    const previous = generationQueue;
    let release: (() => void) | undefined;
    generationQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release?.();
    }
  }
  const lookup: McpTokenGenerationLookup = {
    findAuthorizationCode: async (code) => {
      const row = db.verification.find((item) => item.identifier === code);
      return row && typeof row.value === "string" && row.expiresAt instanceof Date
        ? { value: row.value, expiresAt: row.expiresAt }
        : null;
    },
    findAuthorizationCodeBinding: async (codeHash) => {
      const row = db.mcpAuthorizationCode.find(
        (item) => item.codeHash === codeHash
      );
      return row &&
        typeof row.mcpGrantId === "string" &&
        typeof row.clientId === "string" &&
        typeof row.redirectUri === "string" &&
        typeof row.codeChallenge === "string" &&
        typeof row.codeChallengeMethod === "string" &&
        row.expiresAt instanceof Date
        ? {
            mcpGrantId: row.mcpGrantId,
            clientId: row.clientId,
            redirectUri: row.redirectUri,
            codeChallenge: row.codeChallenge,
            codeChallengeMethod: row.codeChallengeMethod,
            expiresAt: row.expiresAt,
            exchangeClaimedAt:
              row.exchangeClaimedAt instanceof Date
                ? row.exchangeClaimedAt
                : null,
          }
        : null;
    },
    claimAuthorizationCode: async (codeHash, grantId) => {
      const row = db.mcpAuthorizationCode.find(
        (item) => item.codeHash === codeHash && item.mcpGrantId === grantId
      );
      if (!row || row.exchangeClaimedAt instanceof Date) return false;
      row.exchangeClaimedAt = new Date();
      return true;
    },
    findRefreshToken: async (refreshToken) => {
      const row = db.oauthAccessToken.find(
        (item) => item.refreshToken === refreshToken
      );
      return row && typeof row.mcpGrantId === "string"
        ? {
            id: String(row.id),
            clientId: String(row.clientId),
            mcpGrantId: row.mcpGrantId,
            refreshTokenExpiresAt: row.refreshTokenExpiresAt as Date,
            refreshTokenConsumedAt:
              row.refreshTokenConsumedAt instanceof Date
                ? row.refreshTokenConsumedAt
                : null,
          }
        : null;
    },
    findLiveGrant: async (grantId) => liveGrantIds.has(grantId),
    revokeTokenFamily: (grantId) =>
      withGenerationLock(async () => {
        liveGrantIds.delete(grantId);
        for (let index = db.oauthAccessToken.length - 1; index >= 0; index -= 1) {
          if (db.oauthAccessToken[index]?.mcpGrantId === grantId) {
            db.oauthAccessToken.splice(index, 1);
          }
        }
      }),
    findClient: async (clientId) => {
      const row = db.oauthApplication.find((item) => item.clientId === clientId);
      return row && typeof row.redirectUrls === "string"
        ? { redirectUrls: row.redirectUrls, disabled: Boolean(row.disabled) }
        : null;
    },
  };
  const memoryAdapterFactory = memoryAdapter(db);
  const generationGuardedMemoryAdapter: typeof memoryAdapterFactory = (
    adapterOptions
  ) => {
    const adapter = memoryAdapterFactory(adapterOptions);
    return {
      ...adapter,
      create: async (input) => {
        if (input.model === fixtureOptions.failCreateModel) {
          throw (
            fixtureOptions.createFailure ??
            new Error("injected adapter create failure")
          );
        }
        if (input.model === "oauthAccessToken") {
          return withGenerationLock(async () => {
            if (!liveGrantIds.has(String(input.data.mcpGrantId))) {
              // Mirror the PostgreSQL trigger used in production so handler-level
              // concurrency tests exercise the same revoke-vs-insert boundary.
              throw new Error("OAuth token requires its original live MCP grant");
            }
            return adapter.create(input);
          });
        }
        return adapter.create(input);
      },
    };
  };
  const auth = betterAuth({
    baseURL: ORIGIN,
    secret: "this-is-a-long-test-only-secret-value-123456789",
    database: bindMcpTokenGeneration(
      generationGuardedMemoryAdapter,
      async (sourceTokenId) => {
        const source = db.oauthAccessToken.find((item) => item.id === sourceTokenId);
        if (!source || source.refreshTokenConsumedAt instanceof Date) return false;
        source.refreshTokenConsumedAt = new Date();
        return true;
      },
      (grantId) => lookup.revokeTokenFamily(grantId, "refresh-token"),
      fixtureOptions.reportCreateError
    ),
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: false },
    hooks: { before: createMcpOAuthBoundary(lookup, `${ORIGIN}/api/mcp`) },
    plugins: [
      billingClerkMcp({
        loginPage: "/login",
        resource: `${ORIGIN}/api/mcp`,
        oidcConfig: {
          loginPage: "/login",
          allowDynamicClientRegistration: true,
          consentPage: "/mcp/consent",
          requirePKCE: true,
        },
      }),
    ],
  });
  const handler = (request: Request) =>
    withMcpTokenGenerationScope(() => auth.handler(request));
  return { auth, db, handler, liveGrantIds };
}

export function bindFixtureAuthorizationCode(
  db: MemoryDB,
  authorizationCode: string,
  grantId: string
): void {
  const verification = db.verification.find(
    (row) => row.identifier === authorizationCode
  );
  if (!verification || !(verification.expiresAt instanceof Date)) {
    throw new Error("Authorization-code Verification is missing");
  }
  const value = JSON.parse(String(verification.value)) as Record<string, unknown>;
  db.mcpAuthorizationCode.push({
    id: `binding-${db.mcpAuthorizationCode.length + 1}`,
    codeHash: hashMcpAuthorizationCode(authorizationCode),
    mcpGrantId: grantId,
    clientId: value.clientId,
    redirectUri: value.redirectURI,
    codeChallenge: value.codeChallenge,
    codeChallengeMethod: value.codeChallengeMethod,
    expiresAt: verification.expiresAt,
    exchangeClaimedAt: null,
    createdAt: new Date(),
  });
}

export async function prepareFixtureAuthorizationCode(
  fixture: ReturnType<typeof createFixture>,
  grantId = "grant-1"
) {
  const clientId = await registerClient(fixture.handler);
  const sessionCookie = requestCookies(await createUser(fixture.handler));
  const authorize = await fixture.handler(
    new Request(authorizeUrl(clientId), {
      headers: { cookie: sessionCookie },
    })
  );
  const consentUrl = new URL(authorize.headers.get("location") ?? "", ORIGIN);
  const consentCode = consentUrl.searchParams.get("consent_code");
  const verification = fixture.db.verification.find(
    (row) => row.identifier === consentCode
  );
  if (!verification) throw new Error("Consent verification was not created");

  const authorizationCode = `authorization-code-${grantId}`;
  verification.value = JSON.stringify({
    ...(JSON.parse(String(verification.value)) as Record<string, unknown>),
    requireConsent: false,
    mcpGrantId: grantId,
  });
  verification.identifier = authorizationCode;
  bindFixtureAuthorizationCode(fixture.db, authorizationCode, grantId);
  fixture.liveGrantIds.add(grantId);
  return {
    clientId,
    exchangeBody: {
      grant_type: "authorization_code",
      code: authorizationCode,
      client_id: clientId,
      redirect_uri: "https://client.example/cb",
      code_verifier: PKCE_VERIFIER,
      resource: `${ORIGIN}/api/mcp`,
    },
  };
}

export async function issueFixtureToken(
  fixture: ReturnType<typeof createFixture>,
  grantId = "grant-1"
): Promise<{
  clientId: string;
  accessToken: string;
  refreshToken: string;
}> {
  const prepared = await prepareFixtureAuthorizationCode(fixture, grantId);
  const exchange = await postJson(
    fixture.handler,
    "/mcp/token",
    prepared.exchangeBody
  );
  if (!exchange.ok) throw new Error("Authorization-code exchange failed");
  const token = (await exchange.json()) as {
    access_token: string;
    refresh_token: string;
  };
  return {
    clientId: prepared.clientId,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
  };
}

export async function postJson(
  handler: (request: Request) => Promise<Response>,
  path: string,
  body: Record<string, unknown>,
  cookie?: string
) {
  const headers = new Headers({
    "content-type": "application/json",
    origin: ORIGIN,
  });
  if (cookie) headers.set("cookie", cookie);
  return handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    })
  );
}

export function requestCookies(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header");
  return [...parseSetCookieHeader(setCookie)]
    .map(([name, attributes]) => `${name}=${attributes.value}`)
    .join("; ");
}

export async function registerClient(
  handler: (request: Request) => Promise<Response>
) {
  const response = await postJson(handler, "/mcp/register", {
    redirect_uris: ["https://client.example/cb"],
    token_endpoint_auth_method: "none",
  });
  if (response.status !== 201) throw new Error("MCP client registration failed");
  const body = (await response.json()) as { client_id: string; client_name?: string };
  if (body.client_name !== "Unnamed MCP client") {
    throw new Error("MCP client name default was not applied");
  }
  return body.client_id;
}

export async function createUser(handler: (request: Request) => Promise<Response>) {
  const response = await postJson(handler, "/sign-up/email", {
    email: EMAIL,
    password: PASSWORD,
    name: "MCP Test User",
  });
  if (response.status !== 200) throw new Error("MCP test user creation failed");
  return response;
}

export function authorizeUrl(
  clientId: string,
  prompt?: string,
  extra: Record<string, string> = {}
): string {
  const query = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: "https://client.example/cb",
    state: "state-1",
    code_challenge: PKCE_CHALLENGE,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/api/mcp`,
  });
  if (prompt) query.set("prompt", prompt);
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  return `${ORIGIN}/api/auth/mcp/authorize?${query}`;
}
