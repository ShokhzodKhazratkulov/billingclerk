import { describe, expect, it, vi } from 'vitest';
import { remainingKeyboardOverlap } from './android-form-keyboard';
vi.mock('react-native', () => ({ Keyboard: {}, Platform: {}, TextInput: {}, View: {} }));

describe('Android form viewport while the keyboard is visible', () => {
  it('removes the covered region from an edge-to-edge viewport', () => {
    expect(remainingKeyboardOverlap(80, 820, 580)).toBe(320);
  });
  it('does not double inset a viewport already resized by Android', () => {
    expect(remainingKeyboardOverlap(80, 500, 580)).toBe(0);
  });
  it('does not inset a viewport that ends above the keyboard', () => {
    expect(remainingKeyboardOverlap(80, 400, 580)).toBe(0);
  });
  it('restores the full viewport after dismissal', () => {
    expect(remainingKeyboardOverlap(80, 820, null)).toBe(0);
  });
  it('bounds temporary invalid layout measurements', () => {
    expect(remainingKeyboardOverlap(80, 0, 580)).toBe(0);
    expect(remainingKeyboardOverlap(80, 820, Number.NaN)).toBe(0);
    expect(remainingKeyboardOverlap(80, 820, -200)).toBe(820);
  });
});
