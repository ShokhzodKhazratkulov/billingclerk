import { describe, expect, it } from 'vitest';
import { ptiTodayResponseSchema } from './pti-schemas';

describe('ptiTodayResponseSchema', () => {
  const template = {
    id: 'template-1',
    equipmentType: 'CarHaulTruck',
    name: 'Car Hauler Pre/Post-Trip',
    version: 1,
    sections: [
      {
        key: 'truck',
        label: 'Truck',
        items: [{ key: 'brakes', label: 'Brakes', critical: true }],
      },
    ],
  };
  const response = {
      ok: true,
      shiftDate: '2026-08-12',
      today: {
        preTrip: { completed: false, inspectionId: null },
        postTrip: { completed: false, inspectionId: null },
      },
      streak: 0,
      equipmentOptions: [{
        id: 'trip:1',
        truckId: 'truck-1',
        truckUnitNumber: '101',
        trailerId: 'trailer-1',
        trailerUnitNumber: '7',
        tripId: 'trip-1',
        equipmentType: 'CarHaulTruck',
        templateId: template.id,
        label: '101 + 7 · assigned trip',
      }],
      templates: [template],
      template,
    };

  it('accepts the complete server PTI template contract', () => {
    const result = ptiTodayResponseSchema.safeParse(response);

    expect(result.success).toBe(true);
  });

  it('rejects a template whose required display name was dropped by projection', () => {
    const { name: _name, ...templateWithoutName } = response.template;

    expect(
      ptiTodayResponseSchema.safeParse({
        ...response,
        template: templateWithoutName,
      }).success
    ).toBe(false);
  });

  it('parses without equipmentEmptyReason — an older server never sends the field', () => {
    // `response` above has no equipmentEmptyReason key at all: this is the
    // exact shape a pre-this-change server sends. It MUST still parse — the
    // field is additive, never required.
    const result = ptiTodayResponseSchema.safeParse(response);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.equipmentEmptyReason).toBeUndefined();
    }
  });

  it('accepts a known equipmentEmptyReason alongside an empty equipmentOptions', () => {
    const result = ptiTodayResponseSchema.safeParse({
      ...response,
      equipmentOptions: [],
      equipmentEmptyReason: 'no_active_job',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.equipmentEmptyReason).toBe('no_active_job');
    }
  });

  it('rejects an equipmentEmptyReason value outside the known set', () => {
    const result = ptiTodayResponseSchema.safeParse({
      ...response,
      equipmentEmptyReason: 'some_future_reason',
    });
    expect(result.success).toBe(false);
  });
});
