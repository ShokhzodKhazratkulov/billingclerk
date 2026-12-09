/**
 * AR-agent — the unattended-send AUTHORIZATION record (R2 fix, §B).
 *
 * `ArAgentConfig` is a JSON blob in OrgConfig, not a table, so there is nowhere
 * to stamp an actor. Sending collections email unattended, from a real business
 * mailbox, in the company's name, to a payer, is exactly the capability that must
 * name the human who granted it — so it gets its own row, its own audit trail and
 * its own revocation.
 *
 * This row is ALSO the only thing that selects which GmailConnection AR may send
 * through. @@unique([orgId]) means the agent never enumerates mailboxes: there is
 * no first-by-createdAt heuristic and no "refuse when more than one" rule,
 * because there is never more than one.
 *
 * SERVER-ONLY. Structurally mirrors gmail/customer-update-delivery.ts's
 * evaluateEligibility — deliberately, so the two unattended-send features are
 * reviewed against the same shape.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { canUseGmailConnection } from "@/lib/gmail/access";
import {
  GMAIL_ACCESS_MODES,
  GMAIL_CONNECTION_STATUSES,
} from "@/lib/gmail/types";
import { AR_UNKNOWN_STREAK_LIMIT } from "@/lib/ar-agent/config";

/**
 * Which org roles may hold an AR send authorization.
 *
 * Deliberately NARROWER than customer-update's {owner, admin, dispatcher} and
 * than GMAIL_SEND_ROLES ({owner, admin, dispatcher, accountant}): dunning is
 * money-facing and speaks for the company to a payer. A demotion from admin to
 * dispatcher kills AR sending on the very next attempt, because this set is
 * re-evaluated against LIVE membership inside every send.
 */
export const AR_AUTOMATION_ROLES = new Set(["owner", "admin"]);

/** Why a send is not authorized. Each maps to owner-facing copy, never a 500. */
export type ArSendIneligibilityCode =
  | "no_authorization"
  | "authorization_disabled"
  | "membership_revoked"
  | "role_insufficient"
  | "connection_inactive"
  | "mailbox_grant_revoked";

/**
 * The three codes that mean the grant is GENUINELY GONE rather than temporarily
 * unusable. These auto-disable the authorization so the agent stops retrying
 * every pass and a human is asked instead — the same "disable the automation and
 * raise an attention code" move as customer-update-outbox.ts.
 *
 * `connection_inactive` is deliberately NOT here: a mailbox in ReauthRequired
 * heals itself when the owner re-authorizes, and disabling the authorization
 * would force them to re-grant a capability they never revoked.
 */
const CODES_THAT_DISABLE = new Set<ArSendIneligibilityCode>([
  "membership_revoked",
  "role_insufficient",
  "mailbox_grant_revoked",
]);

export type ArSendEligibility =
  | {
      ok: true;
      connectionId: string;
      authorizedByUserId: string;
      settingsVersion: number;
      /**
       * The address that will appear in the From line of every collections
       * email. THE C-18 deciding fact: it must reach the grant screen, the
       * settings list and the approve toast, or none of those surfaces is
       * trustworthy.
       */
      mailbox: string;
    }
  | { ok: false; code: ArSendIneligibilityCode };

/**
 * Re-check EVERYTHING about the authorization against live state. Run inside the
 * claim transaction (all tables RLS-governed, GUC already set) AND again
 * immediately before the irreversible Gmail call.
 *
 * The order is deliberate: cheapest and most-likely-absent first, so a
 * kill-switched or never-granted org costs one indexed read.
 */
export async function evaluateArSendEligibility(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<ArSendEligibility> {
  const auth = await tx.arSendAuthorization.findFirst({
    where: { orgId },
    include: {
      connection: {
        include: { inboxGrants: { select: { role: true, userId: true } } },
      },
    },
  });
  if (!auth) return { ok: false, code: "no_authorization" };
  // Positive predicate on a nullable column (C-1): revokedAt IS NULL, never {not:}.
  if (!auth.enabled || auth.revokedAt !== null) {
    return { ok: false, code: "authorization_disabled" };
  }

  // The AUTHORIZING human must still be an active member. An immutable actor
  // snapshot is the audit trail; it is never the live permission.
  const membership = await tx.userOrganization.findFirst({
    where: { orgId, userId: auth.authorizedByUserId, status: "active" },
    select: { role: true },
  });
  if (!membership) return { ok: false, code: "membership_revoked" };
  if (!AR_AUTOMATION_ROLES.has(membership.role)) {
    return { ok: false, code: "role_insufficient" };
  }

  const connection = auth.connection;
  if (
    connection.status !== GMAIL_CONNECTION_STATUSES.ACTIVE ||
    !(GMAIL_ACCESS_MODES as readonly string[]).includes(connection.accessMode)
  ) {
    return { ok: false, code: "connection_inactive" };
  }

  // The per-inbox grant (Private/Roles/Users/Everyone) — independent of the
  // coarse org role above. `email` is passed for shape parity with the
  // customer-update helper; canUseGmailConnection reads only userId and role.
  const allowed = canUseGmailConnection(
    {
      orgId,
      userId: auth.authorizedByUserId,
      email: auth.authorizedByEmail,
      role: membership.role,
    },
    {
      ...connection,
      accessMode:
        connection.accessMode as (typeof GMAIL_ACCESS_MODES)[number],
    },
    "send"
  );
  if (!allowed) return { ok: false, code: "mailbox_grant_revoked" };

  return {
    ok: true,
    connectionId: auth.gmailConnectionId,
    authorizedByUserId: auth.authorizedByUserId,
    settingsVersion: auth.settingsVersion,
    mailbox: connection.emailAddress,
  };
}

/**
 * Record WHY sending was refused, and disable the authorization when the grant is
 * genuinely gone. Idempotent and guarded; never throws into the send path (a
 * bookkeeping failure must not mask the real result).
 *
 * C-2 note: this is hygiene for the settings screen, NOT the enforcement
 * boundary. The per-send re-check above is the boundary; nothing reads
 * attentionCode to decide whether a send may happen.
 */
export async function flagArSendAuthorizationTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  code: ArSendIneligibilityCode,
  now: Date
): Promise<void> {
  const disable = CODES_THAT_DISABLE.has(code);
  await tx.arSendAuthorization.updateMany({
    where: { orgId },
    data: {
      attentionCode: code,
      attentionAt: now,
      ...(disable ? { enabled: false, settingsVersion: { increment: 1 } } : {}),
    },
  });
}

