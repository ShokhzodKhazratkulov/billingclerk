import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { hashMcpAuthorizationCode } from "./authorization-code";
import { revokeReplayedMcpCredentialFamily } from "./grants";
import {
  setMcpRefreshTokenSource,
  setMcpTokenGrantId,
} from "./token-generation";

const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/u;

const boundAuthorizationCodeSchema = z
  .object({
    clientId: z.string().min(1),
    userId: z.string().min(1),
    redirectURI: z.string().url(),
    codeChallenge: z.string().min(1),
    codeChallengeMethod: z.string().min(1),
    scope: z.union([
      z.tuple([z.literal("offline_access")]),
      z.tuple([z.literal("offline_access"), z.literal("write")]),
    ]),
    requireConsent: z.literal(false),
    mcpGrantId: z.string().min(1),
  })
  .passthrough();

interface AuthorizationCodeBinding {
  mcpGrantId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  expiresAt: Date;
  exchangeClaimedAt: Date | null;
}

export interface McpTokenGenerationLookup {
  findAuthorizationCode(
    code: string
  ): Promise<{ value: string; expiresAt: Date } | null>;
  findAuthorizationCodeBinding(
    codeHash: string
  ): Promise<AuthorizationCodeBinding | null>;
  claimAuthorizationCode(codeHash: string, mcpGrantId: string): Promise<boolean>;
  findRefreshToken(
    refreshToken: string
  ): Promise<{
    id: string;
    clientId: string;
    mcpGrantId: string;
    refreshTokenExpiresAt: Date;
    refreshTokenConsumedAt: Date | null;
  } | null>;
  findLiveGrant(grantId: string, userId: string, clientId: string): Promise<boolean>;
  revokeTokenFamily(
    grantId: string,
    kind: "authorization-code" | "refresh-token"
  ): Promise<void>;
  findClient(
    clientId: string
  ): Promise<{ redirectUrls: string; disabled: boolean } | null>;
}

export const prismaTokenGenerationLookup: McpTokenGenerationLookup = {
  findAuthorizationCode: (code) =>
    prisma.verification.findFirst({
      where: { identifier: code },
      select: { value: true, expiresAt: true },
    }),
  findAuthorizationCodeBinding: (codeHash) =>
    prisma.mcpAuthorizationCode.findUnique({
      where: { codeHash },
      select: {
        mcpGrantId: true,
        clientId: true,
        redirectUri: true,
        codeChallenge: true,
        codeChallengeMethod: true,
        expiresAt: true,
        exchangeClaimedAt: true,
      },
    }),
  claimAuthorizationCode: async (codeHash, mcpGrantId) => {
    const claimed = await prisma.mcpAuthorizationCode.updateMany({
      where: { codeHash, mcpGrantId, exchangeClaimedAt: null },
      data: { exchangeClaimedAt: new Date() },
    });
    return claimed.count === 1;
  },
  findRefreshToken: (refreshToken) =>
    prisma.oauthAccessToken.findUnique({
      where: { refreshToken },
      select: {
        id: true,
        clientId: true,
        mcpGrantId: true,
        refreshTokenExpiresAt: true,
        refreshTokenConsumedAt: true,
      },
    }),
  findLiveGrant: async (grantId, userId, clientId) =>
    Boolean(
      await prisma.mcpGrant.findFirst({
        where: { id: grantId, userId, clientId, revokedAt: null },
        select: { id: true },
      })
    ),
  revokeTokenFamily: revokeReplayedMcpCredentialFamily,
  findClient: (clientId) =>
    prisma.oauthApplication.findUnique({
      where: { clientId },
      select: { redirectUrls: true, disabled: true },
    }),
};

export function bodyString(body: unknown, field: string): string | undefined {
  if (body instanceof FormData) {
    const value = body.get(field);
    return typeof value === "string" ? value : undefined;
  }
  if (!body || typeof body !== "object") return undefined;
  const value = (body as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}

function invalidGrant(description: string): never {
  throw new APIError("BAD_REQUEST", {
    error: "invalid_grant",
    error_description: description,
  });
}

function validS256Verifier(verifier: string, expectedChallenge: string): boolean {
  const actual = createHash("sha256").update(verifier).digest("base64url");
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expectedChallenge);
  return (
    actualBytes.length === expectedBytes.length &&
    timingSafeEqual(actualBytes, expectedBytes)
  );
}

async function validateAuthorizationCodeRequest(
  body: unknown,
  binding: Pick<
    AuthorizationCodeBinding,
    "clientId" | "redirectUri" | "codeChallenge" | "codeChallengeMethod"
  >,
  lookup: McpTokenGenerationLookup
): Promise<void> {
  const requestedClientId = bodyString(body, "client_id");
  if (!requestedClientId || requestedClientId !== binding.clientId) {
    throw new APIError("UNAUTHORIZED", {
      error: "invalid_client",
      error_description: "invalid client_id",
    });
  }
  if (bodyString(body, "redirect_uri") !== binding.redirectUri) {
    invalidGrant("authorization code redirect_uri does not match");
  }
  const client = await lookup.findClient(requestedClientId);
  if (!client || client.disabled) {
    throw new APIError("UNAUTHORIZED", {
      error: "invalid_client",
      error_description: "OAuth client is disabled or missing",
    });
  }
  const codeVerifier = bodyString(body, "code_verifier");
  if (
    !codeVerifier ||
    !PKCE_VERIFIER.test(codeVerifier) ||
    binding.codeChallengeMethod.toLowerCase() !== "s256" ||
    !validS256Verifier(codeVerifier, binding.codeChallenge)
  ) {
    invalidGrant("PKCE code verification failed");
  }
}

