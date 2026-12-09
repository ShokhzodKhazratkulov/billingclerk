import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import type { DBAdapterInstance } from "@better-auth/core/db/adapter";
import { APIError } from "better-auth/api";
import { errorText } from "@/lib/prisma-errors";

interface McpTokenGenerationStore {
  grantId: string | null;
  refreshSourceTokenId: string | null;
  createdTokenId: string | null;
}

const tokenGeneration = new AsyncLocalStorage<McpTokenGenerationStore>();

/** Isolate generation state for one Better Auth HTTP request. */
export function withMcpTokenGenerationScope<T>(work: () => T): T {
  return tokenGeneration.run(
    { grantId: null, refreshSourceTokenId: null, createdTokenId: null },
    work
  );
}

/** Bind downstream OAuth token creation to the credential's original grant. */
export function setMcpTokenGrantId(grantId: string): void {
  const store = tokenGeneration.getStore();
  if (!store) {
    throw new Error("MCP token generation scope is missing");
  }
  store.grantId = grantId;
  store.refreshSourceTokenId = null;
}

/** Carry the exact refresh-token row into the adapter's atomic rotation CAS. */
export function setMcpRefreshTokenSource(
  grantId: string,
  sourceTokenId: string
): void {
  const store = tokenGeneration.getStore();
  if (!store) {
    throw new Error("MCP token generation scope is missing");
  }
  store.grantId = grantId;
  store.refreshSourceTokenId = sourceTokenId;
}

/** Internal adapter seam; exported only so concurrency isolation is testable. */
export function mcpTokenGrantIdForAdapter(): string {
  const grantId = tokenGeneration.getStore()?.grantId;
  if (!grantId) {
    throw new Error("OAuth token creation is missing an MCP grant generation");
  }
  return grantId;
}

/** Take the token created by this request so a failed HTTP response can revoke it. */
export function takeFailedMcpTokenId(): string | null {
  const store = tokenGeneration.getStore();
  const tokenId = store?.createdTokenId ?? null;
  if (store) store.createdTokenId = null;
  return tokenId;
}

function mcpTokenGenerationForAdapter(): {
  grantId: string;
  refreshSourceTokenId: string | null;
} {
  const store = tokenGeneration.getStore();
  if (!store?.grantId) {
    throw new Error("OAuth token creation is missing an MCP grant generation");
  }
  return {
    grantId: store.grantId,
    refreshSourceTokenId: store.refreshSourceTokenId,
  };
}

function isMcpGrantConstraint(error: unknown): boolean {
  const message = errorText(error);
  return (
    message.includes("OAuth token requires its original live MCP grant") ||
    message.includes("MCP OAuth token requires a user")
  );
}

/**
 * better-auth does not carry custom token fields from an authorization code or
 * refresh token into the row it creates. Stamp the request-scoped grant id at
 * the adapter boundary; PostgreSQL then validates that exact generation.
 */
export function bindMcpTokenGeneration(
  adapterFactory: DBAdapterInstance,
  claimRefreshToken: (sourceTokenId: string) => Promise<boolean>,
  revokeTokenFamily: (grantId: string) => Promise<void>,
  reportCreateError?: (error: unknown, model: string) => void
): DBAdapterInstance {
  return (options) => {
    const adapter = adapterFactory(options);
    const createWithMcpGeneration = async (
      input: Parameters<typeof adapter.create>[0]
    ): Promise<unknown> => {
      if (input.model === "oauthAccessToken") {
        const generation = mcpTokenGenerationForAdapter();
        if (generation.refreshSourceTokenId) {
          // This runs only after Better Auth validates the refresh request.
          // The database CAS makes concurrent use single-winner. Losing the
          // race is replay evidence, so revoke the entire grant generation.
          // Better Auth exposes no transaction spanning this adapter wrapper
          // and its token insert. A downstream failure therefore spends the
          // refresh token; a retry deterministically revokes the family. This
          // is intentionally conservative and never permits a second mint.
          const claimed = await claimRefreshToken(
            generation.refreshSourceTokenId
          );
          if (!claimed) {
            await revokeTokenFamily(generation.grantId);
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "refresh token was already consumed",
            });
          }
        }
        Object.assign(input.data, {
          mcpGrantId: generation.grantId,
        });
      }
      let created;
      try {
        created = await adapter.create(input);
      } catch (error) {
        if (input.model === "oauthAccessToken" && isMcpGrantConstraint(error)) {
          throw new APIError("BAD_REQUEST", {
            error: "invalid_grant",
            error_description: "The connector grant was revoked.",
          });
        }
        reportCreateError?.(error, input.model);
        throw error;
      }
      if (
        input.model === "oauthAccessToken" &&
        created &&
        typeof created === "object" &&
        "id" in created &&
        typeof created.id === "string"
      ) {
        const store = tokenGeneration.getStore();
        if (store) store.createdTokenId = created.id;
      }
      return created;
    };
    const boundAdapter: typeof adapter = {
      ...adapter,
      // Better Auth lets callers independently choose the generic return shape.
      // This transparent wrapper returns the underlying adapter value unchanged.
      create: createWithMcpGeneration as typeof adapter.create,
    };
    return boundAdapter;
  };
}
