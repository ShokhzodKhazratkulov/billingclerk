import { describe, expect, it } from 'vitest';
import { directWorkFixture, tripFixture } from '../../test/trip-work-fixture';
import { tripWorkSchema } from './trip-work-schema';

function response() {
  return { directLoads: [directWorkFixture()], trips: [tripFixture()] };
}

describe('Trip work snapshot schema', () => {
  it('accepts the complete read-only Trip wire contract', () => {
    const parsed = tripWorkSchema.parse(response());
    expect(parsed.trips[0].tripNumber).toBe('TRIP-1001');
    expect(parsed.trips[0].movements).toHaveLength(2);
  });

  it('refuses malformed money instead of rounding or rescuing it', () => {
    const fractional = response();
    fractional.trips[0].driverPayCents = 1200.5;
    expect(() => tripWorkSchema.parse(fractional)).toThrow();

    const negative = response();
    negative.trips[0].loads[0].cod.amountDueCents = -1;
    expect(() => tripWorkSchema.parse(negative)).toThrow();
  });

  it('refuses movements without the identities needed for exact stop evidence', () => {
    const raw = response() as unknown as {
      directLoads: unknown[];
      trips: { movements: Record<string, unknown>[] }[];
    };
    delete raw.trips[0].movements[0].vehicleId;
    expect(() => tripWorkSchema.parse(raw)).toThrow();
  });

  it('fails an older cached load closed without losing the offline Trip', () => {
    const raw = response() as unknown as {
      trips: { loads: Record<string, unknown>[] }[];
    };
    delete raw.trips[0].loads[0].assignmentMatchesTripDriver;
    const parsed = tripWorkSchema.parse(raw);
    expect(parsed.trips[0].loads[0].assignmentMatchesTripDriver).toBe(false);
  });

  it('strips customer gross if a server accidentally adds it', () => {
    const raw = response() as unknown as {
      directLoads: Record<string, unknown>[];
      trips: Record<string, unknown>[];
    };
    raw.directLoads[0].grossRateCents = 8_888_888;
    raw.trips[0].grossRateCents = 9_999_999;
    const parsed = tripWorkSchema.parse(raw);
    expect(parsed.directLoads[0]).not.toHaveProperty('grossRateCents');
    expect(parsed.trips[0]).not.toHaveProperty('grossRateCents');
  });
});
