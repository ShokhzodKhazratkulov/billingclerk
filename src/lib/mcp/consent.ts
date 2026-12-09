import { randomBytes } from "node:crypto";
import { z } from "zod";
import prisma from "@/lib/db";
import { captureError } from "@/lib/observe";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { hashMcpAuthorizationCode } from "./authorization-code";
import { MCP_AUTHORIZATION_CODE_TTL_SECONDS } from "./oauth-contract";
import { logActionCritical } from "@/lib/audit-critical";
import { withOrg } from "@/lib/with-org";
import {
  capabilitiesForConsentSelection,
  mcpCapabilitiesEqual,
  mcpGrantCapabilities,
  type McpAccessLevel,
} from "./capabilities";

// Every consent request carries "offline_access" (the implemented refresh
// scope — see oauth-contract.ts). "write" is OPTIONAL and additive: a request
// that omits it parses exactly as before and yields a read-only grant
// (capabilitiesForRequestedScopes' default). The OAuth boundary canonicalizes
// a fresh explicit `offline_access write` request into the second tuple; Zod's
// `.tuple` keeps a third/duplicate/reordered value from widening authority.
const consentVerificationSchema = z
  .object({
    clientId: z.string().min(1),
    redirectURI: z.string().url(),
    scope: z.union([
      z.tuple([z.literal("offline_access")]),
      z.tuple([z.literal("offline_access"), z.literal("write")]),
    ]),
    userId: z.string().min(1),
    requireConsent: z.literal(true),
    state: z.string().nullable().optional(),
    codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
    codeChallengeMethod: z.string().refine((value) => value.toLowerCase() === "s256"),
    nonce: z.string().optional(),
  })
  .passthrough();

export interface McpConsentContext {
  clientId: string;
  clientName: string;
  /**
   * Where the authorization code will be sent if the user allows access. This
   * value already drove both the deny and accept redirects below; it was simply
   * never shown to the person deciding. Client name does not identify a client
   * under anonymous dynamic registration — the destination does.
   */
  redirectUri: string;
  scopes: string[];
  organizations: Array<{ id: string; name: string; role: string }>;
}

export class McpConsentError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409,
    message: string
  ) {
    super(message);
    this.name = "McpConsentError";
  }
}

async function verifiedConsentRequest(
  userId: string,
  consentCode: string,
  expectedClientId: string
) {
  const verification = await prisma.verification.findFirst({
    where: { identifier: consentCode, expiresAt: { gt: new Date() } },
    select: { id: true, value: true },
  });
  if (!verification) {
    throw new McpConsentError(404, "This consent request is invalid or expired.");
  }

  const parsedJson: unknown = (() => {
    try {
      return JSON.parse(verification.value);
    } catch {
      return null;
    }
  })();
  const parsed = consentVerificationSchema.safeParse(parsedJson);
  if (!parsed.success) {
    captureError(new Error("MCP consent Verification invariant is invalid"), {
      scope: "better-auth.mcp.consent-verification-invariant",
      extra: { verificationId: verification.id },
    });
    throw new McpConsentError(403, "This consent request does not belong to you.");
  }
  if (parsed.data.userId !== userId || parsed.data.clientId !== expectedClientId) {
    throw new McpConsentError(403, "This consent request does not belong to you.");
  }
  return {
    id: verification.id,
    originalValue: verification.value,
    data: parsed.data,
  };
}

async function loadMcpConsentContext(
  userId: string,
  consentCode: string,
  clientId: string
): Promise<{
  context: McpConsentContext;
  verification: Awaited<ReturnType<typeof verifiedConsentRequest>>;
}> {
  const request = await verifiedConsentRequest(userId, consentCode, clientId);
  const [client, memberships] = await Promise.all([
    prisma.oauthApplication.findUnique({
      where: { clientId: request.data.clientId },
      select: { name: true },
    }),
    prisma.userOrganization.findMany({
      where: { userId, status: "active" },
      orderBy: [{ createdAt: "asc" }, { orgId: "asc" }],
      select: {
        orgId: true,
        role: true,
        org: { select: { name: true } },
      },
    }),
  ]);
  if (!client) throw new McpConsentError(404, "OAuth client not found.");
  if (memberships.length === 0) {
    throw new McpConsentError(403, "You have no active organization membership.");
  }

  return {
    verification: request,
    context: {
      clientId: request.data.clientId,
      clientName: client.name,
      redirectUri: request.data.redirectURI,
      scopes: request.data.scope,
      organizations: memberships.map((membership) => ({
        id: membership.orgId,
        name: membership.org.name,
        role: membership.role,
      })),
    },
  };
}

