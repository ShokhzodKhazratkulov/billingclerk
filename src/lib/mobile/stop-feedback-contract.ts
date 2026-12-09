/**
 * Post-inspection stop feedback shared by the native client and server.
 *
 * ZERO SERVER IMPORTS (C-8): keep this module limited to constants, types, and
 * pure functions so React Native never pulls database or Next.js code.
 */

export const STOP_FEEDBACK_ANSWERS = ['Yes', 'No'] as const;
export type StopFeedbackAnswer = (typeof STOP_FEEDBACK_ANSWERS)[number];

export const STOP_FEEDBACK_NOTES_MAX_LENGTH = 1000;

export function normalizeStopFeedbackNotes(
  notes: string | null | undefined
): string | null {
  const normalized = notes?.trim() ?? '';
  return normalized.length > 0 ? normalized : null;
}
