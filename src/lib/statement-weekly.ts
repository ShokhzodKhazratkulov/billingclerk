import "server-only";

import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { parsePeriod } from "@/lib/settlement";
import type { WeeklyStatementDelivery } from "@/lib/statement-delivery";

const DELIVERY_KINDS = ["statement-delivery-sent-email", "statement-delivery-sent-telegram"] as const;

export async function readWeeklyStatementDeliveries(
  orgId: string,
  from: string,
  to: string
): Promise<WeeklyStatementDelivery[] | null> {
  const period = parsePeriod(from, to);
  if (!period) return null;

  const rows = await withOrg(orgId, async (tx) => {
    const statements = await tx.settlement.findMany({
      where: {
        orgId,
        periodStart: period.start,
        periodEnd: period.end,
        // prisma-not-ok: Settlement.status is schema-required; only a live replacement should surface.
        status: { not: "Voided" },
      },
      select: { id: true, driverId: true, status: true },
    });
    const logs = statements.length === 0 ? [] : await tx.notificationLog.findMany({
      where: {
        orgId,
        kind: { in: [...DELIVERY_KINDS] },
        OR: statements.map((statement) => ({ dedupeKey: { startsWith: `${statement.id}:` } })),
      },
      orderBy: { createdAt: "desc" },
      select: { kind: true, dedupeKey: true, createdAt: true },
    });
    return { statements, logs };
  });

  const driverIds = [...new Set(rows.statements.map((statement) => statement.driverId))];
  const links = driverIds.length === 0 ? [] : await prisma.telegramUser.findMany({
    where: { orgId, role: "driver", driverId: { in: driverIds } },
    select: { driverId: true },
  });
  const linked = new Set(links.map((link) => link.driverId).filter((id): id is string => !!id));

  return rows.statements.map((statement) => {
    const log = rows.logs.find((entry) => entry.dedupeKey.startsWith(`${statement.id}:`));
    return {
      ...statement,
      telegramLinked: linked.has(statement.driverId),
      lastSent: log ? {
        channel: log.kind.endsWith("telegram") ? "telegram" : "email",
        sentAt: log.createdAt.toISOString(),
      } : null,
    };
  });
}