export async function getMcpConsentContext(
  userId: string,
  consentCode: string,
  clientId: string
): Promise<McpConsentContext> {
  return (await loadMcpConsentContext(userId, consentCode, clientId)).context;
}

/** Deny without the plugin's malformed `?existing?error` redirect behavior. */
export async function denyMcpConsent(input: {
  userId: string;
  consentCode: string;
  clientId: string;
}): Promise<{ redirectURI: string }> {
  const verification = await verifiedConsentRequest(
    input.userId,
    input.consentCode,
    input.clientId
  );
  return prisma.$transaction(async (tx) => {
    const deleted = await tx.verification.deleteMany({
      where: {
        id: verification.id,
        value: verification.originalValue,
        expiresAt: { gt: new Date() },
      },
    });
    if (deleted.count !== 1) {
      throw new McpConsentError(409, "This consent request changed; try again.");
    }

    const redirect = new URL(verification.data.redirectURI);
    redirect.searchParams.set("error", "access_denied");
    redirect.searchParams.set("error_description", "User denied access");
    if (typeof verification.data.state === "string") {
      redirect.searchParams.set("state", verification.data.state);
    }
    return { redirectURI: redirect.toString() };
  });
}

/**
 * Atomically bind one org, make the consent code exchangeable, and record OAuth
 * consent. Keeping all three writes in one transaction prevents a live grant
 * from surviving when OAuth completion fails halfway through.
 */
