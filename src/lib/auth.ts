import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { expo } from "@better-auth/expo";
import prisma from "./db";
import { appBaseUrl } from "./app-url";
import { billingClerkMcp } from "./mcp/auth-plugin";
import { protectMcpOAuthBoundary } from "./mcp/authorize-hook";
import { revokeReplayedMcpCredentialFamily } from "./mcp/grants";
import { bindMcpTokenGeneration } from "./mcp/token-generation";
import { captureError } from "./observe";
import { authTrustedOrigins } from "./auth-trusted-origins";
import { ensureSchedulesForOrg } from "./inbox/schedules";

/** The slice of better-auth's hook context we read: just the request headers.
 *  Structural (not the library type) so a library minor bump can't break us. */
interface HookCtxLike {
    headers?: { get?: (name: string) => string | null } | null;
}

export const INVITE_TOKEN_COOKIE = "invite_token";

/** Read the invite_token cookie that /accept-invite set from the emailed link. */
function tokenFromCtx(ctx: HookCtxLike | null | undefined): string {
    const cookieHeader = ctx?.headers?.get?.("cookie") ?? "";
    const m = cookieHeader.match(new RegExp(`(?:^|;\\s*)${INVITE_TOKEN_COOKIE}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : "";
}

/**
 * Resolve the exact Invitation a sign-in is accepting. Email is NOT globally
 * unique (one invite per org), so the TOKEN from the emailed link is the key.
 *
 * - Token present: look the invite up BY token (globally unique → one row),
 *   then verify the invited email matches the Google account. This ties signup
 *   to the specific link, so a leaked/guessed invited email alone can't self-
 *   signup, AND it disambiguates when the same email was invited to >1 org.
 * - No token: legacy/seeded invites (e.g. the bootstrap owner) carry no token.
 *   Fall back to the single pending invite for this email. Safe only because
 *   seeded invites are the lone tokenless rows.
 */
async function resolveInvite(email: string, ctx: HookCtxLike | null | undefined) {
    const presented = tokenFromCtx(ctx);
    if (presented) {
        const invite = await prisma.invitation.findUnique({ where: { token: presented } });
        // The token (the secret) was already matched exactly by findUnique, so no
        // constant-time compare is needed here. We only confirm the link's invitee
        // equals the authenticating Google account — email is not a secret, so a
        // plain !== is fine and leaks nothing.
        if (!invite || invite.email.toLowerCase() !== email) {
            return null;
        }
        return invite;
    }
    // Tokenless path: only seeded invites qualify. Reject any tokened invite
    // reached without its token (someone trying email-only signup on a real link).
    const pending = await prisma.invitation.findFirst({
        where: { email, acceptedAt: null, token: null },
        orderBy: { createdAt: "asc" },
    });
    return pending;
}

/**
 * Idempotently provision an org membership for an ALREADY-AUTHENTICATED user from
 * one pending invitation. Modern, tokened invitations must pass the exact
 * invite id already resolved from that token; only a legacy tokenless bootstrap
 * invitation may use email-only self-heal. Returns the provisioned orgId, or
 * null if there's nothing to do.
 *
 * This is the SELF-HEAL for the orphan-lockout class. better-auth commits the
 * User+Account before the create.after hook and never re-runs create-hooks for an
 * existing Account — so if first-signup provisioning failed (and the orphan-User
 * cleanup also failed), the user was permanently stuck with no membership. Calling
 * this on every sign-in (from requireOrgSession, before it 403s) re-attempts the
 * provision regardless of isRegister, closing the lockout for good.
 *
 * Safe to call on every authenticated request: one indexed tokenless-invite
 * lookup, then a no-op return when there is no legacy row (the common case).
 */
export async function provisionFromPendingInvite(
    userId: string,
    rawEmail: string,
    // When the caller already knows WHICH invite is being accepted (the signup
    // after-hook, which resolved it by the link's token), pass its id so we
    // provision into THAT org. Without it (the tokenless self-heal), we fall back
    // to the oldest pending invite for this email — the heal has no token cookie.
    inviteId?: string
): Promise<string | null> {
    const email = rawEmail.toLowerCase();
    // Prefer the explicitly-resolved invite (by id); else oldest pending for this
    // email, in any org. A tokenless seed invite also qualifies. The id lookup
    // still filters acceptedAt:null + email so a stale/foreign id can't be forced.
    const invite = inviteId
        ? await prisma.invitation.findFirst({
              where: { id: inviteId, email, acceptedAt: null },
          })
        : await prisma.invitation.findFirst({
              // A request without the exact link token may only heal a legacy
              // tokenless bootstrap invite. Tokened cross-org access must be
              // explicitly accepted through its one-time link.
              where: { email, acceptedAt: null, token: null },
              orderBy: { createdAt: "asc" },
          });
    if (!invite) return null;
    if (invite.expiresAt && invite.expiresAt < new Date()) return null;

    return prisma.$transaction(async (tx) => {
        let orgId = invite.orgId;
        const createdOrg = !orgId;
        if (!orgId) {
            const org = await tx.organization.create({
                data: { name: invite.newOrgName || `${email}'s Company` },
            });
            orgId = org.id;
        }
        // Driver is RLS-governed (deny-by-default on app.current_org, see
        // with-org.ts). This tx runs from better-auth's user.create hooks and
        // the requireOrgSession self-heal — NOT inside a request-scoped withOrg
        // — so the GUC must be bound on THIS tx before the driver read below.
        // Without it rls_app sees 0 Driver rows and every driver-role signup
        // fails closed as "no longer targets an active driver" (D-2026-0903-1).
        await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
        // The one-time schedule seed predates later tenant creation. A new
        // organization must enter the existing tick cadence in the SAME
        // provisioning transaction, after its RLS scope is bound. Existing
        // paused schedules are never touched by ensureSchedulesForOrg.
        if (createdOrg) await ensureSchedulesForOrg(tx, orgId, new Date());
        const role = invite.role || "owner";
        const driverId = role === "driver" ? invite.driverId : null;
        if (role === "driver") {
            if (!driverId) {
                throw new Error("driver invitation is missing its explicit driver link");
            }
            const driver = await tx.driver.findUnique({
                where: { orgId_id: { orgId, id: driverId } },
                select: { status: true },
            });
            if (!driver || driver.status !== "Active") {
                throw new Error("driver invitation no longer targets an active driver");
            }
        }
        await tx.userOrganization.upsert({
            where: { userId_orgId: { userId, orgId } },
            create: { userId, orgId, role, driverId },
            update: { role, driverId, status: "active" },
        });
        const accepted = await tx.invitation.updateMany({
            where: { id: invite.id, acceptedAt: null },
            data: { acceptedAt: new Date() },
        });
        if (accepted.count === 0) {
            // Lost a concurrent accept race — the other path provisioned. Not an
            // error for the heal: a membership now exists. Abort this tx so we
            // don't double-create an org (the orgId-null branch above).
            throw new Error("invitation accepted concurrently");
        }
        return orgId;
    });
}

