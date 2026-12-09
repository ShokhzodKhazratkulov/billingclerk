import { describe, expect, it } from 'vitest';
import type { ExternalInspectionPolicy } from '@billingclerk/shared/external-inspection/contract';
import { createExternalInspectionPromptLedger, externalInspectionPromptKey } from './external-inspection-prompt';

const policy: ExternalInspectionPolicy = {
  mode: 'external', version: 1, providerId: 'central-dispatch',
  requiredPhases: ['Pickup', 'Delivery'], externalReference: 'BROKER-123',
  source: 'customer', resolvedAt: '2026-09-11T10:00:00.000Z',
};
const subject = {
  authenticationKey: 'driver-session', loadId: 'load-1', policy,
  vehicleIdentities: [{ id: 'car-1', vin: '1HGCM82633A004352' }, { id: 'car-2', vin: '1HGCM82633A004353' }],
};

describe('external inspection popup dismissal across screens', () => {
  it('prompts once when delivery and Today mount the same unanswered inspection', () => {
    const prompts = createExternalInspectionPromptLedger();
    expect(prompts.claim(externalInspectionPromptKey(subject))).toBe(true);
    // Navigation remounts the card; ordering from another query is immaterial.
    expect(prompts.claim(externalInspectionPromptKey({ ...subject, vehicleIdentities: [...subject.vehicleIdentities].reverse() }))).toBe(false);
  });

  it('does not carry a dismissal onto another actor, load, policy, or vehicle subject', () => {
    const prompts = createExternalInspectionPromptLedger();
    prompts.claim(externalInspectionPromptKey(subject));
    for (const changed of [
      { ...subject, authenticationKey: 'other-driver-session' },
      { ...subject, loadId: 'load-2' },
      { ...subject, policy: { ...policy, providerId: 'ship-cars' as const } },
      { ...subject, policy: { ...policy, externalReference: 'CORRECTED-REFERENCE' } },
      { ...subject, vehicleIdentities: [{ ...subject.vehicleIdentities[0], vin: '1HGCM82633A004354' }] },
    ]) expect(prompts.claim(externalInspectionPromptKey(changed))).toBe(true);
  });

  it('allows the unresolved follow-up question again in a new app session', () => {
    const key = externalInspectionPromptKey(subject);
    expect(createExternalInspectionPromptLedger().claim(key)).toBe(true);
    expect(createExternalInspectionPromptLedger().claim(key)).toBe(true);
  });
});
