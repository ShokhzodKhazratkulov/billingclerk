import { AccessibilityInfo } from 'react-native';
import * as Haptics from 'expo-haptics';
import { mobileMotion } from './foundation';

export type FieldHaptic = 'selection' | 'confirmation' | 'caution' | 'rejection';

export async function triggerFieldHaptic(intent: FieldHaptic): Promise<void> {
  if (await AccessibilityInfo.isReduceMotionEnabled()) return;
  if (intent === 'selection') {
    await Haptics.selectionAsync();
    return;
  }
  const notification = {
    confirmation: Haptics.NotificationFeedbackType.Success,
    caution: Haptics.NotificationFeedbackType.Warning,
    rejection: Haptics.NotificationFeedbackType.Error,
  }[intent];
  await Haptics.notificationAsync(notification);
}

export function motionDuration(
  intent: keyof typeof mobileMotion.duration,
  reduceMotion: boolean
): number {
  return reduceMotion ? 0 : mobileMotion.duration[intent];
}
