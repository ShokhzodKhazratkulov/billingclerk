/**
 * Driver TMA (S1) — /start payload onboarding.
 *
 * A driver taps a deep link `t.me/<bot>?start=drv_<token>` minted from the org's
 * Drivers page (POST /api/drivers/invite). grammY delivers the payload as
 * ctx.match; bot.ts routes a `drv_<token>` match here.
 *
 * Flow (single-use, race-safe — the Invitation/InspectionToken precedent):
 *   1. findUnique on the token (bare prisma — DriverInviteToken is RLS-EXEMPT,
 *      resolved BEFORE the sender's org is known; see the migration rationale).
 *   2. Reject invalid / expired / already-accepted with a specific, polite reply.
 *   3. CLAIM the token single-use: updateMany {id, acceptedAt:null} → count 0 means
 *      a concurrent tap already claimed it ("already used"); count 1 = we own it.
 *   4. Upsert the driver's TelegramUser row {orgId, role:"driver", driverId, label}.
 *      GUARD: an existing row already mapped role="owner" must NOT be downgraded —
 *      that Telegram account is the org owner self-testing; reply and ABORT.
 *   5. Best-effort set this chat's menu button to a Web App launcher (version-
 *      tolerant try/catch — an old client that rejects the method must not break
 *      onboarding).
 *
 * SECURITY: the token is never logged. Org resolution comes ONLY from the token's
 * row (the invite establishes which tenant the driver belongs to) — there is no
 * LEGACY_ORG_ID fallback here, unlike owner resolution.
 */
import type { Context } from "grammy";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { appUrl, HTML, esc } from "@/lib/telegram/format";
import { logAction, systemActor } from "@/lib/audit";
import { captureError } from "@/lib/observe";

/** Web-App launcher URL for the driver's menu button (the TMA surface, S3). */
function tmaUrl(): string {
  return appUrl("/tma");
}

/**
 * Handle a `/start drv_<token>` payload. `token` is the raw base64url token
 * (without the `drv_` prefix). Sends all user-facing replies itself; returns
 * nothing (the webhook route owns the HTTP 200).
 */
