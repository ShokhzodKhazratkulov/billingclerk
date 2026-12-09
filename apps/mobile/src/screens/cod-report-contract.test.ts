import { describe, expect, it } from 'vitest';
import { codExistingStatusLabel, codExistingStatusTone } from './cod-report-contract';

describe('codExistingStatusTone', () => {
  it('is green only once the office has acknowledged the report', () => {
    expect(codExistingStatusTone(true)).toBe('success');
  });

  it('is neutral while awaiting review — never a decorative amber', () => {
    expect(codExistingStatusTone(false)).toBe('neutral');
  });
});

describe('codExistingStatusLabel', () => {
  it('names the reviewed state plainly', () => {
    expect(codExistingStatusLabel(true)).toBe('Reviewed by the office');
    expect(codExistingStatusLabel(false)).toBe('Awaiting office review');
  });
});
