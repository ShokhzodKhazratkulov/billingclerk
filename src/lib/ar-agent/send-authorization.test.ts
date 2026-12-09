import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * send-authorization.ts — the unattended-send grant, re-checked against LIVE
 * state before every send.
 *
 * The eligibility matrix is a pure state machine over a query seam, so a fake tx
 * is honest here: nothing below asserts a transaction property. The RLS wall and
 * the `ON DELETE NO ACTION` foreign key are proved in send-authorization.db.test.ts
 * against the real Postgres, because neither is expressible in a mock.
 */
const canUseGmailConnection = vi.fn(() => true);
vi.mock("@/lib/gmail/access", () => ({
  canUseGmailConnection: () => canUseGmailConnection(),
}));

import {
  AR_AUTOMATION_ROLES,
  evaluateArSendEligibility,
  flagArSendAuthorizationTx,
  recordArSendAmbiguityTx,
  pauseArSendAuthorizationForConnectionTx,
} from "./send-authorization";
import { AR_UNKNOWN_STREAK_LIMIT } from "./config";

const ORG = "org_auth";
const NOW = new Date("2026-08-04T12:00:00Z");

interface AuthRow {
  orgId: string;
  gmailConnectionId: string;
  enabled: boolean;
  revokedAt: Date | null;
  authorizedByUserId: string;
  authorizedByEmail: string;
  settingsVersion: number;
  consecutiveUnknownSends: number;
  attentionCode: string | null;
  attentionAt: Date | null;
  connection: {
    status: string;
    accessMode: string;
    emailAddress: string;
    inboxGrants: { role: string; userId: string }[];
  };
}

let auth: AuthRow | null;
let membership: { role: string } | null;

function baseAuth(over: Partial<AuthRow> = {}): AuthRow {
  return {
    orgId: ORG,
    gmailConnectionId: "conn_1",
    enabled: true,
    revokedAt: null,
    authorizedByUserId: "u_auth",
    authorizedByEmail: "owner@jkx.test",
    settingsVersion: 3,
    consecutiveUnknownSends: 0,
    attentionCode: null,
    attentionAt: null,
    connection: {
      status: "Active",
      accessMode: "Private",
      emailAddress: "ar@jkx.test",
      inboxGrants: [],
    },
    ...over,
  };
}

/** Applies a Prisma-shaped `data` patch, honouring `{ increment: n }`. */
function applyData(row: AuthRow, data: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === "object" && "increment" in (v as Record<string, unknown>)) {
      (row as unknown as Record<string, number>)[k] +=
        (v as { increment: number }).increment;
    } else {
      (row as unknown as Record<string, unknown>)[k] = v;
    }
  }
}

const tx = {
  arSendAuthorization: {
    findFirst: async ({ where }: { where: { orgId: string } }) =>
      auth && auth.orgId === where.orgId ? auth : null,
    updateMany: async ({
      where,
      data,
    }: {
      where: { orgId: string; gmailConnectionId?: string; enabled?: boolean };
      data: Record<string, unknown>;
    }) => {
      if (!auth || auth.orgId !== where.orgId) return { count: 0 };
      if (where.gmailConnectionId && auth.gmailConnectionId !== where.gmailConnectionId) {
        return { count: 0 };
      }
      if (where.enabled !== undefined && auth.enabled !== where.enabled) return { count: 0 };
      applyData(auth, data);
      return { count: 1 };
    },
  },
  userOrganization: {
    findFirst: async () => membership,
  },
} as never;

beforeEach(() => {
  auth = baseAuth();
  membership = { role: "owner" };
  canUseGmailConnection.mockReset().mockReturnValue(true);
});