/** Accept one exact token-bound invitation for an authenticated Google user. */
export async function provisionFromInviteToken(
    userId: string,
    rawEmail: string,
    rawToken: string
): Promise<string | null> {
    const token = rawToken.trim();
    const email = rawEmail.toLowerCase();
    if (!token) return null;
    const invite = await prisma.invitation.findUnique({ where: { token } });
    if (!invite || invite.email.toLowerCase() !== email) return null;
    if (invite.expiresAt && invite.expiresAt < new Date()) return null;
    if (!invite.acceptedAt) {
        return provisionFromPendingInvite(userId, email, invite.id);
    }
    if (!invite.orgId) return null;
    const membership = await prisma.userOrganization.findUnique({
        where: { userId_orgId: { userId, orgId: invite.orgId } },
        select: { status: true },
    });
    return membership?.status === "active" ? invite.orgId : null;
}

export const auth = betterAuth({
    // Better Auth appends basePath (/api/auth) internally. Keeping baseURL at
    // the public origin makes the OAuth issuer match protected-resource metadata.
    baseURL: appBaseUrl(),
    database: bindMcpTokenGeneration(
        prismaAdapter(prisma, {
            provider: "postgresql",
        }),
        async (sourceTokenId) => {
            const claimed = await prisma.oauthAccessToken.updateMany({
                where: {
                    id: sourceTokenId,
                    refreshTokenConsumedAt: null,
                },
                data: { refreshTokenConsumedAt: new Date() },
            });
            return claimed.count === 1;
        },
        (grantId) =>
            revokeReplayedMcpCredentialFamily(grantId, "refresh-token"),
        (error, model) => {
            captureError(error, {
                scope: "better-auth.adapter.create",
                extra: { model },
            });
        }
    ),
    secret: process.env.BETTER_AUTH_SECRET,
    // The custom atomic MCP consent boundary reads and updates Verification by
    // its raw code. Pin Better Auth's storage contract so future config drift
    // cannot silently hash or move those identifiers out of PostgreSQL.
    verification: {
        storeIdentifier: "plain",
        storeInDatabase: true,
    },
    onAPIError: {
        onError: (error) => {
            const statusCode =
                error && typeof error === "object" && "statusCode" in error &&
                typeof error.statusCode === "number"
                    ? error.statusCode
                    : null;
            if (statusCode === null || statusCode >= 500) {
                captureError(error, {
                    scope: "better-auth.api",
                    extra: statusCode === null ? undefined : { statusCode },
                });
            }
        },
    },
    trustedOrigins: authTrustedOrigins(),
    hooks: {
        before: protectMcpOAuthBoundary,
    },
    plugins: [
        expo(),
        billingClerkMcp({
            loginPage: "/login",
            resource: `${appBaseUrl()}/api/mcp`,
            oidcConfig: {
                loginPage: "/login",
                allowDynamicClientRegistration: true,
                consentPage: "/mcp/consent",
                requirePKCE: true,
            },
        }),
    ],
    socialProviders: {
        google: {
            clientId: process.env.GOOGLE_CLIENT_ID || "",
            clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
        }
    },
    databaseHooks: {
        user: {
            create: {
                // GATE: only an email with a pending (un-accepted) Invitation may
                // create an account. Replaces the hardcoded allowlist — the owner
                // now invites emails via Settings, no code change per customer.
                //
                // Invitation.email is NOT globally unique (one invite per org), so
                // the TOKEN from the emailed link — not the email — identifies the
                // exact invite being accepted. The /accept-invite page stashes that
                // token in the invite_token cookie before starting Google sign-in.
                before: async (user, ctx) => {
                    const email = user.email.toLowerCase();
                    const invite = await resolveInvite(email, ctx);
                    if (!invite) {
                        throw new Error("Access denied: this email has not been invited to the platform.");
                    }
                    if (invite.acceptedAt) {
                        // Single-use: a used invite should already have its user; block a
                        // second account on the same invitation.
                        throw new Error("Access denied: this invitation has already been used.");
                    }
                    if (invite.expiresAt && invite.expiresAt < new Date()) {
                        // Stale invite: a pending invite is not valid forever (an attacker who
                        // later controls an invited-but-unused email shouldn't get in).
                        throw new Error("Access denied: this invitation has expired. Ask for a new one.");
                    }
                    return { data: user };
                },
                // PROVISION: after the user row exists, give them an org + membership.
                // The before-hook guarantees a pending invite exists here.
                after: async (user, ctx) => {
                    const email = user.email.toLowerCase();
                    const invite = await resolveInvite(email, ctx);
                    if (!invite || invite.acceptedAt) return; // nothing to provision

                    try {
                        // Single source of truth: same idempotent provision the
                        // self-heal (requireOrgSession) uses. Pass the TOKEN-resolved
                        // invite.id so we provision into the org whose link the user
                        // actually clicked — not the oldest pending invite for their
                        // email (which would mis-route a user invited to >1 org).
                        await provisionFromPendingInvite(user.id, email, invite.id);
                    } catch (e) {
                        // Provisioning failed. Try to remove the orphan user so a retry is
                        // clean. better-auth commits the User+Account BEFORE this hook and
                        // never re-runs create-hooks for an existing Account, so a surviving
                        // orphan used to be a permanent lockout. That's now backstopped by
                        // the self-heal in requireOrgSession (re-provisions on the next
                        // authenticated request regardless), but we still best-effort delete
                        // here for a clean immediate retry, and we DON'T swallow a failure.
                        let cleanupFailed = false;
                        try {
                            await prisma.user.delete({ where: { id: user.id } });
                        } catch (delErr) {
                            cleanupFailed = true;
                            console.error("[auth] orphan-user cleanup FAILED after provisioning error", {
                                userId: user.id, email, provisionError: String(e), deleteError: String(delErr),
                            });
                        }
                        throw new Error(
                            cleanupFailed
                                ? "Account setup failed. Sign in again — it will finish setting up your access."
                                : "Account setup failed. Please try signing in again."
                        );
                    }
                },
            },
        },
    },
});
