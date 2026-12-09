import "server-only";

import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import type { FactorAuditContext } from "@/lib/factoring/factors";
import { FactorError } from "@/lib/factoring/factors";
import { factorWire, type FactorWire } from "@/lib/factoring/factor-vocabulary";

export async function setFactorStamp(
  tx: Prisma.TransactionClient,
  orgId: string,
  factorId: string,
  mintedKey: string,
  audit: FactorAuditContext,
): Promise<{ factor: FactorWire; previousKey: string | null }> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Factor"
    WHERE id = ${factorId} AND "orgId" = ${orgId}
    FOR UPDATE
  `;
  if (locked.length !== 1) throw new FactorError("not_found", "Factor not found");
  const before = await tx.factor.findFirst({ where: { id: factorId, orgId } });
  if (!before) throw new FactorError("not_found", "Factor not found");
  if (before.archivedAt) {
    throw new FactorError("archived", "Restore this factor before changing its NOA stamp");
  }
  const updated = await tx.factor.update({
    where: { id: before.id },
    data: { noaStampFileKey: mintedKey },
    include: { _count: { select: { assigned: true } } },
  });
  await logActionCritical(
    audit.actor,
    {
      action: "factor.noa_stamp.replace",
      entityType: "Factor",
      entityId: factorId,
      changes: {
        before: { hasNoaStamp: Boolean(before.noaStampFileKey) },
        after: { hasNoaStamp: true },
        replaced: Boolean(before.noaStampFileKey),
      },
      route: audit.route,
      ip: audit.ip,
      userAgent: audit.userAgent,
    },
    tx,
  );
  return { factor: factorWire(updated), previousKey: before.noaStampFileKey };
}