describe("evaluateArSendEligibility — the six refusal codes", () => {
  it("a complete, live grant returns ok with the connection, the actor, the version AND the mailbox", async () => {
    const res = await evaluateArSendEligibility(tx, ORG);
    expect(res).toEqual({
      ok: true,
      connectionId: "conn_1",
      authorizedByUserId: "u_auth",
      settingsVersion: 3,
      // C-18: the address that appears in the From line of every collections
      // email. Without it the approve toast and the 409 fall back to "Sent."
      mailbox: "ar@jkx.test",
    });
  });

  it("no row → no_authorization", async () => {
    auth = null;
    expect(await evaluateArSendEligibility(tx, ORG)).toEqual({
      ok: false,
      code: "no_authorization",
    });
  });

  it("disabled, or revoked while still flagged enabled → authorization_disabled", async () => {
    auth = baseAuth({ enabled: false });
    expect((await evaluateArSendEligibility(tx, ORG)) as { code: string }).toMatchObject({
      code: "authorization_disabled",
    });
    // POSITIVE predicate on a nullable column (C-1): revokedAt IS NULL, never {not:}.
    auth = baseAuth({ enabled: true, revokedAt: NOW });
    expect((await evaluateArSendEligibility(tx, ORG)) as { code: string }).toMatchObject({
      code: "authorization_disabled",
    });
  });

  it("the AUTHORIZING human is no longer an active member → membership_revoked", async () => {
    // The immutable actor snapshot is the AUDIT TRAIL; it is never the live
    // permission. Removing the grantor kills unattended sending on the next try.
    membership = null;
    expect((await evaluateArSendEligibility(tx, ORG)) as { code: string }).toMatchObject({
      code: "membership_revoked",
    });
  });

  it("a DEMOTION below owner/admin → role_insufficient", async () => {
    // Deliberately narrower than customer-update's {owner, admin, dispatcher}:
    // dunning is money-facing and speaks for the company to a payer.
    expect(AR_AUTOMATION_ROLES.has("dispatcher")).toBe(false);
    expect(AR_AUTOMATION_ROLES.has("accountant")).toBe(false);
    for (const role of ["dispatcher", "accountant", "viewer", "driver"]) {
      membership = { role };
      expect((await evaluateArSendEligibility(tx, ORG)) as { code: string }).toMatchObject({
        code: "role_insufficient",
      });
    }
    for (const role of ["owner", "admin"]) {
      membership = { role };
      expect((await evaluateArSendEligibility(tx, ORG)).ok).toBe(true);
    }
  });

  it("a non-Active connection (or an unknown accessMode) → connection_inactive", async () => {
    auth = baseAuth({ connection: { ...baseAuth().connection, status: "ReauthRequired" } });
    expect((await evaluateArSendEligibility(tx, ORG)) as { code: string }).toMatchObject({
      code: "connection_inactive",
    });
    auth = baseAuth({ connection: { ...baseAuth().connection, accessMode: "Nonsense" } });
    expect((await evaluateArSendEligibility(tx, ORG)) as { code: string }).toMatchObject({
      code: "connection_inactive",
    });
  });

  it("the per-inbox grant being withdrawn → mailbox_grant_revoked", async () => {
    canUseGmailConnection.mockReturnValue(false);
    expect((await evaluateArSendEligibility(tx, ORG)) as { code: string }).toMatchObject({
      code: "mailbox_grant_revoked",
    });
  });
});

describe("flagArSendAuthorizationTx — disable only when the grant is GENUINELY gone", () => {
  it("membership_revoked / role_insufficient / mailbox_grant_revoked disable AND bump the version", async () => {
    for (const code of ["membership_revoked", "role_insufficient", "mailbox_grant_revoked"] as const) {
      auth = baseAuth();
      await flagArSendAuthorizationTx(tx, ORG, code, NOW);
      expect(auth.enabled).toBe(false);
      expect(auth.attentionCode).toBe(code);
      expect(auth.attentionAt).toEqual(NOW);
      // The version bump breaks the PIN of any in-flight send, so a claim made
      // under the old grant fails its pre-send re-check instead of proceeding.
      expect(auth.settingsVersion).toBe(4);
    }
  });

  it("connection_inactive FLAGS but does NOT disable — a ReauthRequired mailbox heals itself", async () => {
    // Disabling here would force the owner to re-GRANT a capability they never
    // revoked, just because Google expired a token.
    auth = baseAuth();
    await flagArSendAuthorizationTx(tx, ORG, "connection_inactive", NOW);
    expect(auth.enabled).toBe(true);
    expect(auth.attentionCode).toBe("connection_inactive");
    expect(auth.settingsVersion).toBe(3);
  });
});

