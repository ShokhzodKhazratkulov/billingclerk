import { describe, expect, it, vi } from 'vitest';
import { tripFixture } from '../../test/trip-work-fixture';
import { tripInspectionSubject } from '@/domain/trip-inspection-subject';
import { contentIntent } from '@/offline/driver-outbox-fixtures';
import { closeOutTripInspection } from './inspection-trip-closeout';

function deliverySubject() {
  const subject = tripInspectionSubject(tripFixture(), {
    loadId: 'load-1',
    phase: 'Delivery',
    vehicleId: 'vehicle-1',
    tripScope: {
      tripId: 'trip-1',
      stopId: 'stop-hub',
      movementId: 'movement-delivery',
    },
  });
  if (!subject) throw new Error('Expected exact fixture delivery subject.');
  return subject;
}

describe('Trip inspection closeout COD identity', () => {
  it("does not let another load's queued COD satisfy this delivery", async () => {
    const queueTripExecution = vi.fn();
    const otherLoadCod = contentIntent('cod-report', {
      loadId: 'load-2',
      dedupeKey: 'load-2:cod-report:load',
    });

    await expect(
      closeOutTripInspection({
        outcomeStatus: 'completed',
        subject: deliverySubject(),
        trip: tripFixture(),
        loadIntents: [otherLoadCod],
        queueTripExecution,
      })
    ).resolves.toMatchObject({ kind: 'cod' });
    expect(queueTripExecution).not.toHaveBeenCalled();
  });

  it("accepts only this load's live queued COD before delivery", async () => {
    const queueTripExecution = vi.fn().mockResolvedValue(undefined);
    const exactLoadCod = contentIntent('cod-report', { loadId: 'load-1' });

    await expect(
      closeOutTripInspection({
        outcomeStatus: 'completed',
        subject: deliverySubject(),
        trip: tripFixture(),
        loadIntents: [exactLoadCod],
        queueTripExecution,
      })
    ).resolves.toMatchObject({ kind: 'queued' });
    expect(queueTripExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        loadId: 'load-1',
        movementId: 'movement-delivery',
        command: 'deliver_movement',
      })
    );
  });
});
