import { describe, expect, it } from 'vitest';
import {
  classifyOdometerInput,
  ODOMETER_MAX,
  OdometerInputError,
  parseOdometerInput,
} from './odometer';
import { parseOdometerInput as ptiParseOdometerInput } from '@/pti/pti-domain';

describe('odometer input', () => {
  it('reads a plain mileage', () => {
    expect(parseOdometerInput('124500')).toBe(124_500);
    expect(parseOdometerInput('  0  ')).toBe(0);
  });

  it('treats an empty field as not entered, not as zero', () => {
    expect(parseOdometerInput('')).toBeNull();
    expect(parseOdometerInput('   ')).toBeNull();
    expect(classifyOdometerInput('')).toBeNull();
  });

  it('THROWS on unreadable input instead of storing null', () => {
    // The inspection field used to run Number.isSafeInteger(parsed) ? parsed :
    // null, so each of these silently became "no odometer reading".
    for (const bad of ['12o,450', 'abc', '12.5', '-40', '1e5', '12 450']) {
      expect(() => parseOdometerInput(bad)).toThrow(OdometerInputError);
      expect(classifyOdometerInput(bad)).not.toBeNull();
    }
  });

  it('bounds the reading the way the server does', () => {
    expect(parseOdometerInput(String(ODOMETER_MAX))).toBe(ODOMETER_MAX);
    expect(classifyOdometerInput(String(ODOMETER_MAX + 1))).toBe('out-of-range');
  });

  it('is the SAME authority PTI uses', () => {
    expect(ptiParseOdometerInput).toBe(parseOdometerInput);
  });
});
