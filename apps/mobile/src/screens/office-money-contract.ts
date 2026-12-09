/**
 * What `office-money-screen.tsx` DECIDES (composition rebuild, B3b).
 *
 * Zero server imports, zero RN imports — same shape as `driver-earnings-contract.ts`
 * and `load-detail-contract.ts` — so every rule here is asserted in node. This
 * module owns the two things the screen used to answer inline with a colour: which
 * receivable is the oldest overdue one, and how a receivable's invoice state maps
 * to a `StatusIndicator` tone. Money law: green is rationed to `Paid`, amber to a
 * genuinely overdue receivable — never a decorative hero fill.
 */
import type { FinanceSummaryResponse, MobileReceivableRow } from '@/lib/finance-schemas';

export type ReceivableStatusTone = 'success' | 'warning' | 'neutral';

export function receivableStatusTone(
  state: MobileReceivableRow['state']
): ReceivableStatusTone {
  if (state === 'Paid') return 'success';
  if (state === 'Overdue') return 'warning';
  return 'neutral';
}

/** The single worst-overdue receivable, server-measured (`daysOverdue`), never
 *  re-derived from today's date on the phone. */
export function oldestOverdue(
  receivables: readonly MobileReceivableRow[]
): MobileReceivableRow | null {
  return receivables.find((row) => (row.daysOverdue ?? 0) > 0) ?? null;
}

/**
 * The header's one summary line. Amber never touches this string's colour —
 * the screen renders the "overdue" clause in `warningInk` itself — this just
 * decides the WORDS, matching the copy-fix ruling ("Nothing outstanding.").
 */
export function officeMoneyMeta(
  summary: FinanceSummaryResponse['summary'] | null
): string {
  if (!summary) return '';
  if (summary.overdueCount > 0) {
    return `${summary.overdueCount} ${summary.overdueCount === 1 ? 'receivable' : 'receivables'} overdue`;
  }
  return 'Nothing outstanding.';
}

