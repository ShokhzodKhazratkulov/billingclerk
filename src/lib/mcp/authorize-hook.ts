import { APIError, createAuthMiddleware } from "better-auth/api";
import { appBaseUrl } from "@/lib/app-url";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import {
  canonicalMcpRequestedScope,
  MCP_DEFAULT_SCOPE,
  unsupportedMcpScopes,
} from "./oauth-contract";
import {
  bindTokenRequestToGrant,
  bodyString,
  prismaTokenGenerationLookup,
  type McpTokenGenerationLookup,
} from "./token-boundary";

export type { McpTokenGenerationLookup } from "./token-boundary";

const MCP_AUTHORIZE_PATH = "/mcp/authorize";
const MCP_TOKEN_PATH = "/mcp/token";
const MCP_CLIENT_NAME_MAX_LENGTH = 120;
const MCP_REDIRECT_URI_MAX_COUNT = 10;
const MCP_URI_MAX_BYTES = 2_048;
const MCP_REDIRECT_URIS_MAX_BYTES = 8_192;
const MCP_CLIENT_METADATA_MAX_BYTES = 4_096;
const UNSAFE_CLIENT_NAME_CHARACTERS = /[\p{Cc}\p{Cf}]/gu;
const PKCE_S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/u;

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function isAllowedMcpRedirectUri(value: string): boolean {
  try {
    // Better Auth persists multiple redirect URIs as comma-delimited text.
    // A comma inside one submitted URI would become a second registered URI.
    if (value.includes(",") || utf8Bytes(value) > MCP_URI_MAX_BYTES) return false;
    const url = new URL(value);
    if (url.hash || url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    if (url.protocol !== "http:") return false;
    const hostname = url.hostname.toLowerCase();
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

function isAllowedMcpLogoUri(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "string" && isAllowedMcpRedirectUri(value))
  );
}

function isBoundedMcpClientMetadata(value: unknown): boolean {
  if (value === undefined) return true;
  try {
    const serialized = JSON.stringify(value);
    return (
      typeof serialized === "string" &&
      utf8Bytes(serialized) <= MCP_CLIENT_METADATA_MAX_BYTES
    );
  } catch {
    return false;
  }
}

function normalizedMcpClientName(value: unknown): string {
  if (value === undefined || value === null) return "Unnamed MCP client";
  if (typeof value !== "string") {
    throw new APIError("BAD_REQUEST", {
      error: "invalid_client_metadata",
      error_description: "client_name must be text",
    });
  }
  const normalized = value
    .normalize("NFKC")
    .replace(UNSAFE_CLIENT_NAME_CHARACTERS, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) return "Unnamed MCP client";
  return Array.from(normalized).slice(0, MCP_CLIENT_NAME_MAX_LENGTH).join("");
}

async function registeredRedirect(
  query: Record<string, unknown> | undefined,
  lookup: McpTokenGenerationLookup
): Promise<URL> {
  const clientId = query?.client_id;
  const redirectUri = query?.redirect_uri;
  if (typeof clientId !== "string" || typeof redirectUri !== "string") {
    throw new APIError("BAD_REQUEST", {
      error: "invalid_request",
      error_description: "client_id and redirect_uri are required.",
    });
  }
  const client = await lookup.findClient(clientId);
  if (
    !client ||
    client.disabled ||
    !client.redirectUrls.split(",").includes(redirectUri)
  ) {
    throw new APIError("BAD_REQUEST", {
      error: "invalid_request",
      error_description: "The OAuth redirect URI is not registered.",
    });
  }
  return new URL(redirectUri);
}

function authorizationErrorUrl(
  redirect: URL,
  query: Record<string, unknown> | undefined,
  error: string,
  description: string
): string {
  redirect.searchParams.set("error", error);
  redirect.searchParams.set("error_description", description);
  if (typeof query?.state === "string") {
    redirect.searchParams.set("state", query.state);
  }
  return redirect.toString();
}

/**
 * Amendment A1: the installed MCP plugin issues a code whenever prompt is not
 * exactly "consent". Better Auth before hooks modify downstream input through
 * their returned context; assigning ctx.query directly does not propagate.
 */
export function createMcpOAuthBoundary(
  tokenLookup: McpTokenGenerationLookup = prismaTokenGenerationLookup,
  expectedResource = `${appBaseUrl()}/api/mcp`
) {
  return createAuthMiddleware(async (ctx) => {
    if (ctx.path === MCP_TOKEN_PATH) {
      const authorization = ctx.request?.headers.get("authorization");
      if (
        bodyString(ctx.body, "client_secret") !== undefined ||
        (authorization && /^Basic\s/iu.test(authorization))
      ) {
        throw new APIError("UNAUTHORIZED", {
          error: "invalid_client",
          error_description: `${HAULSPAN_IDENTITY.webProductName} accepts public PKCE clients only.`,
        });
      }
      await bindTokenRequestToGrant(ctx.body, tokenLookup, expectedResource);
      return;
    }

    if (ctx.path === "/mcp/register") {
      const tokenEndpointAuthMethod = ctx.body.token_endpoint_auth_method;
      if (
        tokenEndpointAuthMethod !== undefined &&
        tokenEndpointAuthMethod !== "none"
      ) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_client_metadata",
          error_description: "Only public PKCE clients are supported.",
        });
      }
      const redirectUris = ctx.body.redirect_uris;
      if (
        !Array.isArray(redirectUris) ||
        redirectUris.length === 0 ||
        redirectUris.length > MCP_REDIRECT_URI_MAX_COUNT ||
        new Set(redirectUris).size !== redirectUris.length ||
        redirectUris.reduce(
          (total, redirectUri) =>
            total +
            (typeof redirectUri === "string" ? utf8Bytes(redirectUri) : 0),
          0
        ) > MCP_REDIRECT_URIS_MAX_BYTES ||
        redirectUris.some(
          (redirectUri) =>
            typeof redirectUri !== "string" ||
            !isAllowedMcpRedirectUri(redirectUri)
        )
      ) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_redirect_uri",
          error_description:
            "Redirect URIs must use HTTPS or HTTP loopback and must not contain a fragment.",
        });
      }
      if (
        !isAllowedMcpLogoUri(ctx.body.logo_uri) ||
        !isBoundedMcpClientMetadata(ctx.body.metadata)
      ) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_client_metadata",
          error_description: `Client logo and metadata exceed ${HAULSPAN_IDENTITY.webProductName} limits.`,
        });
      }

      const grantTypes = ctx.body.grant_types;
      if (
        (grantTypes !== undefined && !Array.isArray(grantTypes)) ||
        (Array.isArray(grantTypes) &&
          (grantTypes.length !== 2 ||
            !grantTypes.includes("authorization_code") ||
            !grantTypes.includes("refresh_token")))
      ) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_client_metadata",
          error_description:
            "grant_types must contain authorization_code and refresh_token.",
        });
      }

      const responseTypes = ctx.body.response_types;
      if (
        (responseTypes !== undefined && !Array.isArray(responseTypes)) ||
        (Array.isArray(responseTypes) &&
          (!responseTypes.includes("code") ||
            responseTypes.some((responseType) => responseType !== "code")))
      ) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_client_metadata",
          error_description: "Only the code response type is supported.",
        });
      }

      if (ctx.body.scope !== undefined && typeof ctx.body.scope !== "string") {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_client_metadata",
          error_description: "scope must be a space-delimited string.",
        });
      }
      const invalidScopes = unsupportedMcpScopes(ctx.body.scope);
      const registeredScope = canonicalMcpRequestedScope(ctx.body.scope);
      if (invalidScopes.length > 0 || registeredScope === null) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_client_metadata",
          error_description:
            invalidScopes.length > 0
              ? `Unsupported scopes: ${invalidScopes.join(", ")}`
              : `scope must include ${MCP_DEFAULT_SCOPE} exactly once and may add write once.`,
        });
      }

      // DCR client_name is attacker-controlled display text. Bound it and strip
      // control/bidi formatting before it can enter consent or revoke UI.
      return {
        context: {
          body: {
            ...ctx.body,
            client_name: normalizedMcpClientName(ctx.body.client_name),
            token_endpoint_auth_method: "none",
            grant_types: grantTypes ?? ["authorization_code", "refresh_token"],
            response_types: responseTypes ?? ["code"],
            ...(ctx.body.scope === undefined
              ? {}
              : { scope: registeredScope }),
          },
        },
      };
    }

    if (ctx.path !== MCP_AUTHORIZE_PATH) return;
    // From this point onward the callback is known to belong to this client, so
    // every OAuth error can safely return there with the caller's state intact.
    const redirect = await registeredRedirect(ctx.query, tokenLookup);

    const requestedResource = ctx.query?.resource;
    if (requestedResource !== expectedResource) {
      throw ctx.redirect(
        authorizationErrorUrl(
          redirect,
          ctx.query,
          "invalid_target",
          `The requested OAuth resource is not ${HAULSPAN_IDENTITY.webProductName} MCP.`
        )
      );
    }

    const requestedScope = ctx.query?.scope;
    if (requestedScope !== undefined && typeof requestedScope !== "string") {
      throw ctx.redirect(
        authorizationErrorUrl(
          redirect,
          ctx.query,
          "invalid_request",
          "scope must be a single space-delimited value."
        )
      );
    }
    const invalidScopes = unsupportedMcpScopes(requestedScope);
    const canonicalRequestedScope = canonicalMcpRequestedScope(requestedScope);
    if (invalidScopes.length > 0 || canonicalRequestedScope === null) {
      throw ctx.redirect(
        authorizationErrorUrl(
          redirect,
          ctx.query,
          "invalid_scope",
          invalidScopes.length > 0
            ? `Unsupported scopes: ${invalidScopes.join(", ")}`
            : `Scope must include ${MCP_DEFAULT_SCOPE} exactly once and may add write once.`
        )
      );
    }

    if (ctx.query?.response_type !== "code") {
      throw ctx.redirect(
        authorizationErrorUrl(
          redirect,
          ctx.query,
          "unsupported_response_type",
          `${HAULSPAN_IDENTITY.webProductName} supports only the authorization code flow.`
        )
      );
    }

    const codeChallenge = ctx.query?.code_challenge;
    const codeChallengeMethod = ctx.query?.code_challenge_method;
    if (
      typeof codeChallenge !== "string" ||
      !PKCE_S256_CHALLENGE.test(codeChallenge) ||
      typeof codeChallengeMethod !== "string"
    ) {
      throw ctx.redirect(
        authorizationErrorUrl(
          redirect,
          ctx.query,
          "invalid_request",
          "PKCE code_challenge and code_challenge_method are required."
        )
      );
    }
    if (codeChallengeMethod.toLowerCase() !== "s256") {
      throw ctx.redirect(
        authorizationErrorUrl(
          redirect,
          ctx.query,
          "invalid_request",
          "Only the S256 PKCE code challenge method is supported."
        )
      );
    }

    const prompt = ctx.query?.prompt;
    if (prompt === undefined || prompt === "consent") {
      return {
        context: {
          query: {
            ...ctx.query,
            prompt: "consent",
            scope: canonicalRequestedScope,
          },
        },
      };
    }

    // `prompt=none` explicitly forbids interaction. OAuth authorization errors
    // return to a previously registered redirect URI with state preserved.
    if (prompt === "none") {
      throw ctx.redirect(
        authorizationErrorUrl(
          redirect,
          ctx.query,
          "consent_required",
          `${HAULSPAN_IDENTITY.webProductName} requires interactive organization consent.`
        )
      );
    }

    // Other/composite prompt values are not implemented by better-auth's MCP
    // endpoint and otherwise fall into the same bare-code branch.
    throw ctx.redirect(
      authorizationErrorUrl(
        redirect,
        ctx.query,
        "invalid_request",
        "Unsupported OAuth prompt value."
      )
    );
  });
}

export const protectMcpOAuthBoundary = createMcpOAuthBoundary();
