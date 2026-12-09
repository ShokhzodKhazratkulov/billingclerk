import { describe, expect, it } from 'vitest';
import {
  noticeOffersSettings,
  type CaptureNotice,
} from './capture-notice';

function notice(
  kind: CaptureNotice['kind'],
  recovery: CaptureNotice['recovery']
): CaptureNotice {
  return { kind, recovery, message: 'Observed capture state.' };
}

describe('camera evidence recovery actions', () => {
  it('offers Settings only for an explicit permission recovery', () => {
    expect(noticeOffersSettings(notice('error', 'settings'))).toBe(true);
    expect(noticeOffersSettings(notice('error', 'none'))).toBe(false);
    expect(noticeOffersSettings(notice('info', 'settings'))).toBe(false);
    expect(noticeOffersSettings(null)).toBe(false);
  });
});
