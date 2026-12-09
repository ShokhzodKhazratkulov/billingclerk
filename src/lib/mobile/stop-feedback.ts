import 'server-only';

import type { Prisma } from '@prisma/client';
import { takeAdvisoryXactLock } from '@/lib/advisory-lock';
import { z } from 'zod';
import { logAction } from '@/lib/audit';
import type { MobileContext } from '@/lib/mobile/context';
import {
  STOP_FEEDBACK_ANSWERS,
  STOP_FEEDBACK_NOTES_MAX_LENGTH,
  normalizeStopFeedbackNotes,
} from '@/lib/mobile/stop-feedback-contract';

export const stopFeedbackSchema = z
  .object({
    inspectionId: z.string().trim().min(1).max(100),
    phase: z.enum(['Pickup', 'Delivery']),
    answer: z.enum(STOP_FEEDBACK_ANSWERS),
    notes: z
      .string()
      .trim()
      .max(STOP_FEEDBACK_NOTES_MAX_LENGTH)
      .optional(),
    clientMutationId: z
      .string()
      .min(8)
      .max(120)
      .regex(
        /^[A-Za-z0-9._:-]+$/,
        'clientMutationId contains unsupported characters'
      ),
  })
  .strict();

export type StopFeedbackInput = z.infer<typeof stopFeedbackSchema>;

type FeedbackFailure =
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'inspection_missing' }
  | { ok: false; reason: 'inspection_unsigned' }
  | { ok: false; reason: 'idempotency_collision' }
  | { ok: false; reason: 'already_submitted' };

export type StopFeedbackResult =
  | {
      ok: true;
      feedbackId: string;
      replayed: boolean;
    }
  | FeedbackFailure;

type Db = Prisma.TransactionClient;

export async function submitStopExperienceFeedback(
  actor: MobileContext,
  loadId: string,
  input: StopFeedbackInput,
  metadata: { ip?: string; userAgent?: string },
  tx: Db,
  now: Date = new Date()
): Promise<StopFeedbackResult> {
  if (!actor.driverId) return { ok: false, reason: 'not_found' };

  const mutationLock = `${actor.orgId}:stop-feedback:${input.clientMutationId}`;
  await takeAdvisoryXactLock(tx, mutationLock);
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Load"
    WHERE id = ${loadId}
      AND "orgId" = ${actor.orgId}
      AND "driverId" = ${actor.driverId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { ok: false, reason: 'not_found' };

  const notes = normalizeStopFeedbackNotes(input.notes);
  const replay = await tx.stopExperienceFeedback.findFirst({
    where: {
      orgId: actor.orgId,
      clientMutationId: input.clientMutationId,
    },
    select: {
      id: true,
      loadId: true,
      inspectionId: true,
      driverId: true,
      phase: true,
      answer: true,
      notes: true,
    },
  });
  if (replay) {
    if (
      replay.loadId !== loadId ||
      replay.inspectionId !== input.inspectionId ||
      replay.driverId !== actor.driverId ||
      replay.phase !== input.phase ||
      replay.answer !== input.answer ||
      replay.notes !== notes
    ) {
      return { ok: false, reason: 'idempotency_collision' };
    }
    return { ok: true, feedbackId: replay.id, replayed: true };
  }

  const load = await tx.load.findFirst({
    where: {
      id: loadId,
      orgId: actor.orgId,
      driverId: actor.driverId,
    },
    select: {
      origin: true,
      destination: true,
      originAddress: true,
      destinationAddress: true,
      originContact: true,
      destinationContact: true,
    },
  });
  if (!load) return { ok: false, reason: 'not_found' };

  const inspection = await tx.loadInspection.findFirst({
    where: {
      id: input.inspectionId,
      orgId: actor.orgId,
      loadId,
      // prisma-not-ok: status is NOT NULL; the filter drops no NULLs.
      status: { not: 'Voided' },
    },
    select: {
      id: true,
      consignorName: true,
      consigneeName: true,
      pickupLat: true,
      pickupLng: true,
      pickupSignedAt: true,
      deliveryLat: true,
      deliveryLng: true,
      deliverySignedAt: true,
    },
  });
  if (!inspection) return { ok: false, reason: 'inspection_missing' };

  const signedAt =
    input.phase === 'Pickup'
      ? inspection.pickupSignedAt
      : inspection.deliverySignedAt;
  if (!signedAt) return { ok: false, reason: 'inspection_unsigned' };

  const existing = await tx.stopExperienceFeedback.findFirst({
    where: {
      orgId: actor.orgId,
      inspectionId: inspection.id,
      driverId: actor.driverId,
      phase: input.phase,
    },
    select: { id: true },
  });
  if (existing) return { ok: false, reason: 'already_submitted' };

  const pickup = input.phase === 'Pickup';
  const feedback = await tx.stopExperienceFeedback.create({
    data: {
      orgId: actor.orgId,
      loadId,
      inspectionId: inspection.id,
      driverId: actor.driverId,
      phase: input.phase,
      answer: input.answer,
      notes,
      clientMutationId: input.clientMutationId,
      locationLabel: pickup
        ? load.originAddress?.trim() || load.origin
        : load.destinationAddress?.trim() || load.destination,
      counterpartyName: pickup
        ? inspection.consignorName?.trim() || load.originContact?.trim() || null
        : inspection.consigneeName?.trim() ||
          load.destinationContact?.trim() ||
          null,
      counterpartyRole: pickup ? 'Consignor' : 'Consignee',
      signatureLat: pickup ? inspection.pickupLat : inspection.deliveryLat,
      signatureLng: pickup ? inspection.pickupLng : inspection.deliveryLng,
      submittedAt: now,
    },
    select: { id: true },
  });

  await logAction(
    actor,
    {
      action: 'load.stop-feedback.submit',
      entityType: 'StopExperienceFeedback',
      entityId: feedback.id,
      changes: {
        after: {
          loadId,
          inspectionId: inspection.id,
          phase: input.phase,
          answer: input.answer,
          notesProvided: notes !== null,
        },
      },
      route: 'POST /api/mobile/v1/loads/[id]/feedback',
      ip: metadata.ip,
      userAgent: metadata.userAgent,
    },
    tx
  );

  return { ok: true, feedbackId: feedback.id, replayed: false };
}
