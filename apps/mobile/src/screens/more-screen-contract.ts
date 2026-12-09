/**
 * What `more-screen.tsx` DECIDES (B2-4). Zero server imports, zero RN
 * imports.
 *
 * COMPOSITION_SPEC §9's section order for Account/More: Availability
 * (driver only), Notifications, Shortcuts, Company, [Development — demo
 * builds only], sign-out (only outside demo — demo replaces the session
 * with the role switcher, so there is nothing to sign out of). The driver's
 * screen used to skip straight from the profile block to Company then
 * Development — the demo-mode gates on Availability/Notifications hid them
 * for the very build this app ships as its demo, and Shortcuts was
 * owner/admin only — making an unrelated developer tool the driver's
 * largest object on the screen.
 */
import type { AppRole } from '@/domain/types';

export type MoreScreenSection =
  | 'availability'
  | 'notifications'
  | 'shortcuts'
  | 'company'
  | 'development'
  | 'sign-out';

export function moreScreenSections(role: AppRole, isDemo: boolean): MoreScreenSection[] {
  const sections: MoreScreenSection[] = [];
  if (role === 'driver') sections.push('availability');
  sections.push('notifications');
  if (moreScreenShortcuts(role).length > 0) sections.push('shortcuts');
  sections.push('company');
  if (isDemo) sections.push('development');
  if (!isDemo) sections.push('sign-out');
  return sections;
}

export type MoreScreenShortcut = 'inbox' | 'pti-defects';

/**
 * Owner/admin get both shortcuts (PTI defects review is their job). The
 * driver gets Inbox only — `pti-defects-screen.tsx` gates its own query and
 * repair mutation to owner/admin server-side, so handing the driver a link
 * into a screen that would come back empty for them is a dead control, not a
 * shortcut. Every other role is unchanged (not asked for by this item).
 */
export function moreScreenShortcuts(role: AppRole): MoreScreenShortcut[] {
  if (role === 'owner' || role === 'admin') return ['inbox', 'pti-defects'];
  if (role === 'driver') return ['inbox'];
  return [];
}

/** B2-4d: the Inbox shortcut's meta reads the live conversation count
 *  instead of a fixed description of the destination. */
export function inboxShortcutDetail({
  conversationCount,
  isLoading,
}: {
  conversationCount: number;
  isLoading: boolean;
}): string {
  if (isLoading) return 'Driver and dispatch conversations';
  return conversationCount === 1 ? '1 conversation' : `${conversationCount} conversations`;
}

/** B2-4d: the PTI defects shortcut's meta reads the live open-defect count.
 *  `null` (role not entitled, or the count has not loaded yet) falls back to
 *  the destination description rather than rendering "null open". */
export function ptiShortcutDetail(openDefectCount: number | null): string {
  if (openDefectCount === null) return 'Review open safety issues and record repairs';
  return openDefectCount === 1 ? '1 open' : `${openDefectCount} open`;
}