/**
 * The AMBIGUITY CIRCUIT BREAKER (§B-Δ2). Called from the finalize tx with the
 * outcome that was just recorded.
 *
 * `accepted` resets the streak to 0. `unknown` increments it, and at
 * AR_UNKNOWN_STREAK_LIMIT the authorization disables itself with
 * "send_unknown_streak". Every other outcome leaves the counter alone — a
 * provable non-send says nothing about whether the transport is broken.
 *
 * Why a streak and not a single strike: each `unknown` already costs a cap slot
 * and puts its broker under a 4-day cooldown, so a flaky provider can quietly eat
 * a whole day's budget. Three consecutive is a broken transport, not noise, and
 * at that point stopping and asking a human beats spending the allowance.
 *
 * Returns true when this call tripped the breaker (for the caller's logging).
 */
export async function recordArSendAmbiguityTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  outcome: string,
  now: Date
): Promise<boolean> {
  if (outcome === "accepted") {
    await tx.arSendAuthorization.updateMany({
      where: { orgId },
      data: { consecutiveUnknownSends: 0 },
    });
    return false;
  }
  if (outcome !== "unknown") return false;

  const auth = await tx.arSendAuthorization.findFirst({
    where: { orgId },
    select: { consecutiveUnknownSends: true },
  });
  if (!auth) return false;
  const next = auth.consecutiveUnknownSends + 1;
  const trip = next >= AR_UNKNOWN_STREAK_LIMIT;
  await tx.arSendAuthorization.updateMany({
    where: { orgId },
    data: {
      consecutiveUnknownSends: next,
      ...(trip
        ? {
            enabled: false,
            attentionCode: "send_unknown_streak",
            attentionAt: now,
            settingsVersion: { increment: 1 },
          }
        : {}),
    },
  });
  return trip;
}

/**
 * Disable the AR send authorization the moment its mailbox is disconnected.
 * Called from the SAME transaction as the GmailConnection status:"Revoked" wipe,
 * beside the existing pauseCustomerUpdatesForConnectionTx.
 *
 * This is C-18 hygiene, not enforcement: without it the settings screen shows
 * "enabled, healthy" against a dead mailbox until the next send attempt happens
 * to fail. The per-send re-check remains the actual boundary (C-2 — the screen is
 * never the guard).
 *
 * It NEVER deletes the row: the authorizedBy* snapshot is the audit trail of who
 * granted an unattended external capability, and that must survive the mailbox.
 *
 * Returns the number of authorizations paused.
 */
export async function pauseArSendAuthorizationForConnectionTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  gmailConnectionId: string,
  now = new Date()
): Promise<number> {
  const changed = await tx.arSendAuthorization.updateMany({
    where: { orgId, gmailConnectionId, enabled: true },
    data: {
      enabled: false,
      attentionCode: "connection_disconnected",
      attentionAt: now,
      settingsVersion: { increment: 1 },
    },
  });
  return changed.count;
}

/** The settings-screen projection. Never exposes anything credential-shaped. */
export interface ArSendAuthorizationView {
  enabled: boolean;
  connectionId: string;
  /** The C-18 deciding fact — always rendered, never silently omitted. */
  mailbox: string;
  connectionStatus: string;
  authorizedByUserId: string;
  authorizedByEmail: string;
  authorizedByRole: string;
  authorizedAt: string;
  settingsVersion: number;
  consecutiveUnknownSends: number;
  attentionCode: string | null;
  attentionAt: string | null;
  revokedAt: string | null;
}

/** Read the org's authorization for display. Null when never granted. */
export async function readArSendAuthorizationTx(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<ArSendAuthorizationView | null> {
  const row = await tx.arSendAuthorization.findFirst({
    where: { orgId },
    include: { connection: { select: { emailAddress: true, status: true } } },
  });
  if (!row) return null;
  return {
    enabled: row.enabled,
    connectionId: row.gmailConnectionId,
    mailbox: row.connection.emailAddress,
    connectionStatus: row.connection.status,
    authorizedByUserId: row.authorizedByUserId,
    authorizedByEmail: row.authorizedByEmail,
    authorizedByRole: row.authorizedByRole,
    authorizedAt: row.authorizedAt.toISOString(),
    settingsVersion: row.settingsVersion,
    consecutiveUnknownSends: row.consecutiveUnknownSends,
    attentionCode: row.attentionCode,
    attentionAt: row.attentionAt ? row.attentionAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
  };
}
