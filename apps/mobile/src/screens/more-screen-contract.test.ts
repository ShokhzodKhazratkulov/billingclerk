import { describe, expect, it } from 'vitest';
import {
  inboxShortcutDetail,
  moreScreenSections,
  moreScreenShortcuts,
  ptiShortcutDetail,
} from './more-screen-contract';

describe('moreScreenSections', () => {
  it('gives the driver Availability, Notifications, Shortcuts and Company, in that order', () => {
    expect(moreScreenSections('driver', false)).toEqual([
      'availability',
      'notifications',
      'shortcuts',
      'company',
      'sign-out',
    ]);
  });

  it('never shows Availability to a non-driver role', () => {
    for (const role of ['owner', 'admin', 'dispatcher', 'accountant', 'readonly'] as const) {
      expect(moreScreenSections(role, false)).not.toContain('availability');
    }
  });

  it('shows Development only in demo builds, and never Sign out in demo', () => {
    expect(moreScreenSections('owner', true)).toContain('development');
    expect(moreScreenSections('owner', true)).not.toContain('sign-out');
    expect(moreScreenSections('owner', false)).not.toContain('development');
    expect(moreScreenSections('owner', false)).toContain('sign-out');
  });

  it('puts Development last when present (demoted, per B2-4a)', () => {
    const sections = moreScreenSections('driver', true);
    expect(sections.at(-1)).toBe('development');
  });

  it('gives dispatcher and accountant no Shortcuts section (unchanged by this item)', () => {
    expect(moreScreenSections('dispatcher', false)).not.toContain('shortcuts');
    expect(moreScreenSections('accountant', false)).not.toContain('shortcuts');
  });
});

describe('moreScreenShortcuts', () => {
  it('gives owner and admin both Inbox and PTI defects', () => {
    expect(moreScreenShortcuts('owner')).toEqual(['inbox', 'pti-defects']);
    expect(moreScreenShortcuts('admin')).toEqual(['inbox', 'pti-defects']);
  });

  it('gives the driver Inbox only, never PTI defects (server-gated to owner/admin)', () => {
    expect(moreScreenShortcuts('driver')).toEqual(['inbox']);
  });

  it('gives every other role no shortcuts', () => {
    expect(moreScreenShortcuts('dispatcher')).toEqual([]);
    expect(moreScreenShortcuts('accountant')).toEqual([]);
    expect(moreScreenShortcuts('readonly')).toEqual([]);
  });
});

describe('inboxShortcutDetail', () => {
  it('reads the live conversation count, correctly pluralized', () => {
    expect(inboxShortcutDetail({ conversationCount: 1, isLoading: false })).toBe('1 conversation');
    expect(inboxShortcutDetail({ conversationCount: 3, isLoading: false })).toBe('3 conversations');
    expect(inboxShortcutDetail({ conversationCount: 0, isLoading: false })).toBe('0 conversations');
  });

  it('falls back to a description while loading', () => {
    expect(inboxShortcutDetail({ conversationCount: 0, isLoading: true })).toBe(
      'Driver and dispatch conversations'
    );
  });
});

describe('ptiShortcutDetail', () => {
  it('reads the live open-defect count, correctly pluralized', () => {
    expect(ptiShortcutDetail(1)).toBe('1 open');
    expect(ptiShortcutDetail(3)).toBe('3 open');
    expect(ptiShortcutDetail(0)).toBe('0 open');
  });

  it('falls back to a description when the count is unavailable', () => {
    expect(ptiShortcutDetail(null)).toBe('Review open safety issues and record repairs');
  });
});