export async function onboardDriver(ctx: Context, token: string): Promise<void> {
  const telegramId = ctx.from?.id;
  if (telegramId === undefined) return; // no sender → nothing to bind (defensive)

  // 1. Resolve the invite by token (bare prisma — exempt table, pre-org lookup).
  const invite = await prisma.driverInviteToken.findUnique({
    where: { token },
    select: { id: true, orgId: true, driverId: true, expiresAt: true, acceptedAt: true },
  });
  if (!invite) {
    await ctx.reply("⚠️ This invite link isn't valid. Ask your dispatcher to send you a fresh one.");
    return;
  }
  if (invite.acceptedAt) {
    await ctx.reply("✅ This invite has already been used. If you can't open the app, ask your dispatcher to re-invite you.");
    return;
  }
  if (invite.expiresAt.getTime() <= Date.now()) {
    await ctx.reply("⌛ This invite link has expired. Ask your dispatcher to send you a new one.");
    return;
  }

  // 2. Collision guard (C-2, server-side), checked BEFORE claiming the token so a
  //    mis-sent invite never burns it (the owner can be re-invited / the driver's
  //    real device can still claim it). Two distinct collisions:
  //
  //    (a) OWNER account — never silently downgraded to a driver.
  //    (b) CROSS-TENANT / CROSS-DRIVER takeover — an existing driver row bound to a
  //        DIFFERENT org or a DIFFERENT driverId must NOT be silently rebound by the
  //        upsert below. Rebinding would migrate the Telegram account to another
  //        tenant, silently orphan Org A's linkage, and erase the audit trail. The
  //        account must be explicitly disconnected first (DELETE /api/drivers/invite).
  //        Same-org + same-driver re-claim (a fresh invite to the same person) stays
  //        allowed — it only refreshes the label.
  const existing = await prisma.telegramUser.findUnique({
    where: { telegramId: String(telegramId) },
    select: { role: true, orgId: true, driverId: true },
  });
  if (existing?.role === "owner") {
    await ctx.reply(
      "⛔ This Telegram account is an owner account for your organization, so it can't also be linked as a driver. Have the driver open this link on THEIR phone."
    );
    return;
  }
  if (existing && (existing.orgId !== invite.orgId || existing.driverId !== invite.driverId)) {
    await ctx.reply(
      "⛔ This Telegram account is already linked to a driver profile. Ask your dispatcher to disconnect it first."
    );
    return;
  }

  // 3. Single-use claim: only ONE tap wins the acceptedAt:null → now() flip.
  //    A double-tap or link re-share loses the race (count 0) and is told so.
  const claim = await prisma.driverInviteToken.updateMany({
    where: { id: invite.id, acceptedAt: null },
    data: { acceptedAt: new Date() },
  });
  if (claim.count === 0) {
    await ctx.reply("✅ This invite has already been used. Ask your dispatcher to re-invite you if you can't open the app.");
    return;
  }

  // 4. Read the driver's name for the label/welcome (RLS-governed → withOrg).
  //    The invite's orgId is the trusted tenant scope for this read.
  const driver = await withOrg(invite.orgId, (tx) =>
    tx.driver.findFirst({ where: { id: invite.driverId, orgId: invite.orgId }, select: { name: true } })
  );
  const org = await prisma.organization.findUnique({
    where: { id: invite.orgId },
    select: { name: true },
  });
  const driverName = driver?.name ?? "Driver";
  const orgName = org?.name ?? "your carrier";

  // 5. Bind the Telegram account to the driver. Upsert by telegramId so a driver
  //    who re-onboards (new invite for the SAME org+driver) updates their existing
  //    row rather than colliding on the @unique. role is pinned "driver"; the owner
  //    and cross-tenant/cross-driver cases were already excluded above, so this only
  //    ever creates a fresh row or refreshes the same driver's own label.
  await prisma.telegramUser.upsert({
    where: { telegramId: String(telegramId) },
    create: {
      telegramId: String(telegramId),
      orgId: invite.orgId,
      role: "driver",
      driverId: invite.driverId,
      label: driverName,
    },
    update: {
      orgId: invite.orgId,
      role: "driver",
      driverId: invite.driverId,
      label: driverName,
    },
  });

  // The token claim and TelegramUser binding live on RLS-exempt tables and
  // cannot share withOrg's transaction. Record one bounded post-commit receipt
  // without ever storing the raw invite token. A telemetry outage must not
  // strand a successfully linked driver in an error/retry loop.
  try {
    await withOrg(invite.orgId, (tx) =>
      logAction(
        systemActor(invite.orgId, "telegram-driver", telegramId),
        {
          action: "telegram.driver.onboard",
          entityType: "Driver",
          entityId: invite.driverId,
          changes: {
            after: {
              linked: true,
              role: "driver",
              refreshedExistingLink: existing !== null,
            },
          },
          route: "telegram driver /start",
        },
        tx
      )
    );
  } catch (error) {
    captureError(error, {
      scope: "telegram.driver-onboarding.audit",
      extra: { orgId: invite.orgId, driverId: invite.driverId },
    });
  }

  // 6. Best-effort: give this chat a Web App menu button that opens the TMA.
  //    Version-tolerant — an old Telegram client (or transient API error) that
  //    rejects setChatMenuButton must not fail the whole onboarding.
  try {
    await ctx.api.setChatMenuButton({
      chat_id: telegramId,
      menu_button: { type: "web_app", text: "Open TMS", web_app: { url: tmaUrl() } },
    });
  } catch {
    // ignore — the welcome message still lands; the button is a nicety
  }

  await ctx.reply(
    `👋 Welcome, <b>${esc(driverName)}</b>! You're now connected to <b>${esc(orgName)}</b>.\n\n` +
      `Tap the menu button (☰ next to the message box) or /help to open your loads, run inspections, and check in.`,
    HTML
  );
}
