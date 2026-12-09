import "server-only";
/**
 * THE single writer for NotificationRule / NotificationDelivery (FND-2;
 * enforced by NO_DIRECT_NOTIFICATION_WRITE in eslint.config.mjs and
 * notifications-single-writer.test.ts). Takes the caller's tx + orgId.
 *
 * claimDelivery is the C-7 arbiter: `createMany({ skipDuplicates: true })`
 * compiles to INSERT ... ON CONFLICT DO NOTHING, so a lost race is a plain
 * `false` and never an aborted transaction (the exact shape of
 * compliance/alert-marker.ts, whose doc comment carries the argument). The
 * marker is written BEFORE the email: for an alert a duplicate is worse
 * than a miss.
 */
import type { Prisma } from "@prisma/client";
import type { NotificationEvent } from "./events";
import type { RuleInput } from "./validation";
import type { EmailStatus } from "./vocabulary";

export async function upsertRules(tx: Prisma.TransactionClient, orgId: string, rules: readonly RuleInput[]): Promise<void> {
  for (const r of rules) {
    await tx.notificationRule.upsert({
      where: { orgId_kind_channel_leadDays: { orgId, kind: r.kind, channel: r.channel, leadDays: r.leadDays } },
      create: { orgId, kind: r.kind, channel: r.channel, leadDays: r.leadDays, enabled: r.enabled },
      update: { enabled: r.enabled },
    });
  }
}

/** true when THIS call claimed (kind, subject, leadDays); false when it had already fired. */
export async function claimDelivery(tx: Prisma.TransactionClient, orgId: string, event: NotificationEvent, emailStatus: EmailStatus): Promise<{ claimed: boolean; id: string | null }> {
  const id = `nd_${orgId}_${event.kind}_${event.subjectKey}_${event.leadDays}`.slice(0, 190);
  const result = await tx.notificationDelivery.createMany({
    data: [{ id, orgId, kind: event.kind, subjectKey: event.subjectKey, leadDays: event.leadDays, title: event.title, body: event.body, href: event.href, inApp: event.channels.includes("in-app"), emailStatus }],
    skipDuplicates: true,
  });
  return { claimed: result.count === 1, id: result.count === 1 ? id : null };
}

export async function recordEmailOutcome(tx: Prisma.TransactionClient, orgId: string, ids: readonly string[], emailStatus: EmailStatus, recipients: number): Promise<void> {
  if (ids.length === 0) return;
  await tx.notificationDelivery.updateMany({ where: { orgId, id: { in: [...ids] } }, data: { emailStatus, recipients } });
}