describe("T31 — the AMBIGUITY CIRCUIT BREAKER", () => {
  /**
   * Each `unknown` already costs a cap slot and puts its broker under a four-day
   * cooldown, so a flaky provider can quietly eat a whole day's budget while
   * proving nothing. Three CONSECUTIVE is a broken transport, not noise.
   *
   * Deliberately NOT the customer-update rule, which disables on the FIRST
   * unknown: one flaky Gmail response must not stop the whole collections
   * program.
   *
   * NEGATIVE CONTROL: delete the `accepted` reset arm — the third test fails.
   */
  it("three consecutive unknowns disable the authorization; the third one trips it", async () => {
    auth = baseAuth();
    expect(await recordArSendAmbiguityTx(tx, ORG, "unknown", NOW)).toBe(false);
    expect(auth.consecutiveUnknownSends).toBe(1);
    expect(auth.enabled).toBe(true);

    expect(await recordArSendAmbiguityTx(tx, ORG, "unknown", NOW)).toBe(false);
    expect(auth.consecutiveUnknownSends).toBe(2);
    expect(auth.enabled).toBe(true);

    expect(await recordArSendAmbiguityTx(tx, ORG, "unknown", NOW)).toBe(true);
    expect(auth.consecutiveUnknownSends).toBe(AR_UNKNOWN_STREAK_LIMIT);
    expect(auth.enabled).toBe(false);
    expect(auth.attentionCode).toBe("send_unknown_streak");
    expect(auth.settingsVersion).toBe(4);
  });

  it("an `accepted` RESETS the counter — the streak must be CONSECUTIVE", async () => {
    auth = baseAuth();
    await recordArSendAmbiguityTx(tx, ORG, "unknown", NOW);
    await recordArSendAmbiguityTx(tx, ORG, "unknown", NOW);
    expect(auth.consecutiveUnknownSends).toBe(2);

    expect(await recordArSendAmbiguityTx(tx, ORG, "accepted", NOW)).toBe(false);
    expect(auth.consecutiveUnknownSends).toBe(0);

    // …so the NEXT unknown starts from 1 and does not trip the breaker.
    expect(await recordArSendAmbiguityTx(tx, ORG, "unknown", NOW)).toBe(false);
    expect(auth.consecutiveUnknownSends).toBe(1);
    expect(auth.enabled).toBe(true);
  });

  it("two unknowns separated by an accepted NEVER disable — the discriminating case", async () => {
    auth = baseAuth();
    for (const outcome of ["unknown", "unknown", "accepted", "unknown", "unknown"]) {
      await recordArSendAmbiguityTx(tx, ORG, outcome, NOW);
    }
    expect(auth.enabled).toBe(true);
    expect(auth.consecutiveUnknownSends).toBe(2);
  });

  it("a provable non-send leaves the counter ALONE — it says nothing about the transport", async () => {
    auth = baseAuth({ consecutiveUnknownSends: 2 });
    for (const outcome of ["failed", "not-sent", "skipped-no-email", "skipped-untrusted-email", "recorded"]) {
      await recordArSendAmbiguityTx(tx, ORG, outcome, NOW);
    }
    // Neither incremented (a failure is not ambiguity) nor reset (a failure is
    // not evidence the transport recovered).
    expect(auth.consecutiveUnknownSends).toBe(2);
    expect(auth.enabled).toBe(true);
  });
});

describe("pauseArSendAuthorizationForConnectionTx", () => {
  it("disables the grant for THAT connection and NEVER deletes the row", async () => {
    auth = baseAuth();
    const count = await pauseArSendAuthorizationForConnectionTx(tx, ORG, "conn_1", NOW);
    expect(count).toBe(1);
    expect(auth.enabled).toBe(false);
    expect(auth.attentionCode).toBe("connection_disconnected");
    expect(auth.settingsVersion).toBe(4);
    // The authorizedBy* snapshot is the audit trail of who granted an unattended
    // external capability. It must survive the mailbox.
    expect(auth.authorizedByUserId).toBe("u_auth");
    expect(auth.authorizedByEmail).toBe("owner@jkx.test");
  });

  it("does NOT touch a grant pointed at a DIFFERENT connection", async () => {
    auth = baseAuth({ gmailConnectionId: "conn_other" });
    expect(await pauseArSendAuthorizationForConnectionTx(tx, ORG, "conn_1", NOW)).toBe(0);
    expect(auth.enabled).toBe(true);
  });
});
