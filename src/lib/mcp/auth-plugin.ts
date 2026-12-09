import "server-only";

import { mcp } from "better-auth/plugins";
import {
  MCP_AUTHORIZATION_CODE_TTL_SECONDS,
  MCP_DEFAULT_SCOPE,
} from "./oauth-contract";
import { MCP_WRITE_CAPABILITY } from "./capabilities";

/**
 * Extend the installed MCP plugin's adapter schema with our immutable token →
 * McpGrant generation key. Without declaring the field here, Better Auth's
 * adapter normalization strips the value before the database adapter sees it.
 */
export function billingClerkMcp(options: Parameters<typeof mcp>[0]) {
  const plugin = mcp({
    ...options,
    oidcConfig: {
      ...options.oidcConfig,
      loginPage: options.oidcConfig?.loginPage ?? options.loginPage,
      // The plugin defaults to openid and emits an unverifiable HS256 ID token.
      // Keep this OAuth-only. `write` is supported but never part of the
      // default; a connector must ask for it and the user must consent to it.
      defaultScope: MCP_DEFAULT_SCOPE,
      scopes: [MCP_WRITE_CAPABILITY],
      codeExpiresIn: MCP_AUTHORIZATION_CODE_TTL_SECONDS,
    },
  });
  return {
    ...plugin,
    schema: {
      ...plugin.schema,
      oauthAccessToken: {
        ...plugin.schema.oauthAccessToken,
        fields: {
          ...plugin.schema.oauthAccessToken.fields,
          mcpGrantId: { type: "string" as const },
          refreshTokenConsumedAt: {
            type: "date" as const,
            required: false,
          },
        },
      },
    },
  };
}
