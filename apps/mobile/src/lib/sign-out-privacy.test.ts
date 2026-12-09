import { describe, expect, it, vi } from 'vitest';
import { signOutAfterDeviceRevocation } from './sign-out-privacy';

describe('sign-out notification privacy', () => {
  it('revokes the authenticated installation before closing the session', async () => {
    const order: string[] = [];
    await signOutAfterDeviceRevocation({
      revokeDevice: async () => {
        order.push('revoke');
      },
      signOutSession: async () => {
        order.push('sign-out');
      },
      clearLocalData: () => {
        order.push('clear');
      },
    });
    expect(order).toEqual(['revoke', 'sign-out', 'clear']);
  });

  it('keeps the authenticated session available when revocation fails', async () => {
    const signOutSession = vi.fn();
    const clearLocalData = vi.fn();
    await expect(
      signOutAfterDeviceRevocation({
        revokeDevice: async () => {
          throw new Error('offline');
        },
        signOutSession,
        clearLocalData,
      })
    ).rejects.toThrow('offline');
    expect(signOutSession).not.toHaveBeenCalled();
    expect(clearLocalData).not.toHaveBeenCalled();
  });

  it('clears stale query data even when the remote session close fails', async () => {
    const clearLocalData = vi.fn();
    await expect(
      signOutAfterDeviceRevocation({
        revokeDevice: async () => undefined,
        signOutSession: async () => {
          throw new Error('server refused');
        },
        clearLocalData,
      })
    ).rejects.toThrow('server refused');
    expect(clearLocalData).toHaveBeenCalledOnce();
  });
});
