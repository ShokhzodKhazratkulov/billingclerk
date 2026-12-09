import { describe, expect, it, vi } from 'vitest';
import { runSignOut, type SignOutSequence } from './sign-out-sequence';

function sequence(overrides: Partial<SignOutSequence> = {}) {
  const order: string[] = [];
  const parts: SignOutSequence = {
    scope: { userId: 'driver-1', orgId: 'org-1' },
    assertDrained: vi.fn(async () => {
      order.push('assert');
    }),
    suspendRegistration: vi.fn(async () => {
      order.push('suspend');
    }),
    revokeInstallation: vi.fn(async () => {
      order.push('revoke');
    }),
    resumeRegistration: vi.fn(() => {
      order.push('resume');
    }),
    closeServerSession: vi.fn(async () => {
      order.push('close');
    }),
    clearLocalData: vi.fn(() => {
      order.push('clear');
    }),
    ...overrides,
  };
  return { order, parts };
}

describe('signing out of a device that holds durable work', () => {
  it('asserts the backlog BEFORE anything else happens', async () => {
    const { order, parts } = sequence();
    await runSignOut(parts);
    expect(order).toEqual(['assert', 'suspend', 'revoke', 'close', 'clear']);
  });

  it('refuses, and leaves the session completely untouched', async () => {
    // THE DEFECT. Sign-out ran ungated while the workspace switch was gated, so
    // a driver could walk away with a queued COD attestation still on the
    // phone. Refusing halfway would be worse than not refusing: the driver
    // needs the live session to sync the work that is holding them.
    const { order, parts } = sequence({
      assertDrained: vi.fn(async () => {
        throw new Error('Sync or resolve 1 saved item before signing out.');
      }),
    });
    await expect(runSignOut(parts)).rejects.toThrow(
      'Sync or resolve 1 saved item before signing out.'
    );
    expect(order).toEqual([]);
    expect(parts.suspendRegistration).not.toHaveBeenCalled();
    expect(parts.closeServerSession).not.toHaveBeenCalled();
    expect(parts.clearLocalData).not.toHaveBeenCalled();
  });

  it('does not assert when there is no actor to attribute work to', async () => {
    const { order, parts } = sequence({ scope: null });
    await runSignOut(parts);
    expect(parts.assertDrained).not.toHaveBeenCalled();
    expect(order).toEqual(['suspend', 'revoke', 'close', 'clear']);
  });

  it('keeps the session open and resumes registration if revocation fails', async () => {
    const { order, parts } = sequence({
      revokeInstallation: vi.fn(async () => {
        throw new Error('The server is unreachable.');
      }),
    });
    await expect(runSignOut(parts)).rejects.toThrow(
      'This iPhone could not be removed from notifications, so the session was kept open. The server is unreachable.'
    );
    expect(order).toEqual(['assert', 'suspend', 'resume']);
    expect(parts.clearLocalData).not.toHaveBeenCalled();
  });

  it('clears local data even when the server session cannot be closed', async () => {
    // Better Auth drops its own local cookie before the request settles, so
    // leaving the app's caches behind would strand the previous actor's data on
    // a device that is, locally, already signed out.
    const { order, parts } = sequence({
      closeServerSession: vi.fn(async () => {
        throw new Error('Timed out.');
      }),
    });
    await expect(runSignOut(parts)).rejects.toThrow(
      'The server session could not be closed. Timed out.'
    );
    expect(order).toEqual(['assert', 'suspend', 'revoke', 'clear']);
  });
});
