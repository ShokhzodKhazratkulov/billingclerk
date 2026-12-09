import { describe, expect, it } from 'vitest';
import { shouldShowSyncNotice } from './workspace-switch-notice';

describe('shouldShowSyncNotice', () => {
  it('stays quiet with nothing unsent', () => {
    expect(shouldShowSyncNotice(0)).toBe(false);
  });

  it('warns once anything is unsent', () => {
    expect(shouldShowSyncNotice(1)).toBe(true);
    expect(shouldShowSyncNotice(7)).toBe(true);
  });

  it('keeps the note until the backlog has been read at least once', () => {
    expect(shouldShowSyncNotice(null)).toBe(true);
  });
});
