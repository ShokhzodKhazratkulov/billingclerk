/**
 * Driver TMA (S1) — org-side Telegram invite management for a driver.
 *
 *   POST   {driverId}     → mint (rotating) a single-use invite link the owner
 *                           texts the driver: t.me/<driverbot>?start=drv_<token>
 *                           (TELEGRAM_DRIVER_BOT_USERNAME = the DRIVER bot
 *                           username, @drivercopilot_bot — the deep link MUST
 *                           open the driver bot, whose /start handles the drv_
 *                           payload; the owner bot no longer knows about
 *                           drivers, S1b)
 *   GET    ?driverId=      → connection status: "connected" | "invited" | "none"
 *   DELETE ?driverId=      → disconnect: unlink the Telegram account + expire
 *                           any open (unaccepted) invites
 *
 * requireRole(admin/dispatcher). Driver (RLS-governed) is verified in-org via
 * withOrg on EVERY handler BEFORE touching the RLS-EXEMPT tables (TelegramUser,
 * DriverInviteToken) — the app-layer orgId filter is what scopes those exempt
 * tables (row-scope, not client-supplied pointer). AuditLog is RLS-governed, so
 * its write shares a withOrg tx (invitations-route precedent).
 *
 * SECURITY: the raw token is returned ONCE, only in the mint URL, to the
 * authorized admin. It is never logged (audit records driverId, not the token).
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { clientIp } from "@/lib/client-ip";
import prisma from "@/lib/db";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Invite window: 14 days (mirrors the web Invitation TTL). */
const INVITE_TTL_MS = 14 * 86_400_000;

/** Verify a driver belongs to the caller's org (RLS-governed read). Returns the
 *  driver's display name, or null when it isn't theirs / doesn't exist. */
async function findOrgDriver(orgId: string, driverId: string): Promise<{ name: string } | null> {
  return withOrg(orgId, (tx) =>
    tx.driver.findFirst({ where: { id: driverId, orgId }, select: { name: true } })
  );
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;

  // The DRIVER bot username (@drivercopilot_bot). The deep link MUST target the
  // driver bot — its /start handles the drv_ onboarding payload (S1b). This is
  // the DRIVER bot's own username, distinct from the owner bot.
  const username = process.env.TELEGRAM_DRIVER_BOT_USERNAME;
  if (!username) {
    // No bot username → we cannot build a working deep link. Fail LOUD with a
    // clear remedy rather than returning a broken t.me/undefined?... link.
    return NextResponse.json(
      { error: "Telegram invites aren't configured (TELEGRAM_DRIVER_BOT_USERNAME is unset). Set it in the environment and redeploy." },
      { status: 503 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const driverId = typeof body?.driverId === "string" ? body.driverId : "";
    if (!driverId) return NextResponse.json({ error: "driverId required" }, { status: 400 });

    const driver = await findOrgDriver(org.orgId, driverId);
    if (!driver) return NextResponse.json({ error: "Driver not found" }, { status: 404 });

    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

    // Rotate: expire every prior UNACCEPTED invite for this driver so only the
    // newest link is live (a leaked older link can't onboard). Accepted invites
    // are historical truth — left untouched. Then mint the fresh token. Both on
    // the RLS-EXEMPT table, scoped by orgId in the app layer.
    await prisma.driverInviteToken.updateMany({
      where: { orgId: org.orgId, driverId, acceptedAt: null, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date() }, // expire-now = revoke without deleting history
    });
    await prisma.driverInviteToken.create({
      data: { orgId: org.orgId, driverId, token, expiresAt },
    });

    // AuditLog is RLS-governed → scope the audit write (token NEVER recorded).
    await withOrg(org.orgId, (tx) =>
      logAction(org, {
        action: "driver.telegramInvite",
        entityType: "Driver",
        entityId: driverId,
        route: "POST /api/drivers/invite",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx)
    );

    const url = `https://t.me/${username}?start=drv_${token}`;
    return NextResponse.json({ url });
  } catch (e) {
    captureError(e, { scope: "api.drivers.invite.POST" });
    return NextResponse.json({ error: "Failed to create invite" }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;

  const driverId = new URL(request.url).searchParams.get("driverId");
  if (!driverId) return NextResponse.json({ error: "driverId required" }, { status: 400 });

  const driver = await findOrgDriver(org.orgId, driverId);
  if (!driver) return NextResponse.json({ error: "Driver not found" }, { status: 404 });

  // Connected = a TelegramUser row links this driver (bare prisma on the exempt
  // table, scoped by orgId in the app layer; the driver was verified in-org above).
  const linked = await prisma.telegramUser.findFirst({
    where: { orgId: org.orgId, driverId, role: "driver" },
    select: { label: true },
  });
  if (linked) {
    return NextResponse.json({ status: "connected", telegramLabel: linked.label ?? driver.name });
  }

  // Otherwise, is there a live (unaccepted, unexpired) invite outstanding?
  const openInvite = await prisma.driverInviteToken.findFirst({
    where: { orgId: org.orgId, driverId, acceptedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  return NextResponse.json({ status: openInvite ? "invited" : "none" });
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;

  const driverId = new URL(request.url).searchParams.get("driverId");
  if (!driverId) return NextResponse.json({ error: "driverId required" }, { status: 400 });

  const driver = await findOrgDriver(org.orgId, driverId);
  if (!driver) return NextResponse.json({ error: "Driver not found" }, { status: 404 });

  try {
    // Unlink the Telegram account(s) mapped to this driver + expire any open
    // invites. deleteMany/updateMany carry orgId (exempt table → app-layer scope).
    const unlinked = await prisma.telegramUser.deleteMany({
      where: { orgId: org.orgId, driverId, role: "driver" },
    });
    await prisma.driverInviteToken.updateMany({
      where: { orgId: org.orgId, driverId, acceptedAt: null, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date() },
    });

    await withOrg(org.orgId, (tx) =>
      logAction(org, {
        action: "driver.telegramDisconnect",
        entityType: "Driver",
        entityId: driverId,
        changes: { unlinked: unlinked.count },
        route: "DELETE /api/drivers/invite",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx)
    );
    return NextResponse.json({ success: true, unlinked: unlinked.count });
  } catch (e) {
    captureError(e, { scope: "api.drivers.invite.DELETE" });
    return NextResponse.json({ error: "Failed to disconnect" }, { status: 500 });
  }
}
