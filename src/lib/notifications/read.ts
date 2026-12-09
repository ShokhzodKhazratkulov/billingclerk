import "server-only";
/**
 * Readers for FND-2: the stored rule rows, the effective grid, recent
 * deliveries for the bell, and the org's owner/admin email recipients.
 */
import type { Prisma } from "@prisma/client";
import { addDaysUTC } from "@/lib/date-utils";
import { effectiveRules, type RuleLike } from "./rules";
import { RECENT_DELIVERY_DAYS, type LeadDays, type NotificationChannel, type NotificationKind } from "./vocabulary";

export async function readRules(tx: Prisma.TransactionClient, orgId: string): Promise<RuleLike[]> {
  const rows = await tx.notificationRule.findMany({ where: { orgId }, select: { kind: true, channel: true, leadDays: true, enabled: true } });
  return effectiveRules(rows.map((r) => ({ kind: r.kind as NotificationKind, channel: r.channel as NotificationChannel, leadDays: r.leadDays as LeadDays, enabled: r.enabled })));
}

export async function recentDeliveries(tx: Prisma.TransactionClient, orgId: string, now: Date = new Date()) {
  return tx.notificationDelivery.findMany({
    where: { orgId, inApp: true, sentAt: { gte: addDaysUTC(now, -RECENT_DELIVERY_DAYS) } },
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    take: 100,
  });
}

/** Owner/admin members with an address — the people who act on an alert. */
export async function alertRecipients(tx: Prisma.TransactionClient, orgId: string): Promise<string[]> {
  const rows = await tx.userOrganization.findMany({ where: { orgId, status: "active", role: { in: ["owner", "admin"] } }, select: { user: { select: { email: true } } } });
  return [...new Set(rows.map((r) => r.user.email.trim()).filter((e) => e.length > 0))];
}
