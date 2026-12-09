import { describe, expect, it, vi } from 'vitest';
import { mobileMotion } from './foundation';
import { motionDuration, triggerFieldHaptic } from './interaction';

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: vi.fn().mockResolvedValue(false),
  },
}));

vi.mock('expo-haptics', () => ({
  NotificationFeedbackType: {
    Error: 'error',
    Success: 'success',
    Warning: 'warning',
  },
  notificationAsync: vi.fn().mockResolvedValue(undefined),
  selectionAsync: vi.fn().mockResolvedValue(undefined),
}));

describe('mobile interaction contract', () => {
  it('removes nonessential duration when Reduce Motion is enabled', () => {
    expect(motionDuration('transition', true)).toBe(0);
    expect(motionDuration('transition', false)).toBe(
      mobileMotion.duration.transition
    );
  });

  it('maps every semantic haptic intent without throwing', async () => {
    await expect(triggerFieldHaptic('selection')).resolves.toBeUndefined();
    await expect(triggerFieldHaptic('confirmation')).resolves.toBeUndefined();
    await expect(triggerFieldHaptic('caution')).resolves.toBeUndefined();
    await expect(triggerFieldHaptic('rejection')).resolves.toBeUndefined();
  });
});
