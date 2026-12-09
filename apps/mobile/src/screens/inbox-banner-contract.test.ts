import { describe, expect, it } from 'vitest';
import { resolveInboxBanner } from './inbox-banner-contract';

function input(overrides: Partial<Parameters<typeof resolveInboxBanner>[0]> = {}) {
  return {
    hasError: false,
    blockedCount: 0,
    pendingCount: 0,
    deviceName: 'iPhone',
    ...overrides,
  };
}

describe('resolveInboxBanner', () => {
  it('shows nothing when everything is fine', () => {
    expect(resolveInboxBanner(input())).toBeNull();
  });

  it('shows the pending banner alone when only pending', () => {
    const banner = resolveInboxBanner(input({ pendingCount: 2 }));
    expect(banner?.title).toBe('Waiting for connectivity');
    expect(banner?.detail).toContain('2 messages are saved on this iPhone');
  });

  it('an error wins over a pending outbox', () => {
    const banner = resolveInboxBanner(input({ hasError: true, pendingCount: 2 }));
    expect(banner?.title).toBe('Live messaging unavailable');
  });

  it('a blocked message wins over an error and a pending outbox', () => {
    const banner = resolveInboxBanner(
      input({ hasError: true, pendingCount: 2, blockedCount: 1 })
    );
    expect(banner?.title).toBe('Message delivery blocked');
    expect(banner?.detail).toBe('1 message needs attention before delivery.');
  });

  it('never returns more than one banner\'s worth of copy', () => {
    const banner = resolveInboxBanner(
      input({ hasError: true, pendingCount: 3, blockedCount: 2 })
    );
    expect(Object.keys(banner ?? {})).toEqual(['title', 'detail']);
  });
});