export async function bindTokenRequestToGrant(
  body: unknown,
  lookup: McpTokenGenerationLookup,
  expectedResource: string
): Promise<void> {
  if (bodyString(body, "resource") !== expectedResource) {
    throw new APIError("BAD_REQUEST", {
      error: "invalid_target",
      error_description: `The requested OAuth resource is not ${HAULSPAN_IDENTITY.webProductName} MCP.`,
    });
  }

  const grantType = bodyString(body, "grant_type");
  if (!grantType) {
    throw new APIError("BAD_REQUEST", {
      error: "invalid_request",
      error_description: "grant_type is required",
    });
  }
  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    throw new APIError("BAD_REQUEST", {
      error: "unsupported_grant_type",
      error_description: "Only authorization_code and refresh_token are supported.",
    });
  }

  if (grantType === "authorization_code") {
    const code = bodyString(body, "code");
    if (!code) return;
    const codeHash = hashMcpAuthorizationCode(code);
    const verification = await lookup.findAuthorizationCode(code);
    if (!verification) {
      const known = await lookup.findAuthorizationCodeBinding(codeHash);
      if (!known) return;
      if (known.exchangeClaimedAt) {
        await validateAuthorizationCodeRequest(body, known, lookup);
        await lookup.revokeTokenFamily(known.mcpGrantId, "authorization-code");
        invalidGrant("authorization code was already consumed");
      }
      if (known.expiresAt <= new Date()) invalidGrant("authorization code expired");
      await validateAuthorizationCodeRequest(body, known, lookup);
      captureError(new Error("MCP authorization code lost its Verification row"), {
        scope: "better-auth.mcp.authorization-code-invariant",
        extra: { grantId: known.mcpGrantId },
      });
      invalidGrant("authorization code is no longer available");
    }
    if (verification.expiresAt <= new Date()) {
      invalidGrant("authorization code expired");
    }
    const codeBinding = await lookup.findAuthorizationCodeBinding(codeHash);
    const parsed = boundAuthorizationCodeSchema.safeParse(
      (() => {
        try {
          return JSON.parse(verification.value) as unknown;
        } catch {
          return null;
        }
      })()
    );
    if (!parsed.success) {
      // A pre-consent code legitimately has no replay binding and does not
      // match the exchangeable schema. Once the atomic consent transaction has
      // written a binding, malformed Verification state is an invariant breach.
      if (codeBinding) {
        captureError(new Error("MCP authorization code has malformed stored state"), {
          scope: "better-auth.mcp.authorization-code-invariant",
          extra: { grantId: codeBinding.mcpGrantId, bindingPresent: true },
        });
      }
      invalidGrant("authorization code is not bound to an active consent grant");
    }
    if (
      !codeBinding ||
      codeBinding.mcpGrantId !== parsed.data.mcpGrantId ||
      codeBinding.clientId !== parsed.data.clientId ||
      codeBinding.redirectUri !== parsed.data.redirectURI ||
      codeBinding.codeChallenge !== parsed.data.codeChallenge ||
      codeBinding.codeChallengeMethod.toLowerCase() !==
        parsed.data.codeChallengeMethod.toLowerCase() ||
      codeBinding.expiresAt.getTime() !== verification.expiresAt.getTime()
    ) {
      captureError(new Error("MCP authorization code binding mismatch"), {
        scope: "better-auth.mcp.authorization-code-invariant",
        extra: { grantId: parsed.data.mcpGrantId },
      });
      invalidGrant("authorization code has no valid grant binding");
    }
    await validateAuthorizationCodeRequest(body, codeBinding, lookup);
    if (
      !(await lookup.findLiveGrant(
        parsed.data.mcpGrantId,
        parsed.data.userId,
        parsed.data.clientId
      ))
    ) {
      invalidGrant("authorization code grant was revoked");
    }
    if (!(await lookup.claimAuthorizationCode(codeHash, codeBinding.mcpGrantId))) {
      await lookup.revokeTokenFamily(
        codeBinding.mcpGrantId,
        "authorization-code"
      );
      invalidGrant("authorization code was already consumed");
    }
    setMcpTokenGrantId(parsed.data.mcpGrantId);
    return;
  }

  const refreshToken = bodyString(body, "refresh_token");
  if (!refreshToken) return;
  const source = await lookup.findRefreshToken(refreshToken);
  if (!source) return;
  if (!source.mcpGrantId) {
    invalidGrant("refresh token is not bound to a consent grant");
  }
  if (source.refreshTokenConsumedAt) {
    await lookup.revokeTokenFamily(source.mcpGrantId, "refresh-token");
    invalidGrant("refresh token was already consumed");
  }
  if (source.refreshTokenExpiresAt <= new Date()) {
    invalidGrant("refresh token expired");
  }
  const requestedClientId = bodyString(body, "client_id");
  if (!requestedClientId) return;
  if (source.clientId !== requestedClientId) {
    throw new APIError("UNAUTHORIZED", {
      error: "invalid_client",
      error_description: "invalid client_id",
    });
  }
  const client = await lookup.findClient(requestedClientId);
  if (!client || client.disabled) {
    throw new APIError("UNAUTHORIZED", {
      error: "invalid_client",
      error_description: "OAuth client is disabled or missing",
    });
  }
  setMcpRefreshTokenSource(source.mcpGrantId, source.id);
}
