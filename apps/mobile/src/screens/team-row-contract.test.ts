import { describe, expect, it } from 'vitest';
import { teamRowMeta, teamRowStatus, type TeamRowInput } from './team-row-contract';

function input(overrides: Partial<TeamRowInput> = {}): TeamRowInput {
  return {
    status: 'Active',
    availabilityStatus: 'Available',
    delayedLoadCount: 0,
    activeLoad: null,
    ...overrides,
  };
}

describe('teamRowMeta', () => {
  it('names the load and destination city for a driver on a load', () => {
    expect(
      teamRowMeta(
        input({
          availabilityStatus: 'OnLoad',
          activeLoad: { loadNumber: 'BC-10482', destination: 'Raleigh, NC' },
        })
      )
    ).toBe('On load BC-10482 · Raleigh');
  });

  it('falls back to "a load" when the number is missing', () => {
    expect(
      teamRowMeta(
        input({
          availabilityStatus: 'OnLoad',
          activeLoad: { loadNumber: null, destination: 'Raleigh, NC' },
        })
      )
    ).toBe('On load a load · Raleigh');
  });

  it('humanises OffDuty', () => {
    expect(teamRowMeta(input({ availabilityStatus: 'OffDuty' }))).toBe('Off duty');
  });

  it('shows Available as-is', () => {
    expect(teamRowMeta(input({ availabilityStatus: 'Available' }))).toBe('Available');
  });

  it('an inactive driver reads Inactive regardless of availability', () => {
    expect(
      teamRowMeta(input({ status: 'Inactive', availabilityStatus: 'OnLoad' }))
    ).toBe('Inactive');
  });
});

describe('teamRowStatus', () => {
  it('a delayed load always wins the dot, even while on a load', () => {
    expect(
      teamRowStatus(input({ availabilityStatus: 'OnLoad', delayedLoadCount: 1 }))
    ).toEqual({ label: 'Attention', tone: 'warning' });
  });

  it('maps Available to a success dot', () => {
    expect(teamRowStatus(input({ availabilityStatus: 'Available' }))).toEqual({
      label: 'Available',
      tone: 'success',
    });
  });

  it('maps OnLoad to an info dot when nothing is delayed', () => {
    expect(teamRowStatus(input({ availabilityStatus: 'OnLoad' }))).toEqual({
      label: 'On load',
      tone: 'info',
    });
  });

  it('maps OffDuty to a neutral dot', () => {
    expect(teamRowStatus(input({ availabilityStatus: 'OffDuty' }))).toEqual({
      label: 'Off duty',
      tone: 'neutral',
    });
  });

  it('an inactive driver is always neutral, even with a delayed load', () => {
    expect(
      teamRowStatus(input({ status: 'Inactive', delayedLoadCount: 3 }))
    ).toEqual({ label: 'Inactive', tone: 'neutral' });
  });
});
