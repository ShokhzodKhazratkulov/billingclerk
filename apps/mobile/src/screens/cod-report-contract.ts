/**
 * What `cod-report-screen.tsx` DECIDES (composition rebuild, B3b).
 *
 * Zero server imports, zero RN imports. This module owns the one status word
 * for an already-filed COD report: green only once the office has actually
 * reviewed it, neutral while it waits — never a decorative in-between tone.
 */
export type CodExistingStatusTone = 'success' | 'neutral';

export function codExistingStatusTone(acknowledged: boolean): CodExistingStatusTone {
  return acknowledged ? 'success' : 'neutral';
}

export function codExistingStatusLabel(acknowledged: boolean): string {
  return acknowledged ? 'Reviewed by the office' : 'Awaiting office review';
}