export async function acceptMcpConsent(input: {
  userId: string;
  consentCode: string;
  clientId: string;
  orgId: string;
  /** The HTTP boundary requires this field. Internal legacy callers that omit
   * it fail narrow to View only; omission can never acquire a mutation. */
  accessLevel?: McpAccessLevel;
  /** Required independently of `accessLevel` for the high-risk Full TMS actions
   * tier. A crafted POST cannot skip the consent screen's warning checkbox. */
  fullAccessAcknowledged?: boolean;
  audit?: { route?: string; ip?: string; userAgent?: string };
}): Promise<{ grantId: string; redirectURI: string }> {
  const { context, verification } = await loadMcpConsentContext(
    input.userId,
    input.consentCode,
    input.clientId
  );
  const selectedAccessLevel = input.accessLevel ?? "view";
  if (
    selectedAccessLevel === "full" &&
    input.fullAccessAcknowledged !== true
  ) {
    throw new McpConsentError(
      403,
      "Confirm the Full TMS actions warning before granting this connector."
    );
  }
  const selected = context.organizations.find((org) => org.id === input.orgId);
  if (!selected) {
    throw new McpConsentError(403, "That organization is not available to you.");
  }
  const authorizationCode = randomBytes(24).toString("base64url");
  const authorizationCodeExpiresAt = new Date(
    Date.now() + MCP_AUTHORIZATION_CODE_TTL_SECONDS * 1000
  );
  const redirect = new URL(verification.data.redirectURI);
  redirect.searchParams.set("code", authorizationCode);
  if (typeof verification.data.state === "string") {
    redirect.searchParams.set("state", verification.data.state);
  }

  try {
    return await withOrg(input.orgId, async (tx) => {
      // Close the validation→write window: suspension/removal that commits
      // before this transaction reaches the write prevents the grant.
      const memberships = await tx.$queryRaw<
        Array<{ id: string; role: string; email: string }>
      >`
        SELECT membership."id", membership."role", actor."email"
        FROM public."UserOrganization" AS membership
        JOIN public."User" AS actor ON actor."id" = membership."userId"
        WHERE membership."userId" = ${input.userId}
          AND membership."orgId" = ${input.orgId}
          AND membership."status" = 'active'
        FOR SHARE OF membership
      `;
      if (memberships.length !== 1) {
        throw new McpConsentError(403, "That organization is no longer available.");
      }

      const client = await tx.oauthApplication.findUnique({
        where: { clientId: input.clientId },
        select: { name: true, disabled: true },
      });
      if (!client || client.disabled) {
        throw new McpConsentError(404, "OAuth client is no longer available.");
      }

      const requestedCapabilities = capabilitiesForConsentSelection(
        verification.data.scope,
        selectedAccessLevel
      );
      if (!requestedCapabilities) {
        throw new McpConsentError(
          403,
          "That access level is broader than this connector requested."
        );
      }
      // OAuth permits the authorization server to return a narrower scope
      // than the client requested. View-only consent removes `write` from the
      // authorization-code payload and token response as well as from the
      // immutable grant. Proposal, limited-action, and full levels persist or
      // mutate data, so they remain within OAuth's `write` umbrella while the
      // grant row carries the finer server-enforced distinction.
      const grantedScopes =
        selectedAccessLevel === "view"
          ? (["offline_access"] as const)
          : verification.data.scope;

      const existing = await tx.mcpGrant.findFirst({
        where: {
          userId: input.userId,
          clientId: input.clientId,
          revokedAt: null,
        },
        select: { id: true, orgId: true, capabilities: true },
      });
      let grantId: string;
      let grantDisposition: "created" | "reused" | "superseded";
      if (existing) {
        // Serialize reuse/supersession against revoke and another consent. If
        // consent locks first, revoke waits and then removes every artifact
        // written below. If revoke wins first, this recheck fails instead of
        // binding a fresh code to a tombstone. Exclusive locking also keeps
        // consent history singular.
        const locked = await tx.$queryRaw<
          Array<{ id: string; orgId: string; capabilities: string[] }>
        >`
          SELECT "id", "orgId", "capabilities"
          FROM public."McpGrant"
          WHERE "id" = ${existing.id}
            AND "userId" = ${input.userId}
            AND "clientId" = ${input.clientId}
            AND "revokedAt" IS NULL
          FOR UPDATE
        `;
        if (locked.length !== 1) {
          throw new McpConsentError(
            409,
            "This connector changed while consent was pending; try again."
          );
        }
        if (locked[0].orgId !== input.orgId) {
          // A live grant's tenant binding is immutable. Require the three-part
          // revoke and a new grant generation before any explicit org switch —
          // unchanged by capability, and checked before capability is even
          // considered, so a capability upgrade can never smuggle an org
          // switch through this path.
          throw new McpConsentError(
            409,
            "Revoke this connector before granting it to another organization."
          );
        }

        if (
          mcpCapabilitiesEqual(
            requestedCapabilities,
            mcpGrantCapabilities(locked[0].capabilities)
          )
        ) {
          // The live grant's capabilities are EXACTLY what this consent
          // requests (the common case: read-only requested, read-only already
          // held). Reuse is gated on equality, not subset — see
          // capabilities.ts's mcpCapabilitiesEqual doc comment for why a
          // subset check would let a write-capable grant survive
          // reconnection through a read-only consent screen.
          grantId = locked[0].id;
          grantDisposition = "reused";
        } else {
          // Rule 13: grants minted under the read-only promise are read-only
          // PERMANENTLY. `McpGrant.capabilities` is immutable once written
          // (enforce_mcp_grant_identity_immutable,
          // 20260805010000_mcp_grant_capabilities) — there is no UPDATE that
          // could widen OR narrow it even if code tried. Any capability
          // difference — this consent asking for MORE than the live grant
          // holds, or for LESS (reconnecting a write-capable grant through a
          // read-only screen must not leave it write-capable) — takes this
          // branch: revoke the old row — its own fields, including
          // `capabilities`, are never rewritten — and create a new one
          // carrying exactly the capabilities just consented to. Same
          // supersession shape "no live slot left to reuse" already uses
          // elsewhere in this table (McpGrant_live_unique permits exactly one
          // live row per user+client).
          const revoked = await tx.mcpGrant.updateMany({
            where: { id: locked[0].id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          if (revoked.count !== 1) {
            throw new McpConsentError(
              409,
              "This connector changed while consent was pending; try again."
            );
          }
          await tx.oauthAccessToken.deleteMany({
            where: { mcpGrantId: locked[0].id },
          });
          await tx.mcpAuthorizationCode.deleteMany({
            where: { mcpGrantId: locked[0].id },
          });

          const grant = await tx.mcpGrant.create({
            data: {
              userId: input.userId,
              orgId: input.orgId,
              clientId: input.clientId,
              clientName: client.name,
              capabilities: requestedCapabilities,
            },
            select: { id: true },
          });
          grantId = grant.id;
          grantDisposition = "superseded";
        }
      } else {
        const grant = await tx.mcpGrant.create({
          data: {
            userId: input.userId,
            orgId: input.orgId,
            clientId: input.clientId,
            clientName: client.name,
            capabilities: requestedCapabilities,
          },
          select: { id: true },
        });
        grantId = grant.id;
        grantDisposition = "created";
      }

      // Rotate to a fresh one-time authorization code inside this transaction.
      // Better Auth consumes it at token exchange; no second browser POST or
      // non-transactional plugin consent write can split the state.
      const tagged = await tx.verification.updateMany({
        where: {
          id: verification.id,
          value: verification.originalValue,
          expiresAt: { gt: new Date() },
        },
        data: {
          value: JSON.stringify({
            ...verification.data,
            scope: grantedScopes,
            requireConsent: false,
            mcpGrantId: grantId,
          }),
          identifier: authorizationCode,
          expiresAt: authorizationCodeExpiresAt,
        },
      });
      if (tagged.count !== 1) {
        throw new McpConsentError(409, "This consent request changed; try again.");
      }

      await tx.mcpAuthorizationCode.create({
        data: {
          codeHash: hashMcpAuthorizationCode(authorizationCode),
          mcpGrantId: grantId,
          clientId: input.clientId,
          redirectUri: verification.data.redirectURI,
          codeChallenge: verification.data.codeChallenge,
          codeChallengeMethod: verification.data.codeChallengeMethod,
          expiresAt: authorizationCodeExpiresAt,
        },
      });

      const now = new Date();
      await tx.oauthConsent.deleteMany({
        where: { userId: input.userId, clientId: input.clientId },
      });
      await tx.oauthConsent.create({
        data: {
          clientId: input.clientId,
          userId: input.userId,
          scopes: grantedScopes.join(" "),
          consentGiven: true,
          createdAt: now,
          updatedAt: now,
        },
      });

      // A connector grant is a credential/security boundary. Its receipt is
      // deliberately fail-CLOSED and lives in the SAME transaction as the
      // grant, one-time authorization-code binding, and OAuth consent. The
      // audit payload contains no consent code, authorization code, PKCE
      // challenge, redirect URI, state, client secret, or token material.
      await logActionCritical(
        {
          userId: input.userId,
          // Email + role come from the same transactional membership re-read,
          // so the actor snapshot matches the grant decision boundary.
          email: memberships[0].email,
          orgId: input.orgId,
          role: memberships[0].role,
        },
        {
          action: "mcp.grant.consent.accept",
          entityType: "McpGrant",
          entityId: grantId,
          changes: {
            after: {
              accessLevel: selectedAccessLevel,
              capabilities: requestedCapabilities,
              ...(selectedAccessLevel === "full"
                ? { fullAccessAcknowledged: true }
                : {}),
              disposition: grantDisposition,
            },
          },
          route: input.audit?.route,
          ip: input.audit?.ip,
          userAgent: input.audit?.userAgent,
        },
        tx
      );
      return { grantId, redirectURI: redirect.toString() };
    });
  } catch (error) {
    if (error instanceof McpConsentError) throw error;
    if (isUniqueViolation(error)) {
      throw new McpConsentError(409, "A connector grant was created concurrently.");
    }
    throw error;
  }
}
