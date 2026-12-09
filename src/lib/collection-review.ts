import 'server-only';
import type { Prisma } from '@prisma/client';
import type { OrgSession } from '@/lib/require-auth';
import { logActionCritical } from '@/lib/audit-critical';
import { canManagePaymentState } from '@/lib/payments/payment-permissions';
import { COLLECTION_SELECT, project } from '@/lib/mobile/cod-read';
import { collectionDueCents } from '@/lib/collection-amount';
import { collectionStageForMethod } from '@/lib/collection-method';

export async function readCollectionReviewTx(tx: Prisma.TransactionClient, orgId: string, loadId?: string) {
  const rows = await tx.load.findMany({
    where: { orgId, paymentMethod: { in: ['COP', 'COD'] }, ...(loadId ? { id: loadId } : { codCollection: { is: { acknowledgedAt: null } } }) },
    select: { id: true, loadNumber: true, paymentMethod: true, collectionAmountCents: true, collectionPayer: true, collectionInstrument: true,
      financials: { select: { grossRate: true, driverPay: true, netProfit: true } },
      compensation: { select: { allocatedGrossCents: true, driverPayCents: true, netProfitCents: true, allocationStatus: true } },
      codCollection: { select: COLLECTION_SELECT } },
    orderBy: { updatedAt: 'desc' }, take: 100,
  });
  return rows.map((row) => ({ loadId: row.id, loadNumber: row.loadNumber, paymentMethod: row.paymentMethod,
    stage: collectionStageForMethod(row.paymentMethod), dueCents: collectionDueCents(row), payer: row.collectionPayer,
    instrument: row.collectionInstrument, report: row.codCollection ? project(row.codCollection) : null }));
}

/** Review attestation only. It cannot create a Payment or settle driver pay. */
export async function reviewCollectionTx(tx: Prisma.TransactionClient, actor: OrgSession, input: {
  loadId: string; requestId: string; action: 'reviewed' | 'follow_up'; note?: string;
}, now = new Date()) {
  if (!canManagePaymentState(actor.role)) return { ok: false, reason: 'forbidden' } as const;
  await tx.$queryRaw`SELECT id FROM "Load" WHERE id = ${input.loadId} AND "orgId" = ${actor.orgId} FOR UPDATE`;
  const report = await tx.codCollection.findFirst({ where: { orgId: actor.orgId, loadId: input.loadId }, select: COLLECTION_SELECT });
  if (!report) return { ok: false, reason: 'not_found' } as const;
  if (report.requestId !== input.requestId) return { ok: false, reason: 'stale' } as const;
  if (input.action === 'follow_up' && (input.note?.trim().length ?? 0) < 3) return { ok: false, reason: 'note_required' } as const;
  const data = { acknowledgedAt: input.action === 'reviewed' ? now : null, reviewedByUserId: actor.userId, reviewNote: input.note?.trim() || null };
  await tx.codCollection.update({ where: { orgId_loadId: { orgId: actor.orgId, loadId: input.loadId } }, data });
  await logActionCritical(actor, { action: 'collection.review', entityType: 'CodCollection', entityId: input.loadId,
    changes: { before: { requestId: report.requestId, acknowledgedAt: report.acknowledgedAt, reviewNote: report.reviewNote }, after: { ...data, requestId: input.requestId, action: input.action } }, route: 'PATCH /api/collections' }, tx);
  return { ok: true } as const;
}
