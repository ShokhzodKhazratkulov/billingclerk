/**
 * The Kinetic Capacity decisions.
 *
 * These are the behavioural assertions the brief asked for. They run in node
 * because the DECISION moved out of the component: the strip maps over
 * `capacitySlots`, so asserting the derivation here asserts what is drawn, and
 * the component has no second source of slots to hard-code. That closes the
 * hole the brief named in the existing source guard, which is a regex
 * (`/length:\s*9\b/`) that `Array.from({length: capacity})` walks through.
 */
import { describe, expect, it } from 'vitest';
import {
  CAPACITY_COPY,
  capacityLabel,
  capacitySlots,
  exceptionRowState,
} from './capacity-contract';

const counts = (over: Partial<Parameters<typeof capacitySlots>[0]> = {}) => ({
  confirmed: 0,
  locallyAccounted: 0,
  waived: 0,
  total: 0,
  ...over,
});

describe('capacitySlots', () => {
  it('draws one slot per vehicle, never a fixed nine', () => {
    expect(capacitySlots(counts({ total: 9 }))).toHaveLength(9);
    expect(capacitySlots(counts({ total: 3 }))).toHaveLength(3);
    expect(capacitySlots(counts({ total: 1 }))).toHaveLength(1);
    // The empty state is zero slots, not a strip of blanks.
    expect(capacitySlots(counts({ total: 0 }))).toEqual([]);
  });

  it('fills confirmed, then device-held, then released, then the remainder', () => {
    expect(
      capacitySlots({ confirmed: 2, locallyAccounted: 1, waived: 1, total: 5 })
    ).toEqual(['confirmed', 'confirmed', 'onDevice', 'waived', 'awaiting']);
  });

  it('never draws more slots than there are vehicles', () => {
    // A miscount upstream must not be able to invent a car on a legal document.
    expect(
      capacitySlots({ confirmed: 7, locallyAccounted: 4, waived: 2, total: 3 })
    ).toEqual(['confirmed', 'confirmed', 'confirmed']);
  });

  it('treats garbage counts as zero rather than drawing nonsense', () => {
    expect(
      capacitySlots({
        confirmed: Number.NaN,
        locallyAccounted: -4,
        waived: 1.7,
        total: 3,
      })
    ).toEqual(['waived', 'awaiting', 'awaiting']);
  });
});

describe('capacityLabel', () => {
  it('always states both numbers, so colour is never the only carrier', () => {
    expect(
      capacityLabel({ confirmed: 3, locallyAccounted: 0, waived: 0, total: 9 }, 'iPhone')
    ).toBe('3 of 9 vehicles confirmed');
  });

  it('counts only SERVER-confirmed cars in the headline', () => {
    // The law this obeys is stated in `stopAccountability`: confirmed and
    // locallyAccounted are never summed, because one number covering both
    // claims a server confirmation the app does not have.
    const label = capacityLabel(
      {
        confirmed: 1,
        locallyAccounted: 2,
        waived: 0,
        total: 9,
      },
      'iPhone'
    );
    expect(label).toContain('1 of 9 vehicles confirmed');
    expect(label).not.toContain('3 of 9');
  });

  it('names device-held cars as not yet sent, not as safe', () => {
    expect(
      capacityLabel({ confirmed: 1, locallyAccounted: 2, waived: 0, total: 9 }, 'iPhone')
    ).toBe('1 of 9 vehicles confirmed · 2 still only on this iPhone');
  });

  it('adds the dispatch clause only when something was released', () => {
    expect(
      capacityLabel({ confirmed: 3, locallyAccounted: 0, waived: 1, total: 9 }, 'iPhone')
    ).toBe('3 of 9 vehicles confirmed · 1 released by dispatch');
    expect(
      capacityLabel({ confirmed: 3, locallyAccounted: 0, waived: 0, total: 9 }, 'iPhone')
    ).not.toContain('released by dispatch');
  });

  it('says both clauses when both are true, dispatch first', () => {
    expect(
      capacityLabel({ confirmed: 3, locallyAccounted: 2, waived: 1, total: 9 }, 'iPhone')
    ).toBe(
      '3 of 9 vehicles confirmed · 1 released by dispatch · 2 still only on this iPhone'
    );
  });

  it('renders an honest empty state rather than "0 of 0"', () => {
    expect(capacityLabel(counts({ total: 0 }), 'iPhone')).toBe(CAPACITY_COPY.empty);
  });
});

describe('exceptionRowState', () => {
  it('keeps a clean row quiet — no chevron, no status word', () => {
    const state = exceptionRowState({ tone: 'clean', detail: 'ignored' });
    expect(state).toEqual({ expandable: false, statusLabel: null, expanded: false });
  });

  it('labels a blocking row in words, not colour alone', () => {
    expect(exceptionRowState({ tone: 'danger', detail: 'Gate closed' })).toMatchObject({
      statusLabel: 'Blocked',
      expandable: true,
    });
    expect(exceptionRowState({ tone: 'warning', detail: 'x' }).statusLabel).toBe(
      'Attention'
    );
    expect(exceptionRowState({ tone: 'info', detail: 'x' }).statusLabel).toBe('Note');
  });

  it('offers no expand control when there is nothing behind it', () => {
    // A chevron that opens nothing teaches drivers the chevron means nothing.
    expect(exceptionRowState({ tone: 'danger' }).expandable).toBe(false);
    expect(exceptionRowState({ tone: 'danger', detail: '' }).expandable).toBe(false);
  });

  it('honours defaultExpanded only where expansion exists', () => {
    expect(
      exceptionRowState({ tone: 'danger', detail: 'x', defaultExpanded: true }).expanded
    ).toBe(true);
    expect(
      exceptionRowState({ tone: 'clean', detail: 'x', defaultExpanded: true }).expanded
    ).toBe(false);
  });
});
