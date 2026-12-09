import { z } from "zod";

// The Haulspan Command MCP authorization server is OAuth-only. `offline_access`
// remains the read-only default and causes issuance/rotation of a refresh token.
// `write` is additive and must be requested explicitly so an existing connector
// can never gain mutation authority merely because this server learned new tools.
export const MCP_OAUTH_SCOPES = ["offline_access", "write"] as const;
export const MCP_DEFAULT_SCOPE = "offline_access";
export const MCP_WRITE_SCOPE = "offline_access write";
export const MCP_AUTHORIZATION_CODE_TTL_SECONDS = 10 * 60;

export type McpCanonicalScope =
  | typeof MCP_DEFAULT_SCOPE
  | typeof MCP_WRITE_SCOPE;

/**
 * Validate OAuth's set-like scope value and return the one canonical ordering
 * accepted by the consent/token schemas. A blank/omitted request is the
 * read-only default; duplicates, `write` without refresh semantics, and unknown
 * tokens are refused instead of being normalized into broader authority.
 */
export function canonicalMcpRequestedScope(
  rawScope: unknown
): McpCanonicalScope | null {
  if (rawScope === undefined || rawScope === null) return MCP_DEFAULT_SCOPE;
  if (typeof rawScope !== "string") return null;
  const tokens = rawScope.trim() === "" ? [] : rawScope.trim().split(/\s+/u);
  if (tokens.length === 0) return MCP_DEFAULT_SCOPE;
  if (new Set(tokens).size !== tokens.length) return null;
  if (
    !tokens.includes("offline_access") ||
    tokens.some(
      (scope) =>
        !MCP_OAUTH_SCOPES.includes(
          scope as (typeof MCP_OAUTH_SCOPES)[number]
        )
    )
  ) {
    return null;
  }
  return tokens.includes("write") ? MCP_WRITE_SCOPE : MCP_DEFAULT_SCOPE;
}

const authorizationServerMetadataSchema = z
  .object({
    issuer: z.string().url(),
    authorization_endpoint: z.string().url(),
    token_endpoint: z.string().url(),
    registration_endpoint: z.string().url(),
    response_types_supported: z.array(z.string()).min(1),
    response_modes_supported: z.array(z.string()).min(1),
    grant_types_supported: z.array(z.string()).min(1),
    token_endpoint_auth_methods_supported: z.array(z.string()).min(1),
    code_challenge_methods_supported: z.array(z.string()).min(1),
  })
  .passthrough();

const protectedResourceMetadataSchema = z
  .object({
    resource: z.string().url(),
    authorization_servers: z.array(z.string().url()).min(1),
    bearer_methods_supported: z.array(z.string()).min(1),
  })
  .passthrough();

/**
 * Publish RFC 8414 OAuth metadata only. In better-auth 1.6.23 the MCP helper
 * falsely advertises OIDC userinfo/JWKS/RS256 capabilities whose endpoints do
 * not exist, so this allowlist is an interoperability and credential boundary.
 */
export function publicMcpAuthorizationServerMetadata(input: unknown) {
  const metadata = authorizationServerMetadataSchema.parse(input);
  return {
    issuer: metadata.issuer,
    authorization_endpoint: metadata.authorization_endpoint,
    token_endpoint: metadata.token_endpoint,
    registration_endpoint: metadata.registration_endpoint,
    scopes_supported: [...MCP_OAUTH_SCOPES],
    response_types_supported: metadata.response_types_supported,
    response_modes_supported: metadata.response_modes_supported,
    grant_types_supported: metadata.grant_types_supported,
    // Haulspan Command accepts public PKCE clients only. Do not advertise the
    // plugin's confidential-client paths that this boundary deliberately rejects.
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: metadata.code_challenge_methods_supported,
  };
}

/** Publish only protected-resource capabilities that the MCP route implements. */
export function publicMcpProtectedResourceMetadata(input: unknown) {
  const metadata = protectedResourceMetadataSchema.parse(input);
  return {
    resource: metadata.resource,
    authorization_servers: metadata.authorization_servers,
    scopes_supported: [...MCP_OAUTH_SCOPES],
    bearer_methods_supported: metadata.bearer_methods_supported,
  };
}

export function unsupportedMcpScopes(rawScope: unknown): string[] {
  if (typeof rawScope !== "string" || rawScope.trim() === "") return [];
  return rawScope
    .split(/\s+/)
    .filter(
      (scope) =>
        !MCP_OAUTH_SCOPES.includes(
          scope as (typeof MCP_OAUTH_SCOPES)[number]
        )
    );
}
