import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';

const logAction = vi.fn();
vi.mock('@/lib/audit', () => ({
  logAction: (...args: unknown[]) => logAction(...args),
}));

import {
  submitStopExperienceFeedback,
  type StopFeedbackInput,
} from './stop-feedback';

const actor = {
  userId: 'user-1',
  email: 'driver@example.com',
  orgId: 'org-1',
  role: 'driver' as const,
  driverId: 'driver-1',
};

const input: StopFeedbackInput = {
  inspectionId: 'inspection-1',
  phase: 'Pickup',
  answer: 'Yes',
  notes: ' Easy gate access. ',
  clientMutationId: 'ios-feedback-1',
};

function transaction(options: {
  assigned?: boolean;
  signed?: boolean;
  replay?: {
    id: string;
    loadId: string;
    inspectionId: string;
    driverId: string;
    phase: string;
    answer: string;
    notes: string | null;
  } | null;
}) {
  const queryRaw = vi
    .fn()
    .mockResolvedValueOnce(options.assigned === false ? [] : [{ id: 'load-1' }]);
  const findFeedback = vi
    .fn()
    .mockResolvedValueOnce(options.replay ?? null)
    .mockResolvedValueOnce(null);
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'feedback-1',
    data,
  }));
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: queryRaw,
    load: {
      findFirst: vi.fn(async () => ({
        origin: 'Baltimore, MD',
        destination: 'Richmond, VA',
        originAddress: ' 100 Harbor Way ',
        destinationAddress: null,
        originContact: 'Origin desk',
        destinationContact: 'Destination desk',
      })),
    },
    loadInspection: {
      findFirst: vi.fn(async () => ({
        id: 'inspection-1',
        consignorName: ' Gate attendant ',
        consigneeName: null,
        pickupLat: 39.2,
        pickupLng: -76.6,
        pickupSignedAt:
          options.signed === false ? null : new Date('2026-07-27T12:00:00Z'),
        deliveryLat: null,
        deliveryLng: null,
        deliverySignedAt: null,
      })),
    },
    stopExperienceFeedback: {
      findFirst: findFeedback,
      create,
    },
  };
  return {
    create,
    tx: tx as unknown as Prisma.TransactionClient,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('submitStopExperienceFeedback', () => {
  it('fails closed when the load is no longer assigned to the driver', async () => {
    const { create, tx } = transaction({ assigned: false });
    await expect(
      submitStopExperienceFeedback(actor, 'load-1', input, {}, tx)
    ).resolves.toEqual({ ok: false, reason: 'not_found' });
    expect(create).not.toHaveBeenCalled();
  });

  it('requires the matching phase signature before accepting feedback', async () => {
    const { create, tx } = transaction({ signed: false });
    await expect(
      submitStopExperienceFeedback(actor, 'load-1', input, {}, tx)
    ).resolves.toEqual({ ok: false, reason: 'inspection_unsigned' });
    expect(create).not.toHaveBeenCalled();
  });

  it('derives location and counterparty snapshots on the server', async () => {
    const { create, tx } = transaction({});
    await expect(
      submitStopExperienceFeedback(
        actor,
        'load-1',
        input,
        { ip: '127.0.0.1' },
        tx,
        new Date('2026-07-27T12:05:00Z')
      )
    ).resolves.toEqual({
      ok: true,
      feedbackId: 'feedback-1',
      replayed: false,
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        notes: 'Easy gate access.',
        locationLabel: '100 Harbor Way',
        counterpartyName: 'Gate attendant',
        counterpartyRole: 'Consignor',
        signatureLat: 39.2,
        signatureLng: -76.6,
      }),
      select: { id: true },
    });
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it('returns a matching idempotent replay and rejects payload reuse', async () => {
    const replay = {
      id: 'feedback-existing',
      loadId: 'load-1',
      inspectionId: 'inspection-1',
      driverId: 'driver-1',
      phase: 'Pickup',
      answer: 'Yes',
      notes: 'Easy gate access.',
    };
    const matching = transaction({ replay });
    await expect(
      submitStopExperienceFeedback(actor, 'load-1', input, {}, matching.tx)
    ).resolves.toEqual({
      ok: true,
      feedbackId: 'feedback-existing',
      replayed: true,
    });

    const collision = transaction({
      replay: { ...replay, answer: 'No' },
    });
    await expect(
      submitStopExperienceFeedback(actor, 'load-1', input, {}, collision.tx)
    ).resolves.toEqual({ ok: false, reason: 'idempotency_collision' });
  });
});
