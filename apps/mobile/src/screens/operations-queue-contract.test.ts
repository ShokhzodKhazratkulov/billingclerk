import { describe, expect, it } from 'vitest';
import {
  loadsCountLabel,
  queueFilterAccessibilityLabel,
  queueMetaLine,
  resolveQueueFilterParam,
} from './operations-queue-contract';

describe('queueMetaLine', () => {
  it('reads "{n} loads" for a non-driver role', () => {
    expect(queueMetaLine('owner', 3, false)).toBe('3 loads');
    expect(queueMetaLine('dispatcher', 0, false)).toBe('0 loads');
  });

  it('reads "{n} assigned to you" for the driver', () => {
    expect(queueMetaLine('driver', 3, false)).toBe('3 assigned to you');
  });

  it('appends the searching clause only while a search is in flight', () => {
    expect(queueMetaLine('owner', 5, true)).toBe('5 loads · Searching archive…');
    expect(queueMetaLine('driver', 1, true)).toBe('1 assigned to you · Searching archive…');
  });
});

describe('loadsCountLabel', () => {
  it('reads "0 loads" for zero', () => {
    expect(loadsCountLabel(0)).toBe('0 loads');
  });

  it('reads "1 load" — singular, never "1 loads"', () => {
    expect(loadsCountLabel(1)).toBe('1 load');
  });

  it('reads "n loads" for anything else', () => {
    expect(loadsCountLabel(2)).toBe('2 loads');
    expect(loadsCountLabel(11)).toBe('11 loads');
  });
});

describe('queueFilterAccessibilityLabel', () => {
  it('pairs the chip word with the honest singular/plural count', () => {
    expect(queueFilterAccessibilityLabel('At risk', 1)).toBe('At risk, 1 load');
    expect(queueFilterAccessibilityLabel('Delivered', 1)).toBe('Delivered, 1 load');
    expect(queueFilterAccessibilityLabel('All', 0)).toBe('All, 0 loads');
    expect(queueFilterAccessibilityLabel('Active', 5)).toBe('Active, 5 loads');
  });
});

describe('resolveQueueFilterParam', () => {
  it('accepts a known filter value', () => {
    expect(resolveQueueFilterParam('All')).toBe('All');
    expect(resolveQueueFilterParam('At risk')).toBe('At risk');
  });

  it('resolves the first entry of an array param', () => {
    expect(resolveQueueFilterParam(['Delivered', 'Active'])).toBe('Delivered');
  });

  it('rejects an unknown or missing value rather than guessing a default', () => {
    expect(resolveQueueFilterParam('Bogus')).toBeNull();
    expect(resolveQueueFilterParam(undefined)).toBeNull();
    expect(resolveQueueFilterParam([])).toBeNull();
  });
});
