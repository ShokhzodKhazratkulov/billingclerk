import { describe, expect, it } from 'vitest';
import { resolveGateBanner, shouldShowWorkspaceLoading } from './app-gate-contract';
import { WorkspaceStateUnconfirmedError } from '@/lib/workspace-state';

it('shows recovery while an unconfirmed workspace remains unready', () => {
  expect(shouldShowWorkspaceLoading(false, new WorkspaceStateUnconfirmedError())).toBe(false);
  expect(shouldShowWorkspaceLoading(false, null)).toBe(true);
  expect(shouldShowWorkspaceLoading(true, null)).toBe(false);
});

describe('resolveGateBanner', () => {
  it('shows nothing when neither condition holds', () => {
    expect(resolveGateBanner({ wedged: null, usingOfflineData: false })).toBeNull();
  });

  it('shows the offline banner alone when only offline', () => {
    const banner = resolveGateBanner({ wedged: null, usingOfflineData: true });
    expect(banner).toEqual({
      icon: 'wifi.slash',
      message: 'Offline. Saved work syncs on reconnect.',
      pressable: true,
    });
  });

  it('shows the wedged banner alone when only wedged', () => {
    const banner = resolveGateBanner({
      wedged: 'One queue is wedged.',
      usingOfflineData: false,
    });
    expect(banner).toEqual({
      icon: 'exclamationmark.triangle',
      message: 'One queue is wedged.',
      pressable: false,
    });
  });

  it('keeps the retry affordance when wedged AND offline', () => {
    const banner = resolveGateBanner({ wedged: 'Saved photos could not be read.', usingOfflineData: true });
    expect(banner?.pressable).toBe(true);
    expect(banner?.message).toContain('Offline');
    expect(banner?.message).toContain('Saved photos could not be read.');
  });

  it('the wedged banner wins when both conditions hold', () => {
    const banner = resolveGateBanner({
      wedged: 'One queue is wedged.',
      usingOfflineData: true,
    });
    expect(banner?.icon).toBe('exclamationmark.triangle');
    expect(banner?.pressable).toBe(true);
  });
});
