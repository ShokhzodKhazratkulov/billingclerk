import { describe, expect, it } from 'vitest';
import { readableAvailabilityStatus } from './roles';

describe('readableAvailabilityStatus', () => {
  it('humanises OnLoad', () => {
    expect(readableAvailabilityStatus('OnLoad')).toBe('On load');
  });

  it('humanises OffDuty', () => {
    expect(readableAvailabilityStatus('OffDuty')).toBe('Off duty');
  });

  it('leaves Available as-is', () => {
    expect(readableAvailabilityStatus('Available')).toBe('Available');
  });
});
